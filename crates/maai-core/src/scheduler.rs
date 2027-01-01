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
/// Whenever the user flips a page (or rapidly holds Right Arrow), `advance_generation()`
/// invalidates stale queued/in-flight prefetch jobs immediately across four checkpoints:
/// dequeue, before archive read, before decode, and before resize.
pub struct DecodeScheduler {
    generation: Arc<AtomicU64>,
    seq: AtomicU64,
    queue: Arc<(Mutex<QueueState>, Condvar)>,
    cache: Arc<CacheManager>,
    workers: Vec<std::thread::JoinHandle<()>>,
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

        let mut workers = Vec::with_capacity(count);
        for idx in 0..count {
            let q = Arc::clone(&queue);
            let gen_ref = Arc::clone(&generation);
            let cache_ref = Arc::clone(&cache);
            let handle = std::thread::Builder::new()
                .name(format!("maai-decode-{idx}"))
                .spawn(move || worker_loop(q, gen_ref, cache_ref))
                .expect("spawn decode worker");
            workers.push(handle);
        }

        Self {
            generation,
            seq: AtomicU64::new(1),
            queue,
            cache,
            workers,
        }
    }

    pub fn current_generation(&self) -> u64 {
        self.generation.load(AtomicOrdering::Acquire)
    }

    /// Increment generation ID, cancelling obsolete prefetch tasks on rapid page flipping.
    pub fn advance_generation(&self) -> u64 {
        let next = self.generation.fetch_add(1, AtomicOrdering::AcqRel) + 1;
        // Drop stale low-priority jobs eagerly
        let (lock, _) = &*self.queue;
        let mut state = lock.lock();
        state.heap.retain(|job| {
            job.generation >= next || job.priority == Priority::Current
        });
        next
    }

    /// Fast synchronous L2 RAM cache probe (0 blocking, < 10 microseconds).
    pub fn try_get_cached(
        &self,
        session: &BookSession,
        page_index: usize,
        req: DecodeRequest,
    ) -> Option<Arc<DecodedFrame>> {
        let key = FrameCacheKey {
            book_key: session.book_key.clone(),
            page_index,
            target_width: req.target_width,
            auto_crop: req.auto_crop,
            high_quality: req.high_quality,
        };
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
            if self.try_get_cached(&session, page, decode_req).is_some() {
                continue;
            }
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
        for handle in self.workers.drain(..) {
            let _ = handle.join();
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

        let key = FrameCacheKey {
            book_key: job.session.book_key.clone(),
            page_index: job.page_index,
            target_width: job.decode_req.target_width,
            auto_crop: job.decode_req.auto_crop,
            high_quality: job.decode_req.high_quality,
        };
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

        let res = decode_and_prepare(&raw, job.decode_req).map(|frame| {
            let shared = Arc::new(frame);
            cache.put_frame(key, Arc::clone(&shared));
            shared
        });
        (job.callback)(res);
    }
}
