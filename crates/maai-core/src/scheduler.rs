use std::{
    cmp::Ordering,
    collections::BinaryHeap,
    sync::{
        atomic::{AtomicU64, Ordering as AtomicOrdering},
        Arc,
    },
};

use parking_lot::{Condvar, Mutex};

use crate::{
    archive::BookSession,
    cache::{CacheManager, FrameCacheKey},
    error::{MaaiError, Result},
    pipeline::{decode_and_prepare, DecodeRequest, DecodedFrame},
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
pub enum Priority {
    Background = 0,
    Thumbnail = 1,
    Prefetch = 2,
    Adjacent = 3,
    Current = 4,
}

fn frame_key(session: &BookSession, page_index: usize, req: DecodeRequest) -> FrameCacheKey {
    FrameCacheKey {
        book_key: session.book_key.clone(),
        page_index,
        target_width: req.target_width,
        max_dimension: req.max_dimension,
        split_half: req.split_half,
        auto_crop: req.auto_crop,
        high_quality: req.high_quality,
    }
}

struct ScheduledJob {
    priority: Priority,
    generation: u64,
    seq: u64,
    session: Arc<BookSession>,
    page_index: usize,
    decode_req: DecodeRequest,
    callback: Box<dyn FnOnce(Result<Arc<DecodedFrame>>) + Send + 'static>,
}

impl PartialEq for ScheduledJob {
    fn eq(&self, other: &Self) -> bool {
        self.priority == other.priority && self.generation == other.generation && self.seq == other.seq
    }
}
impl Eq for ScheduledJob {}

impl PartialOrd for ScheduledJob {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for ScheduledJob {
    fn cmp(&self, other: &Self) -> Ordering {
        self.priority
            .cmp(&other.priority)
            .then_with(|| self.generation.cmp(&other.generation))
            .then_with(|| other.seq.cmp(&self.seq)) // FIFO within same priority+generation
    }
}

struct QueueState {
    heap: BinaryHeap<ScheduledJob>,
    shutdown: bool,
}

/// Priority + generation-cancellation decode scheduler.
///
/// Advancing the generation cancels queued prefetches. Workers check for
/// cancellation before reading, before decoding, and before caching the frame.
pub struct DecodeScheduler {
    generation: Arc<AtomicU64>,
    seq: AtomicU64,
    queue: Arc<(Mutex<QueueState>, Condvar)>,
    cache: Arc<CacheManager>,
    worker_limit: usize,
    workers: Mutex<Vec<std::thread::JoinHandle<()>>>,
}

impl DecodeScheduler {
    pub fn new(cache: Arc<CacheManager>, worker_count: usize) -> Self {
        let count = worker_count.clamp(2, 12);
        let generation = Arc::new(AtomicU64::new(1));
        let queue = Arc::new((
            Mutex::new(QueueState {
                heap: BinaryHeap::new(),
                shutdown: false,
            }),
            Condvar::new(),
        ));

        Self {
            generation,
            seq: AtomicU64::new(1),
            queue,
            cache,
            worker_limit: count,
            workers: Mutex::new(Vec::new()),
        }
    }

    // The HTTP delivery path does not use this scheduler. Avoid creating a
    // second, idle pool when opening Core, and grow on cache misses only.
    fn ensure_worker(&self) -> Result<()> {
        let mut workers = self.workers.lock();
        if workers.len() < self.worker_limit {
            let queue = Arc::clone(&self.queue);
            let generation = Arc::clone(&self.generation);
            let cache = Arc::clone(&self.cache);
            match std::thread::Builder::new()
                .name(format!("maai-decode-{}", workers.len()))
                .spawn(move || worker_loop(queue, generation, cache))
            {
                Ok(handle) => workers.push(handle),
                Err(e) if workers.is_empty() => return Err(e.into()),
                Err(e) => tracing::warn!("cannot add decode worker: {e}"),
            }
        }
        Ok(())
    }

    pub fn current_generation(&self) -> u64 {
        self.generation.load(AtomicOrdering::Acquire)
    }

    /// Increment generation ID, cancelling obsolete prefetch tasks on rapid page flipping.
    pub fn advance_generation(&self) -> u64 {
        let next = self.generation.fetch_add(1, AtomicOrdering::AcqRel) + 1;
        let (lock, _) = &*self.queue;
        let mut state = lock.lock();
        let (cancelled, kept): (Vec<_>, Vec<_>) = std::mem::take(&mut state.heap)
            .into_iter()
            .partition(|job| job.generation < next && job.priority < Priority::Current);
        state.heap = BinaryHeap::from(kept);
        drop(state);
        for job in cancelled {
            (job.callback)(Err(MaaiError::Cancelled));
        }
        next
    }

    /// Fast synchronous L2 RAM cache probe (0 blocking, < 10 microseconds).
    pub fn try_get_cached(
        &self,
        session: &BookSession,
        page_index: usize,
        req: DecodeRequest,
    ) -> Option<Arc<DecodedFrame>> {
        let key = frame_key(session, page_index, req);
        self.cache.get_frame(&key)
    }

    /// Submit a prioritized, cancellable page decode/resize task.
    pub fn submit<F>(
        &self,
        session: Arc<BookSession>,
        page_index: usize,
        decode_req: DecodeRequest,
        priority: Priority,
        generation: u64,
        callback: F,
    ) where
        F: FnOnce(Result<Arc<DecodedFrame>>) + Send + 'static,
    {
        // Fast path: L2 RAM hit completes inline without queueing
        if let Some(hit) = self.try_get_cached(&session, page_index, decode_req) {
            callback(Ok(hit));
            return;
        }

        if let Err(err) = self.ensure_worker() {
            callback(Err(err));
            return;
        }
        let seq = self.seq.fetch_add(1, AtomicOrdering::Relaxed);
        let (lock, cvar) = &*self.queue;
        let mut state = lock.lock();
        state.heap.push(ScheduledJob {
            priority,
            generation,
            seq,
            session,
            page_index,
            decode_req,
            callback: Box::new(callback),
        });
        cvar.notify_one();
    }

    /// Prefetch a directional window around `current` (e.g. `[-2, +6]` forward or `[-6, +2]` backward).
    pub fn prefetch_window(
        &self,
        session: Arc<BookSession>,
        current: usize,
        forward: bool,
        decode_req: DecodeRequest,
        generation: u64,
    ) {
        let total = session.page_count();
        if total == 0 {
            return;
        }
        let offsets: &[isize] = if forward {
            &[1, 2, -1, 3, 4, 5, 6, -2]
        } else {
            &[-1, -2, 1, -3, -4, -5, -6, 2]
        };
        for &delta in offsets {
            let idx = current as isize + delta;
            if idx < 0 || idx as usize >= total {
                continue;
            }
            let page = idx as usize;
            let prio = if delta.abs() <= 1 {
                Priority::Adjacent
            } else {
                Priority::Prefetch
            };
            self.submit(Arc::clone(&session), page, decode_req, prio, generation, |_| {});
        }
    }
}

impl Drop for DecodeScheduler {
    fn drop(&mut self) {
        {
            let (lock, cvar) = &*self.queue;
            let mut state = lock.lock();
            state.shutdown = true;
            state.heap.clear();
            cvar.notify_all();
        }
        for handle in self.workers.get_mut().drain(..) {
            if handle.thread().id() != std::thread::current().id() {
                let _ = handle.join();
            }
        }
    }
}

fn worker_loop(
    queue: Arc<(Mutex<QueueState>, Condvar)>,
    generation: Arc<AtomicU64>,
    cache: Arc<CacheManager>,
) {
    loop {
        let job = {
            let (lock, cvar) = &*queue;
            let mut state = lock.lock();
            while state.heap.is_empty() && !state.shutdown {
                cvar.wait(&mut state);
            }
            if state.shutdown {
                return;
            }
            state.heap.pop()
        };

        let Some(job) = job else {
            continue;
        };

        let is_stale = || {
            job.priority < Priority::Current
                && generation.load(AtomicOrdering::Acquire) > job.generation
        };

        // Checkpoint 1: before archive read
        if is_stale() {
            (job.callback)(Err(MaaiError::Cancelled));
            continue;
        }

        let key = frame_key(&job.session, job.page_index, job.decode_req);
        if let Some(hit) = cache.get_frame(&key) {
            (job.callback)(Ok(hit));
            continue;
        }

        let raw = match job.session.read_page_bytes(job.page_index) {
            Ok(b) => b,
            Err(e) => {
                (job.callback)(Err(e));
                continue;
            }
        };

        // Checkpoint 2: before CPU decode/resize
        if is_stale() {
            (job.callback)(Err(MaaiError::Cancelled));
            continue;
        }

        let res = decode_and_prepare(&raw, job.decode_req).and_then(|frame| {
            if is_stale() {
                return Err(MaaiError::Cancelled);
            }
            let shared = Arc::new(frame);
            cache.put_frame(key, Arc::clone(&shared));
            Ok(shared)
        });
        (job.callback)(res);
    }
}
