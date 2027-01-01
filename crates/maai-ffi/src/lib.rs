use std::{
    path::PathBuf,
    sync::Arc,
};

use maai_core::{
    archive::BookSession,
    library::{BookRecord, ProgressSyncItem},
    remote::{lan::LanClient, smb::SmbClient, webdav::WebDavClient, RemoteEntry, RemoteSourceConfig},
    source::BookSource,
    Core, CoreConfig,
};

uniffi::setup_scaffolding!();

#[derive(Debug, thiserror::Error, uniffi::Error)]
pub enum FfiError {
    #[error("{msg}")]
    Message { msg: String },
}

impl From<maai_core::error::MaaiError> for FfiError {
    fn from(e: maai_core::error::MaaiError) -> Self {
        Self::Message { msg: e.to_string() }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiBook {
    pub id: String,
    pub title: String,
    pub series: Option<String>,
    pub author: Option<String>,
    pub format: String,
    pub source_type: String,
    pub source_path: String,
    pub page_count: u32,
    pub current_page: u32,
    pub scroll_offset: f64,
    pub read_direction: String,
    pub favorite: bool,
}

impl From<BookRecord> for FfiBook {
    fn from(b: BookRecord) -> Self {
        Self {
            id: b.id,
            title: b.title,
            series: b.series,
            author: b.author,
            format: b.format,
            source_type: b.source_type,
            source_path: b.source_path,
            page_count: b.page_count,
            current_page: b.current_page,
            scroll_offset: b.scroll_offset,
            read_direction: b.read_direction,
            favorite: b.favorite,
        }
    }
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiPageMeta {
    pub index: u32,
    pub name: String,
    pub mime: String,
    pub size: u64,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

#[derive(Debug, Clone, uniffi::Record)]
pub struct FfiRemoteEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
}

impl From<RemoteEntry> for FfiRemoteEntry {
    fn from(e: RemoteEntry) -> Self {
        Self {
            name: e.name,
            path: e.path,
            is_dir: e.is_dir,
            size: e.size,
        }
    }
}

#[derive(uniffi::Object)]
pub struct MaaiEngine {
    core: Arc<Core>,
    rt: tokio::runtime::Runtime,
}

#[uniffi::export]
impl MaaiEngine {
    #[uniffi::constructor]
    pub fn new(data_dir: String, cache_dir: String) -> Result<Arc<Self>, FfiError> {
        let rt = tokio::runtime::Builder::new_multi_thread()
            .worker_threads(3)
            .enable_all()
            .build()
            .map_err(|e| FfiError::Message { msg: e.to_string() })?;
        let core = Core::open(CoreConfig::mobile_default(
            PathBuf::from(data_dir),
            PathBuf::from(cache_dir),
        ))?;
        Ok(Arc::new(Self { core, rt }))
    }

    pub fn list_books(&self, query: Option<String>, limit: u32, offset: u32) -> Result<Vec<FfiBook>, FfiError> {
        let books = self
            .core
            .library
            .list_books(query.as_deref(), limit as usize, offset as usize)?;
        Ok(books.into_iter().map(FfiBook::from).collect())
    }

    pub fn update_progress(&self, book_id: String, current_page: u32, page_count: u32, scroll_offset: f64) -> Result<(), FfiError> {
        self.core
            .library
            .update_progress(&book_id, current_page, Some(page_count), scroll_offset)?;
        Ok(())
    }

    /// Open a local file or Android SAF cached file.
    pub fn open_local_book(&self, path: String, password: Option<String>) -> Result<Arc<MaaiBook>, FfiError> {
        let session = self.core.open_local_book(&PathBuf::from(path), password)?;
        Ok(Arc::new(MaaiBook { session }))
    }

    /// Open an Android SAF file descriptor transferred via `ParcelFileDescriptor.detachFd()`.
    pub fn open_fd_book(
        &self,
        fd: i32,
        display_name: String,
        cache_key: String,
        password: Option<String>,
    ) -> Result<Arc<MaaiBook>, FfiError> {
        let src = BookSource::RawFd {
            fd,
            display_name,
            cache_key,
        };
        let session = self.rt.block_on(self.core.open_source(src, password))?;
        Ok(Arc::new(MaaiBook { session }))
    }

    /// Browse books on a Maai LAN / NAS server.
    pub fn lan_list_books(&self, base_url: String, token: String, query: Option<String>) -> Result<Vec<FfiBook>, FfiError> {
        let client = LanClient::new(base_url, token)?;
        let books = self.rt.block_on(client.list_books(query.as_deref()))?;
        Ok(books.into_iter().map(FfiBook::from).collect())
    }

    /// Open a book served by a Maai LAN / NAS server.
    pub fn open_lan_book(&self, base_url: String, token: String, book_id: String, display_name: String) -> Result<Arc<MaaiBook>, FfiError> {
        let src = BookSource::RemoteLan {
            source_id: "lan".into(),
            base_url,
            token,
            book_id,
            display_name,
        };
        let session = self.rt.block_on(self.core.open_source(src, None))?;
        Ok(Arc::new(MaaiBook { session }))
    }

    /// Sync reading progress bidirectionally with a Maai LAN / NAS server.
    pub fn lan_sync_progress(&self, base_url: String, token: String) -> Result<u32, FfiError> {
        let client = LanClient::new(base_url, token)?;
        let local_items = self.core.library.merge_progress(&[])?;
        let merged = self.rt.block_on(client.sync_progress(&local_items))?;
        let final_merged: Vec<ProgressSyncItem> = self.core.library.merge_progress(&merged)?;
        Ok(final_merged.len() as u32)
    }

    /// Browse a WebDAV NAS directory.
    pub fn webdav_list_dir(
        &self,
        base_url: String,
        username: Option<String>,
        password: Option<String>,
        rel_path: String,
    ) -> Result<Vec<FfiRemoteEntry>, FfiError> {
        let client = WebDavClient::new(&base_url, username, password)?;
        let entries = self.rt.block_on(client.list_dir(&rel_path))?;
        Ok(entries.into_iter().map(FfiRemoteEntry::from).collect())
    }

    /// Open a remote WebDAV CBZ/ZIP directly via HTTP Range requests (no full download!).
    pub fn open_webdav_book(
        &self,
        source_id: String,
        file_url: String,
        username: Option<String>,
        password: Option<String>,
        display_name: String,
    ) -> Result<Arc<MaaiBook>, FfiError> {
        let src = BookSource::RemoteWebDav {
            source_id,
            url: file_url,
            username,
            password,
            display_name,
        };
        let session = self.rt.block_on(self.core.open_source(src, None))?;
        Ok(Arc::new(MaaiBook { session }))
    }

    /// Browse an SMB2/SMB3 NAS share directory (pure Rust, zero Samba C dep).
    pub fn smb_list_dir(
        &self,
        host: String,
        share: String,
        username: Option<String>,
        password: Option<String>,
        rel_path: String,
    ) -> Result<Vec<FfiRemoteEntry>, FfiError> {
        let client = SmbClient::new(host, share, username, password);
        let entries = self.rt.block_on(client.list_dir(&rel_path))?;
        Ok(entries.into_iter().map(FfiRemoteEntry::from).collect())
    }

    /// Open a remote SMB CBZ/ZIP directly via positional reads (no full download!).
    pub fn open_smb_book(
        &self,
        source_id: String,
        host: String,
        share: String,
        remote_path: String,
        username: Option<String>,
        password: Option<String>,
        display_name: String,
    ) -> Result<Arc<MaaiBook>, FfiError> {
        let src = BookSource::RemoteSmb {
            source_id,
            host,
            share,
            remote_path,
            username,
            password,
            display_name,
        };
        let session = self.rt.block_on(self.core.open_source(src, None))?;
        Ok(Arc::new(MaaiBook { session }))
    }

    pub fn save_remote_source_json(&self, json: String) -> Result<(), FfiError> {
        let cfg: RemoteSourceConfig = serde_json::from_str(&json)
            .map_err(|e| FfiError::Message { msg: e.to_string() })?;
        self.core.library.save_remote_source(&cfg)?;
        Ok(())
    }

    pub fn list_remote_sources_json(&self) -> Result<String, FfiError> {
        let list = self.core.library.list_remote_sources()?;
        serde_json::to_string(&list).map_err(|e| FfiError::Message { msg: e.to_string() })
    }
}

#[derive(uniffi::Object)]
pub struct MaaiBook {
    session: Arc<BookSession>,
}

#[uniffi::export]
impl MaaiBook {
    pub fn title(&self) -> String {
        self.session.title.clone()
    }

    pub fn page_count(&self) -> u32 {
        self.session.page_count() as u32
    }

    pub fn pages(&self) -> Vec<FfiPageMeta> {
        self.session
            .pages()
            .into_iter()
            .map(|p| FfiPageMeta {
                index: p.index as u32,
                name: p.name,
                mime: p.mime,
                size: p.size,
                width: p.width,
                height: p.height,
            })
            .collect()
    }

    /// Zero-copy path for Android `ImageDecoder.createSource(File)` and `BitmapRegionDecoder`!
    /// Materializes the page into the disk cache (or returns its direct path) without passing pixel buffers through JVM heap.
    pub fn ensure_page_file(&self, index: u32) -> Result<String, FfiError> {
        let p = self.session.ensure_page_file(index as usize)?;
        Ok(p.to_string_lossy().to_string())
    }

    /// Direct compressed byte read (for fast small RAM-cached pages).
    pub fn read_page_bytes(&self, index: u32) -> Result<Vec<u8>, FfiError> {
        let bytes = self.session.read_page_bytes(index as usize)?;
        Ok(bytes.to_vec())
    }
}
