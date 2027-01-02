use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::{Duration, Instant, SystemTime},
};

use moka::sync::Cache;
use parking_lot::Mutex;
use serde::Serialize;

use crate::{atomic_write_file, error::Result, pipeline::DecodedFrame};

#[derive(Debug, Clone, Hash, PartialEq, Eq)]
pub struct FrameCacheKey {
    pub book_key: String,
    pub page_index: usize,
    pub target_width: u32,
    pub max_dimension: u32,
    pub split_half: Option<u8>,
    pub auto_crop: bool,
    pub high_quality: bool,
}

#[derive(Debug, Clone, Hash, PartialEq, Eq)]
pub struct RawPageKey {
    pub book_key: String,
    pub page_index: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CacheStats {
    pub disk_bytes: u64,
    pub disk_files: usize,
    pub disk_limit_bytes: u64,
    pub ram_raw_bytes: u64,
    pub ram_frame_bytes: u64,
}

/// Multi-level cache:
/// - L2a: Decoded & viewport-scaled RGBA frames (`moka`, byte-weighted)
/// - L2b: Compressed page bytes (`moka`, byte-weighted)
/// - L2c: Hot transcoded/enhanced bytes (covers, thumbs, USM/cropped pages in RAM — 0 disk I/O)
/// - L3:  Disk cache (thumbnails, materialized solid-archive pages, remote prefetch)
pub struct CacheManager {
    raw_ram: Cache<RawPageKey, Arc<[u8]>>,
    frame_ram: Cache<FrameCacheKey, Arc<DecodedFrame>>,
    encoded_ram: Cache<String, Arc<[u8]>>,
    disk_root: PathBuf,
    disk_limit_bytes: u64,
    last_sweep: Mutex<Instant>,
    sweeping: Arc<AtomicBool>,
}

impl CacheManager {
    pub fn new(
        disk_root: PathBuf,
        raw_ram_bytes: u64,
        frame_ram_bytes: u64,
        disk_limit_bytes: u64,
    ) -> Result<Self> {
        fs::create_dir_all(&disk_root)?;

        let raw_ram = Cache::builder()
            .max_capacity(raw_ram_bytes.max(16 * 1024 * 1024))
            .weigher(|_k: &RawPageKey, v: &Arc<[u8]>| v.len().min(u32::MAX as usize) as u32)
            .build();

        let frame_ram = Cache::builder()
            .max_capacity(frame_ram_bytes.max(32 * 1024 * 1024))
            .weigher(|_k: &FrameCacheKey, v: &Arc<DecodedFrame>| {
                v.rgba.len().min(u32::MAX as usize) as u32
            })
            .build();

        // Dedicate a fast hot-encoded RAM cache (covers/thumbs/USM-enhanced pages)
        let encoded_budget = (frame_ram_bytes / 2).clamp(32 * 1024 * 1024, 192 * 1024 * 1024);
        let encoded_ram = Cache::builder()
            .max_capacity(encoded_budget)
            .weigher(|_k: &String, v: &Arc<[u8]>| v.len().min(u32::MAX as usize) as u32)
            .build();

        Ok(Self {
            raw_ram,
            frame_ram,
            encoded_ram,
            disk_root,
            disk_limit_bytes: disk_limit_bytes.max(128 * 1024 * 1024),
            last_sweep: Mutex::new(Instant::now() - Duration::from_secs(60)),
            sweeping: Arc::new(AtomicBool::new(false)),
        })
    }

    pub fn disk_root(&self) -> &Path {
        &self.disk_root
    }

    pub fn book_cache_dir(&self, book_key: &str) -> PathBuf {
        self.disk_root.join(sanitize_segment(book_key))
    }

    pub fn get_raw(&self, book_key: &str, page_index: usize) -> Option<Arc<[u8]>> {
        self.raw_ram.get(&RawPageKey {
            book_key: book_key.to_string(),
            page_index,
        })
    }

    pub fn put_raw(&self, book_key: &str, page_index: usize, bytes: Arc<[u8]>) {
        self.raw_ram.insert(
            RawPageKey {
                book_key: book_key.to_string(),
                page_index,
            },
            bytes,
        );
    }

    pub fn evict_raw(&self, book_key: &str, page_index: usize) {
        self.raw_ram.invalidate(&RawPageKey {
            book_key: book_key.to_string(),
            page_index,
        });
    }

    /// Immediately release all cached raw page bytes & decoded frames from RAM
    /// (preserves `encoded_ram` so library covers stay instant).
    pub fn clear_raw_ram(&self) {
        self.raw_ram.invalidate_all();
        self.frame_ram.invalidate_all();
        self.raw_ram.run_pending_tasks();
        self.frame_ram.run_pending_tasks();
    }

    pub fn get_frame(&self, key: &FrameCacheKey) -> Option<Arc<DecodedFrame>> {
        self.frame_ram.get(key)
    }

    pub fn put_frame(&self, key: FrameCacheKey, frame: Arc<DecodedFrame>) {
        self.frame_ram.insert(key, frame);
    }

