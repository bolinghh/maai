pub mod archive;
pub mod cache;
pub mod comic_info;
pub mod epub;
pub mod error;
pub mod library;
#[cfg(feature = "metadata")]
pub mod metadata;
pub mod mobi;
pub mod organize;
pub mod pdf;
pub mod pipeline;
pub mod remote;
pub mod scheduler;
pub mod source;

use std::{
    collections::HashMap,
    fs,
    io,
    path::{Path, PathBuf},
    sync::Arc,
};

pub(crate) use archive::is_image_name;

use moka::sync::Cache;
use parking_lot::{Condvar, Mutex};

use crate::{
    archive::BookSession,
    cache::CacheManager,
    error::Result,
    library::{sniff_image_mime, LibraryDb},
    pipeline::{
        is_animated_image, probe_dimensions, slice_tall_image_to_jpegs, transcode_enhanced_split,
        transcode_viewport_split,
    },
    scheduler::DecodeScheduler,
    source::BookSource,
};

/// Shared rendering parameters for both `maai-server` HTTP delivery and `maai-native` background prewarm.
#[derive(Debug, Clone, Default)]
pub struct PageDeliveryOpts {
    pub max_width: u32,
    pub max_height: u32,
    pub format: String,
    pub quality: u8,
    pub auto_crop: bool,
    pub sharpen_strength: f32,
    pub sharpen_radius: u32,
    pub sharpen_threshold: u8,
    /// When true, small viewport-sized images pass through untouched with 0ms CPU;
    /// oversized scans or > 3 MB files downscale once into compact cached JPEG.
    pub smart: bool,
    /// Optional 0-based vertical tile index for ultra-tall stitched webtoon strips.
    pub slice_index: Option<u32>,
    /// Tile height in scaled pixels (default 2400).
    pub slice_height: u32,
    /// Optional horizontal split half (`Some(1)` = left half, `Some(2)` = right half) for wide spreads.
    pub split_half: Option<u8>,
}

#[derive(Debug, Clone)]
pub struct CoreConfig {
    pub data_dir: PathBuf,
    pub cache_dir: PathBuf,
    /// L2 RAM cache budget for compressed page bytes.
    pub raw_ram_bytes: u64,
    /// L2 RAM cache budget for decoded RGBA frames.
    pub frame_ram_bytes: u64,
    /// L3 disk cache budget.
    pub disk_cache_bytes: u64,
    /// Number of parallel decode/resize worker threads.
    pub decode_workers: usize,
}

impl CoreConfig {
    pub fn desktop_default(data_dir: PathBuf, cache_dir: PathBuf) -> Self {
        let cores = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(4);
        Self {
            data_dir,
            cache_dir,
            raw_ram_bytes: 48 * 1024 * 1024,
            frame_ram_bytes: 64 * 1024 * 1024,
            disk_cache_bytes: 4 * 1024 * 1024 * 1024,
            decode_workers: (cores / 2).clamp(2, 8),
        }
    }

    pub fn mobile_default(data_dir: PathBuf, cache_dir: PathBuf) -> Self {
        Self {
            data_dir,
            cache_dir,
            raw_ram_bytes: 48 * 1024 * 1024,
            frame_ram_bytes: 64 * 1024 * 1024,
            disk_cache_bytes: 1024 * 1024 * 1024,
            decode_workers: 3,
        }
    }
}

/// Lightweight blocking concurrency gate (max 2) for heavy image decode/downscale/slicing
/// so simultaneous giant pages never allocate 6x 150 MB pixel buffers at once.
struct HeavyDecodeGate {
    active: Mutex<usize>,
    cvar: Condvar,
    max: usize,
}

struct HeavyDecodePermit<'a>(&'a HeavyDecodeGate);

impl Drop for HeavyDecodePermit<'_> {
    fn drop(&mut self) {
        let mut guard = self.0.active.lock();
        *guard = guard.saturating_sub(1);
        self.0.cvar.notify_one();
    }
}

impl HeavyDecodeGate {
    fn new(max: usize) -> Self {
        Self {
            active: Mutex::new(0),
            cvar: Condvar::new(),
            max: max.max(1),
        }
    }

    fn acquire(&self) -> HeavyDecodePermit<'_> {
        let mut guard = self.active.lock();
        while *guard >= self.max {
            self.cvar.wait(&mut guard);
        }
        *guard += 1;
        HeavyDecodePermit(self)
    }
}

