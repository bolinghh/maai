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
    fs,
    io,
    path::{Path, PathBuf},
    sync::Arc,
};

pub(crate) use archive::is_image_name;

use moka::sync::Cache;

use crate::{
    archive::BookSession,
    cache::CacheManager,
    error::Result,
    library::LibraryDb,
    scheduler::DecodeScheduler,
    source::BookSource,
};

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
            raw_ram_bytes: 128 * 1024 * 1024,
            frame_ram_bytes: 384 * 1024 * 1024,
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

/// Top-level facade shared across desktop, mobile, and `maai-server`.
pub struct Core {
    pub library: Arc<LibraryDb>,
    pub cache: Arc<CacheManager>,
    pub scheduler: Arc<DecodeScheduler>,
    /// Shared LRU cache of open local `BookSession`s so native RPC & embedded HTTP never re-parse archives twice.
    pub sessions: Cache<String, Arc<BookSession>>,
    /// Bounded LRU cache of open remote (WebDAV / SMB / LAN) sessions streamed via local proxy.
    pub remote_sessions: Cache<String, Arc<BookSession>>,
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
        let sessions = Cache::builder().max_capacity(16).build();
        let remote_sessions = Cache::builder().max_capacity(8).build();
        Ok(Arc::new(Self {
            library,
            cache,
            scheduler,
            sessions,
            remote_sessions,
        }))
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