    pub fn get_encoded(&self, key: &str) -> Option<Arc<[u8]>> {
        self.encoded_ram.get(key)
    }

    pub fn put_encoded(&self, key: String, bytes: Arc<[u8]>) {
        self.encoded_ram.insert(key, bytes);
    }

    pub fn read_disk(&self, book_key: &str, name: &str) -> Option<Vec<u8>> {
        let path = self.book_cache_dir(book_key).join(name);
        crate::archive::read_page_file(&path).ok()
    }

    pub fn disk_path(&self, book_key: &str, name: &str) -> PathBuf {
        self.book_cache_dir(book_key).join(name)
    }

    /// Ensure compressed bytes exist on disk and return the file path.
    /// Ideal for Android `ImageDecoder.createSource(File)` zero-copy hardware decoding!
    pub fn write_disk(&self, book_key: &str, name: &str, bytes: &[u8]) -> Result<PathBuf> {
        let dir = self.book_cache_dir(book_key);
        fs::create_dir_all(&dir)?;
        let path = dir.join(name);
        atomic_write_file(&path, bytes)?;
        self.maybe_schedule_sweep();
        Ok(path)
    }

    pub fn clear_all(&self) -> Result<()> {
        self.raw_ram.invalidate_all();
        self.frame_ram.invalidate_all();
        self.encoded_ram.invalidate_all();
        self.raw_ram.run_pending_tasks();
        self.frame_ram.run_pending_tasks();
        self.encoded_ram.run_pending_tasks();
        if self.disk_root.exists() {
            for entry in fs::read_dir(&self.disk_root)? {
                if let Ok(entry) = entry {
                    let p = entry.path();
                    if p.is_dir() {
                        let _ = fs::remove_dir_all(&p);
                    } else {
                        let _ = fs::remove_file(&p);
                    }
                }
            }
        }
        Ok(())
    }

    pub fn invalidate_book(&self, book_key: &str) {
        let dir = self.book_cache_dir(book_key);
        let _ = fs::remove_dir_all(&dir);
    }

    pub fn stats(&self) -> CacheStats {
        let (disk_bytes, disk_files) = dir_stats(&self.disk_root);
        CacheStats {
            disk_bytes,
            disk_files,
            disk_limit_bytes: self.disk_limit_bytes,
            ram_raw_bytes: self.raw_ram.weighted_size() + self.encoded_ram.weighted_size(),
            ram_frame_bytes: self.frame_ram.weighted_size(),
        }
    }

    fn maybe_schedule_sweep(&self) {
        let should_run = {
            let mut last = self.last_sweep.lock();
            if last.elapsed() >= Duration::from_secs(15)
                && self
                    .sweeping
                    .compare_exchange(false, true, Ordering::AcqRel, Ordering::Relaxed)
                    .is_ok()
            {
                *last = Instant::now();
                true
            } else {
                false
            }
        };
        if should_run {
            let root = self.disk_root.clone();
            let limit = self.disk_limit_bytes;
            let flag = Arc::clone(&self.sweeping);
            let sweep = std::thread::Builder::new()
                .name("maai-cache-sweep".into())
                .spawn(move || {
                    enforce_disk_limit(&root, limit);
                    flag.store(false, Ordering::Release);
                });
            if let Err(err) = sweep {
                self.sweeping.store(false, Ordering::Release);
                tracing::warn!("failed to start cache sweep: {err}");
            }
        }
    }
}

fn sanitize_segment(raw: &str) -> String {
    raw.chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.') {
                c
            } else {
                '_'
            }
        })
        .take(96)
        .collect()
}

fn dir_stats(root: &Path) -> (u64, usize) {
    let mut bytes = 0u64;
    let mut files = 0usize;
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if let Ok(meta) = entry.metadata() {
                if meta.is_dir() {
                    stack.push(path);
                } else if meta.is_file() {
                    bytes = bytes.saturating_add(meta.len());
                    files += 1;
                }
            }
        }
    }
    (bytes, files)
}

fn enforce_disk_limit(root: &Path, limit_bytes: u64) {
    let mut entries: Vec<(PathBuf, u64, SystemTime)> = Vec::new();
    let mut total = 0u64;
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(read) = fs::read_dir(dir) else {
            continue;
        };
        for entry in read.flatten() {
            let path = entry.path();
            if let Ok(meta) = entry.metadata() {
                if meta.is_dir() {
                    stack.push(path);
                } else if meta.is_file() {
                    let len = meta.len();
                    let mtime = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
                    total = total.saturating_add(len);
                    entries.push((path, len, mtime));
                }
            }
        }
    }
    if total <= limit_bytes {
        return;
    }
    entries.sort_by_key(|(_, _, mtime)| *mtime);
    let target = (limit_bytes * 85) / 100;
    for (path, len, _) in entries {
        if total <= target {
            break;
        }
        if fs::remove_file(&path).is_ok() {
            total = total.saturating_sub(len);
        }
    }
}