/// Top-level facade shared across desktop, mobile, and `maai-server`.
pub struct Core {
    pub library: Arc<LibraryDb>,
    pub cache: Arc<CacheManager>,
    pub scheduler: Arc<DecodeScheduler>,
    /// Shared LRU cache of open local `BookSession`s so native RPC & embedded HTTP never re-parse archives twice.
    pub sessions: Cache<String, Arc<BookSession>>,
    /// Bounded LRU cache of open remote (WebDAV / SMB / LAN) sessions streamed via local proxy.
    pub remote_sessions: Cache<String, Arc<BookSession>>,
    heavy_decode_gate: HeavyDecodeGate,
    /// Serialize cache misses for the same session or render, including sibling slices.
    work_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
}

impl Core {
    pub fn open(cfg: CoreConfig) -> Result<Arc<Self>> {
        let library = Arc::new(LibraryDb::open(&cfg.data_dir)?);
        let cache = Arc::new(CacheManager::new(
            cfg.cache_dir,
            cfg.raw_ram_bytes,
            cfg.frame_ram_bytes,
            cfg.disk_cache_bytes,
        )?);
        let scheduler = Arc::new(DecodeScheduler::new(
            Arc::clone(&cache),
            cfg.decode_workers,
        ));
        let sessions = Cache::builder().max_capacity(2).build();
        let remote_sessions = Cache::builder().max_capacity(2).build();
        Ok(Arc::new(Self {
            library,
            cache,
            scheduler,
            sessions,
            remote_sessions,
            heavy_decode_gate: HeavyDecodeGate::new(2),
            work_locks: Mutex::new(HashMap::new()),
        }))
    }

    fn work_lock_for(&self, key: &str) -> Arc<Mutex<()>> {
        let mut map = self.work_locks.lock();
        if map.len() > 64 {
            map.retain(|_, v| Arc::strong_count(v) > 1);
        }
        map.entry(key.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    // Called under the per-render lock. A concurrent prewarm may have completed
    // while this request waited, so check RAM again before opening a file.
    fn cached_render(&self, book: &str, name: &str, key: &str) -> Option<(Arc<[u8]>, String)> {
        let bytes = self.cache.get_encoded(key).or_else(|| {
            let data: Arc<[u8]> = self.cache.read_disk(book, name)?.into();
            self.cache.put_encoded(key.to_owned(), Arc::clone(&data));
            Some(data)
        })?;
        let mime = sniff_image_mime(&bytes).to_string();
        Some((bytes, mime))
    }

    /// Unified page delivery pipeline shared by `maai-server` HTTP and `maai-native` background prewarm:
    /// - Fast L2c RAM & L3 Disk cache lookup (zero semaphore wait)
    /// - Smart zero-touch pass-through for normal viewport-sized pages (`<= 3 MB`)
    /// - RGB-direct SIMD downscale for huge high-res scans (bounded to 2 concurrent heavy decodes)
    /// - Single-decode horizontal tiling for ultra-tall stitched webtoons
    pub fn render_page_for_delivery(
        &self,
        session: &BookSession,
        index: usize,
        opts: &PageDeliveryOpts,
    ) -> Result<(Arc<[u8]>, String)> {
        const SMART_PASSTHROUGH_MAX_BYTES: usize = 3 * 1024 * 1024;
        const MAX_ANIMATED_PASSTHROUGH_BYTES: usize = 32 * 1024 * 1024;

        let width = opts.max_width;
        let height = opts.max_height;
        let quality = if opts.quality == 0 { 88 } else { opts.quality.clamp(50, 95) };
        let auto_crop = opts.auto_crop;
        let sharp = opts.sharpen_strength.clamp(0.0, 3.5);
        let srad = opts.sharpen_radius.clamp(1, 3);
        let sthr = opts.sharpen_threshold.min(40);
        let split_half = opts.split_half.filter(|&h| h == 1 || h == 2);
        let has_enhance = auto_crop || sharp > 0.02;

        // 1. Vertical tile slicing path for ultra-tall stitched webtoons (decodes source ONCE for all tiles!)
        if let Some(tile_idx) = opts.slice_index {
            let target_w = if width > 0 { width } else { 1440 };
            let tile_h = if opts.slice_height > 0 {
                opts.slice_height.clamp(1024, 4096)
            } else {
                2400
            };
            let tile_name =
                format!("slice-p{index}-w{target_w}-sh{tile_h}-q{quality}-t{tile_idx}.jpg");
            let ram_key = format!("{}:{tile_name}", session.book_key);

            if let Some(hit) = self.cache.get_encoded(&ram_key) {
                return Ok((hit, "image/jpeg".to_string()));
            }

            let lock_key = format!(
                "{}:p{index}-w{target_w}-sh{tile_h}-q{quality}",
                session.book_key
            );
            let page_lock = self.work_lock_for(&lock_key);
            let _page_guard = page_lock.lock();

            if let Some(hit) = self.cached_render(&session.book_key, &tile_name, &ram_key) {
                return Ok(hit);
            }

            let _permit = self.heavy_decode_gate.acquire();
            let raw = session.read_page_bytes(index)?;
            let (tiles, _, _) = slice_tall_image_to_jpegs(&raw, target_w, tile_h, quality)?;
            drop(raw);
            drop(_permit);
            self.cache.evict_raw(&session.book_key, index);

            let mut selected: Option<Arc<[u8]>> = None;
            let last_idx = tiles.len().saturating_sub(1);
            let wanted = (tile_idx as usize).min(last_idx);
            for (k, bytes) in tiles.into_iter().enumerate() {
                let name = format!("slice-p{index}-w{target_w}-sh{tile_h}-q{quality}-t{k}.jpg");
                let _ = self.cache.write_disk(&session.book_key, &name, &bytes);
                if k == wanted {
                    let arc: Arc<[u8]> = Arc::from(bytes);
                    self.cache.put_encoded(ram_key.clone(), Arc::clone(&arc));
                    selected = Some(arc);
                }
            }
            let out = selected.ok_or_else(|| error::MaaiError::Decode("empty vertical slice".into()))?;
            return Ok((out, "image/jpeg".to_string()));
        }

        // 2. Smart viewport delivery path (pass-through normal & animated pages at 0ms; fast RGB-downscale huge scans!)
        if opts.smart && !has_enhance && opts.format.is_empty() {
            let max_w = if width > 0 { width } else { 2200 };
            let max_h = if height > 0 { height } else { max_w.saturating_mul(2).max(2800) };
            let half_tag = split_half.unwrap_or(0);
            let cache_name = format!("svp-p{index}-h{half_tag}-w{max_w}-h{max_h}-q{quality}.jpg");
            let ram_key = format!("{}:{cache_name}", session.book_key);

            if let Some(hit) = self.cache.get_encoded(&ram_key) {
                return Ok((hit, "image/jpeg".to_string()));
            }
            let render_lock = self.work_lock_for(&ram_key);
            let _guard = render_lock.lock();
            if let Some(hit) = self.cached_render(&session.book_key, &cache_name, &ram_key) {
                return Ok(hit);
            }

            let raw = session.read_page_bytes(index)?;
            let dims = probe_dimensions(&raw).filter(|&(w, h)| {
                w > 0 && h > 0 && u64::from(w) * u64::from(h) <= pipeline::MAX_DECODE_PIXELS
            });

            // Preserve original animated GIF / WebP / APNG playback (bounded to <= 32 MiB & <= 100 MP)
            if split_half.is_none()
                && dims.is_some()
                && raw.len() <= MAX_ANIMATED_PASSTHROUGH_BYTES
                && is_animated_image(&raw)
            {
                let mime = sniff_image_mime(&raw).to_string();
                return Ok((raw, mime));
            }

            if split_half.is_none() {
                let within_dims = match dims {
                    Some((ow, oh)) => {
                        let is_tall = oh > ow.saturating_mul(3);
                        if is_tall {
                            ow <= (max_w as f32 * 1.15) as u32 && oh <= 8192
                        } else {
                            ow <= (max_w as f32 * 1.15) as u32 && oh <= (max_h as f32 * 1.15) as u32
                        }
                    }
                    None => false,
                };
                if within_dims && raw.len() <= SMART_PASSTHROUGH_MAX_BYTES {
                    let mime = sniff_image_mime(&raw).to_string();
                    return Ok((raw, mime));
                }
            }

            if raw.len() > SMART_PASSTHROUGH_MAX_BYTES {
                self.cache.evict_raw(&session.book_key, index);
            }
            let (out, out_mime) = {
                let _permit = self.heavy_decode_gate.acquire();
                transcode_viewport_split(&raw, max_w, max_h, split_half, quality)?
            };
            drop(raw);
            let _ = self.cache.write_disk(&session.book_key, &cache_name, &out);
            let arc: Arc<[u8]> = Arc::from(out);
            self.cache.put_encoded(ram_key, Arc::clone(&arc));
            return Ok((arc, out_mime.to_string()));
        }

        // 3. Explicit transcode / enhancement / split path (thumbs, auto-crop, USM sharpen, split_half, explicit format/width)
        let needs_process = width > 0
            || height > 0
            || !opts.format.is_empty()
            || has_enhance
            || split_half.is_some();
        if needs_process {
            let out_fmt = match opts.format.to_ascii_lowercase().as_str() {
                "webp" => "webp",
                "png" => "png",
                _ => "jpeg",
            };
            let max_h = if height > 0 {
                height
            } else if width > 0 {
                width.saturating_mul(4).max(4096)
            } else {
                8192
            };
            let sharp_key = sharp.to_bits();
            let half_tag = split_half.unwrap_or(0);
            let cache_name = format!(
                "srv-p{index}-h{half_tag}-w{width}-h{max_h}-q{quality}-c{}-s{sharp_key}-r{srad}-t{sthr}-{out_fmt}.bin",
                if auto_crop { 1 } else { 0 }
            );
            let ram_key = format!("{}:{cache_name}", session.book_key);

            if let Some(hit) = self.cache.get_encoded(&ram_key) {
                let mime = sniff_image_mime(&hit).to_string();
                return Ok((hit, mime));
            }
            let render_lock = self.work_lock_for(&ram_key);
            let _guard = render_lock.lock();
            if let Some(hit) = self.cached_render(&session.book_key, &cache_name, &ram_key) {
                return Ok(hit);
            }

            // Acquire before extracting large originals so queued thumbnails do not
            // each retain an uncompressed archive entry while waiting to decode.
            let (out, out_mime) = {
                let _permit = self.heavy_decode_gate.acquire();
                let raw = session.read_page_bytes(index)?;
                if raw.len() > SMART_PASSTHROUGH_MAX_BYTES {
                    self.cache.evict_raw(&session.book_key, index);
                }
                if !has_enhance && out_fmt == "jpeg" {
                    transcode_viewport_split(&raw, width, max_h, split_half, quality)?
                } else {
                    transcode_enhanced_split(
                        &raw,
                        width,
                        max_h,
                        auto_crop,
                        split_half,
                        sharp,
                        srad,
                        sthr,
                        out_fmt,
                        quality,
                    )?
                }
            };
            let _ = self.cache.write_disk(&session.book_key, &cache_name, &out);
            let arc: Arc<[u8]> = Arc::from(out);
            self.cache.put_encoded(ram_key, Arc::clone(&arc));
            return Ok((arc, out_mime.to_string()));
        }

        // 4. Raw lossless original pass-through (zoomed in >140%, Original Size, or Loupe)
        let raw = session.read_page_bytes(index)?;
        let mime = sniff_image_mime(&raw).to_string();
        Ok((raw, mime))
    }

    /// Fetch an already-open local `BookSession` or open and cache it (shared across UI bridge & HTTP server).
    pub fn get_or_open_local_session(
        &self,
        book_id: &str,
        path: &Path,
    ) -> Result<Arc<BookSession>> {
        if let Some(hit) = self.sessions.get(book_id) {
            return Ok(hit);
        }
        let open_lock = self.work_lock_for(&format!("open:{book_id}"));
        let _guard = open_lock.lock();
        if let Some(hit) = self.sessions.get(book_id) {
            return Ok(hit);
        }
        let session = self.open_local_book(path, None)?;
        self.sessions.insert(book_id.to_string(), Arc::clone(&session));
        Ok(session)
    }

    /// Register a remote `BookSession` under a bounded LRU key for local HTTP streaming.
    pub fn put_remote_session(&self, sid: String, session: Arc<BookSession>) {
        self.remote_sessions.insert(sid, session);
    }

    /// Look up an active remote `BookSession`.
    pub fn get_remote_session(&self, sid: &str) -> Option<Arc<BookSession>> {
        self.remote_sessions.get(sid)
    }

    /// Evict a local session (e.g., after file reorganization or book deletion).
    pub fn evict_local_session(&self, book_id: &str) {
        self.sessions.invalidate(book_id);
        self.sessions.run_pending_tasks();
    }

    /// Drop all open book sessions except an optional active `keep_book_id`, freeing
    /// PDFium documents, archive entry tables, and file handles immediately.
    pub fn trim_sessions(&self, keep_book_id: Option<&str>) {
        let kept = keep_book_id.and_then(|id| self.sessions.get(id).map(|s| (id.to_string(), s)));
        self.sessions.invalidate_all();
        if let Some((id, s)) = kept {
            self.sessions.insert(id, s);
        }
        self.sessions.run_pending_tasks();
        if keep_book_id.is_none() {
            self.remote_sessions.invalidate_all();
            self.remote_sessions.run_pending_tasks();
        }
    }

    /// Open a local book directly (fast path for double-click / CLI file association: skips library queries).
    pub fn open_local_book(
        &self,
        path: &Path,
        password: Option<String>,
    ) -> Result<Arc<BookSession>> {
        BookSession::open_local(path, password, Arc::clone(&self.cache))
    }

    /// Open any `BookSource` (local file, directory, Android SAF fd, WebDAV, SMB, or Maai LAN server).
    pub async fn open_source(
        &self,
        src: BookSource,
        password: Option<String>,
    ) -> Result<Arc<BookSession>> {
        match src {
            BookSource::LocalFile { path } | BookSource::LocalDir { path } => {
                self.open_local_book(&path, password)
            }
            BookSource::RawFd {
                fd,
                display_name,
                cache_key,
            } => {
                #[cfg(unix)]
                {
                    use std::os::unix::io::FromRawFd;
                    let file = unsafe { fs::File::from_raw_fd(fd) };
                    let ext = Path::new(&display_name)
                        .extension()
                        .and_then(|e| e.to_str())
                        .unwrap_or("cbz")
                        .to_string();
                    let source: Arc<dyn source::RandomAccessRead> =
                        Arc::new(source::LocalFileSource::from_file(file, None)?);
                    BookSession::open_random_access(
                        source,
                        &ext,
                        display_name,
                        cache_key,
                        password,
                        Arc::clone(&self.cache),
                    )
                }
                #[cfg(not(unix))]
                {
                    let _ = (fd, display_name, cache_key);
                    Err(error::MaaiError::Unsupported(
                        "RawFd is only supported on Unix/Android".into(),
                    ))
                }
            }
            #[cfg(feature = "remote-webdav")]
            BookSource::RemoteWebDav {
                source_id,
                url,
                username,
                password: webdav_password,
                display_name,
            } => {
                let parsed = url::Url::parse(&url)
                    .map_err(|e| error::MaaiError::Remote(e.to_string()))?;
                let mut base = parsed.clone();
                base.set_path("/");
                let client = remote::webdav::WebDavClient::new(
                    base.as_str(),
                    username,
                    webdav_password,
                )?;
                let range_src = client.open_range_source(parsed.path()).await?;
                let ext = Path::new(&display_name)
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or("cbz")
                    .to_string();
                let book_key = format!("webdav-{source_id}-{}", library::stable_id_for_path(Path::new(&url)));
                BookSession::open_random_access(
                    range_src,
                    &ext,
                    display_name,
                    book_key,
                    password,
                    Arc::clone(&self.cache),
                )
            }
            #[cfg(feature = "remote-smb")]
            BookSource::RemoteSmb {
                source_id,
                host,
                share,
                remote_path,
                username,
                password: smb_password,
                display_name,
            } => {
                let client = remote::smb::SmbClient::new(host, share, username, smb_password);
                let range_src = client.open_range_source(&remote_path).await?;
                let ext = Path::new(&display_name)
                    .extension()
                    .and_then(|e| e.to_str())
                    .unwrap_or("cbz")
                    .to_string();
                let book_key = format!("smb-{source_id}-{}", library::stable_id_for_path(Path::new(&remote_path)));
                BookSession::open_random_access(
                    range_src,
                    &ext,
                    display_name,
                    book_key,
                    password,
                    Arc::clone(&self.cache),
                )
            }
            #[cfg(feature = "remote-lan")]
            BookSource::RemoteLan {
                base_url,
                token,
                book_id,
                display_name,
                ..
            } => {
                let client = remote::lan::LanClient::new(base_url, token)?;
                let resp = client.get_book_pages(&book_id).await?;
                Ok(BookSession::open_remote_lan(
                    client,
                    book_id,
                    if resp.title.is_empty() {
                        display_name
                    } else {
                        resp.title
                    },
                    resp.pages,
                    Arc::clone(&self.cache),
                ))
            }
            #[allow(unreachable_patterns)]
            _ => Err(error::MaaiError::Unsupported(
                "remote feature disabled in this build".into(),
            )),
        }
    }
}

pub(crate) fn atomic_write_file(path: &Path, data: &[u8]) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension(format!("tmp-{}", uuid::Uuid::new_v4()));
    let res = (|| {
        fs::write(&tmp, data)?;
        fs::rename(&tmp, path)
    })();
    if res.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    res
}
