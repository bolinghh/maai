pub mod zip_reader;

use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::Arc,
};

#[cfg(any(feature = "rar", feature = "sevenz"))]
use parking_lot::Mutex;
use parking_lot::RwLock;
use serde::{Deserialize, Serialize};

use crate::{
    archive::zip_reader::{ConcurrentZip, ZipEntryInfo},
    cache::CacheManager,
    comic_info::ComicInfoMeta,
    error::{MaaiError, Result},
    pipeline::probe_dimensions,
    source::{materialize_to_file, LocalFileSource, RandomAccessRead},
};

pub(crate) const MAX_PAGE_BYTES: u64 = 128 * 1024 * 1024;
const ARCHIVE_RAM_PAGE_BYTES: u64 = 6 * 1024 * 1024;

pub(crate) fn read_page_file(path: &Path) -> Result<Vec<u8>> {
    let file = fs::File::open(path)?;
    let len = file.metadata()?.len();
    if !(1..=MAX_PAGE_BYTES).contains(&len) {
        return Err(MaaiError::Archive(
            "empty page or page exceeds 128 MB safety limit".into(),
        ));
    }
    let mut data = Vec::with_capacity(len as usize);
    file.take(len).read_to_end(&mut data)?;
    if data.len() as u64 != len {
        return Err(MaaiError::Archive("incomplete page".into()));
    }
    Ok(data)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BookKind {
    Directory,
    Zip,
    Epub,
    Mobi,
    Rar,
    SevenZ,
    Pdf,
    RemoteLan,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PageMeta {
    pub index: usize,
    pub name: String,
    pub mime: String,
    pub size: u64,
    pub width: Option<u32>,
    pub height: Option<u32>,
}

impl PageMeta {
    /// Heuristic spread detection (landscape pages with aspect ratio > 1.25).
    pub fn is_spread(&self) -> bool {
        match (self.width, self.height) {
            (Some(w), Some(h)) if h > 0 => (w as f32 / h as f32) > 1.25,
            _ => false,
        }
    }
}

pub fn is_image_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    if lower.contains("__macosx/") || lower.starts_with('.') || lower.contains("/.") {
        return false;
    }
    matches!(
        Path::new(&lower).extension().and_then(|e| e.to_str()),
        Some("jpg" | "jpeg" | "png" | "webp" | "gif" | "bmp" | "tif" | "tiff" | "avif" | "jxl")
    )
}

pub fn is_supported_book_ext(ext: &str) -> bool {
    matches!(
        ext.to_ascii_lowercase().as_str(),
        "cbz" | "zip" | "cbr" | "rar" | "cb7" | "7z" | "epub" | "mobi" | "azw3" | "pdf"
    )
}

pub fn guess_mime_from_name(name: &str) -> &'static str {
    match Path::new(name)
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .as_deref()
    {
        Some("jpg" | "jpeg") => "image/jpeg",
        Some("png") => "image/png",
        Some("webp") => "image/webp",
        Some("gif") => "image/gif",
        Some("bmp") => "image/bmp",
        Some("tif" | "tiff") => "image/tiff",
        Some("avif") => "image/avif",
        Some("pdf") => "application/pdf",
        _ => "application/octet-stream",
    }
}

enum BookBackend {
    Directory(Vec<PathBuf>),
    Zip {
        zip: Arc<ConcurrentZip>,
        entries: Vec<ZipEntryInfo>,
    },
    Mobi {
        source: Arc<dyn RandomAccessRead>,
        entries: Vec<crate::mobi::MobiImageEntry>,
    },
    #[cfg(feature = "rar")]
    Rar {
        local_path: PathBuf,
        password: Option<String>,
        names: Vec<String>,
        solid_lock: Mutex<()>,
    },
    #[cfg(feature = "sevenz")]
    SevenZ {
        local_path: PathBuf,
        password: Option<String>,
        names: Vec<String>,
        solid_lock: Mutex<()>,
    },
    Pdf {
        local_path: PathBuf,
        engine: crate::pdf::PdfEngine,
    },
    #[cfg(feature = "remote-lan")]
    RemoteLan {
        client: crate::remote::lan::LanClient,
        book_id: String,
    },
}

/// Active reading session for a single comic/manga volume.
/// Thread-safe (`Send + Sync`), lock-free for Directory/Zip/Epub/Mobi/LAN reads.
pub struct BookSession {
    pub book_key: String,
    pub title: String,
    pub kind: BookKind,
    pub comic_info: Option<ComicInfoMeta>,
    pages: RwLock<Vec<PageMeta>>,
    backend: BookBackend,
    cache: Arc<CacheManager>,
}

impl BookSession {
    /// Open a local directory or archive file.
    pub fn open_local(
        path: &Path,
        password: Option<String>,
        cache: Arc<CacheManager>,
    ) -> Result<Arc<Self>> {
        let meta = fs::metadata(path)?;
        let title = path
            .file_stem()
            .or_else(|| path.file_name())
            .map(|s| s.to_string_lossy().to_string())
            .unwrap_or_else(|| "Untitled".into());
        let book_key = compute_book_key(path, meta.len());

        if meta.is_dir() {
            return Self::open_directory(path, title, book_key, cache);
        }

        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();

        if ext == "pdf" {
            let (engine, pages) = crate::pdf::PdfEngine::open(path, password)?;
            return Ok(Arc::new(Self {
                book_key,
                title,
                kind: BookKind::Pdf,
                comic_info: crate::comic_info::read_sidecar_comic_info(path),
                pages: RwLock::new(pages),
                backend: BookBackend::Pdf {
                    local_path: path.to_path_buf(),
                    engine,
                },
                cache,
            }));
        }

        let source: Arc<dyn RandomAccessRead> = Arc::new(LocalFileSource::open(path)?);
        Self::open_random_access(source, &ext, title, book_key, password, cache)
    }

    /// Open any `RandomAccessRead` (local file, Android SAF fd, WebDAV Range, or SMB2).
    pub fn open_random_access(
        source: Arc<dyn RandomAccessRead>,
        ext: &str,
        title: String,
        book_key: String,
        password: Option<String>,
        cache: Arc<CacheManager>,
    ) -> Result<Arc<Self>> {
        let ext = ext.to_ascii_lowercase();
        match ext.as_str() {
            "cbz" | "zip" => {
                let zip = Arc::new(ConcurrentZip::open(Arc::clone(&source), password)?);
                let mut entries: Vec<ZipEntryInfo> = zip
                    .entries()
                    .iter()
                    .filter(|e| is_image_name(&e.name))
                    .cloned()
                    .collect();
                entries.sort_by(|a, b| natord::compare(&a.name, &b.name));

                // Parse embedded ComicInfo.xml if present (tiny read)
                let comic_info = zip
                    .entries()
                    .iter()
                    .find(|e| crate::comic_info::is_comic_info_name(&e.name))
                    .filter(|e| e.uncompressed_size <= crate::comic_info::MAX_COMIC_INFO_BYTES)
                    .and_then(|e| zip.read_entry(e).ok())
                    .and_then(|bytes| crate::comic_info::parse_comic_info_bytes(&bytes))
                    .or_else(|| {
                        source
                            .local_path()
                            .and_then(crate::comic_info::read_sidecar_comic_info)
                    });

                let pages = entries
                    .iter()
                    .enumerate()
                    .map(|(i, e)| PageMeta {
                        index: i,
                        name: e.name.clone(),
                        mime: guess_mime_from_name(&e.name).to_string(),
                        size: e.uncompressed_size,
                        width: None,
                        height: None,
                    })
                    .collect();

                Ok(Arc::new(Self {
                    book_key,
                    title,
                    kind: BookKind::Zip,
                    comic_info,
                    pages: RwLock::new(pages),
                    backend: BookBackend::Zip { zip, entries },
                    cache,
                }))
            }
            "epub" => {
                let local_path = materialize_to_file(
                    source.as_ref(),
                    &cache.disk_path(&book_key, "source.epub"),
                )?;
                let (listed, _archive, comic_info) =
                    crate::epub::list_epub_with_archive(&local_path)
                        .map_err(MaaiError::Archive)?;
                let zip = Arc::new(ConcurrentZip::open(
                    Arc::new(LocalFileSource::open(&local_path)?),
                    None,
                )?);
                let by_index: std::collections::HashMap<usize, ZipEntryInfo> = zip
                    .entries()
                    .iter()
                    .map(|e| (e.index, e.clone()))
                    .collect();
                let mut entries = Vec::with_capacity(listed.len());
                for (_name, _size, entry_idx) in listed {
                    if let Some(info) = by_index.get(&entry_idx) {
                        entries.push(info.clone());
                    }
                }
                let pages = entries
                    .iter()
                    .enumerate()
                    .map(|(i, e)| PageMeta {
                        index: i,
                        name: e.name.clone(),
                        mime: guess_mime_from_name(&e.name).to_string(),
                        size: e.uncompressed_size,
                        width: None,
                        height: None,
                    })
                    .collect();
                Ok(Arc::new(Self {
                    book_key,
                    title,
                    kind: BookKind::Epub,
                    comic_info,
                    pages: RwLock::new(pages),
                    backend: BookBackend::Zip { zip, entries },
                    cache,
                }))
            }
            "mobi" | "azw3" => {
                let local_path = materialize_to_file(
                    source.as_ref(),
                    &cache.disk_path(&book_key, "source.mobi"),
                )?;
                let (entries, comic_info) =
                    crate::mobi::list_mobi_images(&local_path).map_err(MaaiError::Archive)?;
                let local_src: Arc<dyn RandomAccessRead> =
                    Arc::new(LocalFileSource::open(&local_path)?);
                let pages = entries
                    .iter()
                    .enumerate()
                    .map(|(i, e)| PageMeta {
                        index: i,
                        name: e.name.clone(),
                        mime: guess_mime_from_name(&e.name).to_string(),
                        size: e.length,
                        width: None,
                        height: None,
                    })
                    .collect();
                Ok(Arc::new(Self {
                    book_key,
                    title,
                    kind: BookKind::Mobi,
                    comic_info,
                    pages: RwLock::new(pages),
                    backend: BookBackend::Mobi {
                        source: local_src,
                        entries,
                    },
                    cache,
                }))
            }
            #[cfg(feature = "rar")]
            "cbr" | "rar" => {
                let local_path = materialize_to_file(
                    source.as_ref(),
                    &cache.disk_path(&book_key, "source.rar"),
                )?;
                let listing = match password.as_deref() {
                    Some(pw) => unrar::Archive::with_password(&local_path, pw).open_for_listing(),
                    None => unrar::Archive::new(&local_path).open_for_listing(),
                }
                .map_err(|e| MaaiError::Archive(e.to_string()))?;

                let mut items: Vec<(String, u64)> = listing
                    .filter_map(|r| r.ok())
                    .filter(|e| e.is_file() && is_image_name(&e.filename.to_string_lossy()))
                    .map(|e| (e.filename.to_string_lossy().to_string(), e.unpacked_size))
                    .collect();
                items.sort_by(|a, b| natord::compare(&a.0, &b.0));

                let pages = items
                    .iter()
                    .enumerate()
                    .map(|(i, (name, size))| PageMeta {
                        index: i,
                        name: name.clone(),
                        mime: guess_mime_from_name(name).to_string(),
                        size: *size,
                        width: None,
                        height: None,
                    })
                    .collect();
                let names = items.into_iter().map(|(n, _)| n).collect();
                let comic_info = crate::comic_info::read_comic_info(
                    local_path.to_string_lossy().to_string(),
                )
                .ok()
                .flatten();

                Ok(Arc::new(Self {
                    book_key,
                    title,
                    kind: BookKind::Rar,
                    comic_info,
                    pages: RwLock::new(pages),
                    backend: BookBackend::Rar {
                        local_path,
                        password,
                        names,
                        solid_lock: Mutex::new(()),
                    },
                    cache,
                }))
            }
            #[cfg(feature = "sevenz")]
            "cb7" | "7z" => {
                let local_path = materialize_to_file(
                    source.as_ref(),
                    &cache.disk_path(&book_key, "source.7z"),
                )?;
                let pw = password
                    .as_deref()
                    .map(sevenz_rust::Password::from)
                    .unwrap_or_else(sevenz_rust::Password::empty);
                let reader = sevenz_rust::SevenZReader::open(&local_path, pw)
                    .map_err(|e| MaaiError::Archive(e.to_string()))?;

                let mut items: Vec<(String, u64)> = reader
                    .archive()
                    .files
                    .iter()
                    .filter(|e| !e.is_directory() && is_image_name(e.name()))
                    .map(|e| (e.name().to_string(), e.size()))
                    .collect();
                items.sort_by(|a, b| natord::compare(&a.0, &b.0));

                let pages = items
                    .iter()
                    .enumerate()
                    .map(|(i, (name, size))| PageMeta {
                        index: i,
                        name: name.clone(),
                        mime: guess_mime_from_name(name).to_string(),
                        size: *size,
                        width: None,
                        height: None,
                    })
                    .collect();
                let names = items.into_iter().map(|(n, _)| n).collect();
                let comic_info = crate::comic_info::read_comic_info(
                    local_path.to_string_lossy().to_string(),
                )
                .ok()
                .flatten();

                Ok(Arc::new(Self {
                    book_key,
                    title,
                    kind: BookKind::SevenZ,
                    comic_info,
                    pages: RwLock::new(pages),
                    backend: BookBackend::SevenZ {
                        local_path,
                        password,
                        names,
                        solid_lock: Mutex::new(()),
                    },
                    cache,
                }))
            }
            "pdf" => {
                // Stream remote/WebDAV/SMB/SAF PDFs directly via PDFium custom file access + 32 MiB
                // sparse LRU block cache across Windows, macOS, Linux, and Android.
                let (engine, pages) =
                    crate::pdf::PdfEngine::open_random_access(source, password)?;
                Ok(Arc::new(Self {
                    book_key,
                    title,
                    kind: BookKind::Pdf,
                    comic_info: None,
                    pages: RwLock::new(pages),
                    backend: BookBackend::Pdf {
                        local_path: PathBuf::new(),
                        engine,
                    },
                    cache,
                }))
            }
            _ => Err(MaaiError::Unsupported(format!("unsupported format: {ext}"))),
        }
    }

    #[cfg(feature = "remote-lan")]
    pub fn open_remote_lan(
        client: crate::remote::lan::LanClient,
        book_id: String,
        title: String,
        pages: Vec<PageMeta>,
        cache: Arc<CacheManager>,
    ) -> Arc<Self> {
        let book_key = format!("lan-{}", book_id);
        Arc::new(Self {
            book_key,
            title,
            kind: BookKind::RemoteLan,
            comic_info: None,
            pages: RwLock::new(pages),
            backend: BookBackend::RemoteLan { client, book_id },
            cache,
        })
    }

    fn open_directory(
        dir: &Path,
        title: String,
        book_key: String,
        cache: Arc<CacheManager>,
    ) -> Result<Arc<Self>> {
        let mut files: Vec<PathBuf> = fs::read_dir(dir)?
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| {
                p.is_file()
                    && p.file_name()
                        .and_then(|n| n.to_str())
                        .is_some_and(is_image_name)
            })
            .collect();
        files.sort_by(|a, b| {
            let an = a.file_name().map(|s| s.to_string_lossy()).unwrap_or_default();
            let bn = b.file_name().map(|s| s.to_string_lossy()).unwrap_or_default();
            natord::compare(&an, &bn)
        });

        // Avoid N synchronous stat + header-read syscalls on open; dimensions are probed lazily around initial_page
        let pages = files
            .iter()
            .enumerate()
            .map(|(i, p)| {
                let name = p
                    .file_name()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_default();
                PageMeta {
                    index: i,
                    mime: guess_mime_from_name(&name).to_string(),
                    name,
                    size: 0,
                    width: None,
                    height: None,
                }
            })
            .collect();

        let comic_info = crate::comic_info::read_comic_info(dir.to_string_lossy().to_string())
            .ok()
            .flatten();

        Ok(Arc::new(Self {
            book_key,
            title,
            kind: BookKind::Directory,
            comic_info,
            pages: RwLock::new(pages),
            backend: BookBackend::Directory(files),
            cache,
        }))
    }

    pub fn page_count(&self) -> usize {
        self.pages.read().len()
    }

    pub fn pages(&self) -> Vec<PageMeta> {
        self.pages.read().clone()
    }

    pub fn pdf_path(&self) -> Option<&Path> {
        match &self.backend {
            BookBackend::Pdf { local_path, .. } => Some(local_path.as_path()),
            _ => None,
        }
    }

    /// Probe dimensions of a single page using header-only reads (microseconds for Directory/ZIP/Mobi).
    pub fn probe_page_dimensions(&self, index: usize) -> Option<(u32, u32)> {
        {
            let pages = self.pages.read();
            let p = pages.get(index)?;
            if let (Some(w), Some(h)) = (p.width, p.height) {
                return Some((w, h));
            }
        }
        let dims = match &self.backend {
            BookBackend::Directory(paths) => paths
                .get(index)
                .and_then(|p| imagesize::size(p).ok())
                .map(|s| (s.width as u32, s.height as u32)),
            BookBackend::Zip { zip, entries } => entries
                .get(index)
                .and_then(|e| zip.read_prefix(e, 64 * 1024).ok())
                .and_then(|prefix| probe_dimensions(&prefix)),
            BookBackend::Mobi { source, entries } => entries
                .get(index)
                .and_then(|e| {
                    let len = (e.length as usize).min(64 * 1024);
                    source.read_vec_at(e.offset, len).ok()
                })
                .and_then(|prefix| probe_dimensions(&prefix)),
            _ => None,
        };
        if let Some((w, h)) = dims {
            let mut pages = self.pages.write();
            if let Some(p) = pages.get_mut(index) {
                p.width = Some(w);
                p.height = Some(h);
            }
        }
        dims
    }

    /// Read compressed image bytes for `index` (hits L2 RAM -> L3 Disk -> Archive).
    pub fn read_page_bytes(&self, index: usize) -> Result<Arc<[u8]>> {
        let total = self.page_count();
        if index >= total {
            return Err(MaaiError::PageOutOfRange { index, total });
        }

        if let Some(hit) = self.cache.get_raw(&self.book_key, index) {
            return Ok(hit);
        }

        let bytes = match &self.backend {
            BookBackend::Directory(paths) => read_page_file(&paths[index])?,
            BookBackend::Zip { zip, entries } => zip.read_entry(&entries[index])?,
            BookBackend::Mobi { source, entries } => {
                let e = &entries[index];
                if e.length > MAX_PAGE_BYTES {
                    return Err(MaaiError::Archive("MOBI page exceeds 128 MB limit".into()));
                }
                source.read_vec_at(e.offset, e.length as usize)?
            }
            #[cfg(feature = "rar")]
            BookBackend::Rar {
                local_path,
                password,
                names,
                solid_lock,
            } => {
                let _guard = solid_lock.lock();
                if let Some(disk_hit) = self.cache.read_disk(&self.book_key, &format!("p-{index}.bin")) {
                    disk_hit
                } else {
                    self.extract_rar_through(local_path, password.as_deref(), names, index)?
                }
            }
            #[cfg(feature = "sevenz")]
            BookBackend::SevenZ {
                local_path,
                password,
                names,
                solid_lock,
            } => {
                let _guard = solid_lock.lock();
                if let Some(disk_hit) = self.cache.read_disk(&self.book_key, &format!("p-{index}.bin")) {
                    disk_hit
                } else {
                    self.extract_7z_through(local_path, password.as_deref(), names, index)?
                }
            }
            BookBackend::Pdf { engine, .. } => {
                let disk_name = format!("pdf-pdfium-p{index}-2000.jpg");
                if let Some(disk_hit) = self.cache.read_disk(&self.book_key, &disk_name) {
                    disk_hit
                } else {
                    let jpg = engine.render_page(index, 2000)?;
                    let _ = self.cache.write_disk(&self.book_key, &disk_name, &jpg);
                    jpg
                }
            }
            #[cfg(feature = "remote-lan")]
            BookBackend::RemoteLan { client, book_id } => {
                if let Some(disk_hit) = self.cache.read_disk(&self.book_key, &format!("p-{index}.bin")) {
                    disk_hit
                } else {
                    let data = client.fetch_page_blocking(book_id, index, None, None)?;
                    let _ = self.cache.write_disk(&self.book_key, &format!("p-{index}.bin"), &data);
                    data
                }
            }
        };

        // Backfill page dimensions cheaply if not yet known
        if let Some((w, h)) = probe_dimensions(&bytes) {
            let mut pages = self.pages.write();
            if let Some(p) = pages.get_mut(index) {
                if p.width.is_none() {
                    p.width = Some(w);
                    p.height = Some(h);
                }
            }
        }

        let shared: Arc<[u8]> = Arc::from(bytes);
        // Bypass `raw_ram` for huge single pages (> 4 MB in Directory where OS page cache already holds it,
        // or > 6 MB for archives) so giant scans never evict the entire L2 raw cache or double-buffer in heap.
        let ram_limit = match &self.backend {
            BookBackend::Directory(_) => 4 * 1024 * 1024,
            _ => ARCHIVE_RAM_PAGE_BYTES as usize,
        };
        if shared.len() <= ram_limit {
            self.cache.put_raw(&self.book_key, index, Arc::clone(&shared));
        }
        Ok(shared)
    }

    /// Ensure page bytes exist on disk and return the path (for Android zero-copy `ImageDecoder(File)`).
    pub fn ensure_page_file(&self, index: usize) -> Result<PathBuf> {
        if let BookBackend::Directory(paths) = &self.backend {
            return paths
                .get(index)
                .cloned()
                .ok_or(MaaiError::PageOutOfRange {
                    index,
                    total: paths.len(),
                });
        }
        let disk_name = format!("p-{index}.bin");
        let path = self.cache.disk_path(&self.book_key, &disk_name);
        if path.is_file() {
            return Ok(path);
        }
        let bytes = self.read_page_bytes(index)?;
        self.cache.write_disk(&self.book_key, &disk_name, &bytes)
    }

    #[cfg(feature = "rar")]
    fn extract_rar_through(
        &self,
        local_path: &Path,
        password: Option<&str>,
        names: &[String],
        target_index: usize,
    ) -> Result<Vec<u8>> {
        let index_by_name: std::collections::HashMap<&str, usize> = names
            .iter()
            .enumerate()
            .map(|(i, n)| (n.as_str(), i))
            .collect();
        let mut archive = match password {
            Some(pw) => unrar::Archive::with_password(local_path, pw).open_for_processing(),
            None => unrar::Archive::new(local_path).open_for_processing(),
        }
        .map_err(|e| MaaiError::Archive(e.to_string()))?;
        let is_solid = archive.is_solid();

        while let Some(header) = archive
            .read_header()
            .map_err(|e| MaaiError::Archive(e.to_string()))?
        {
            let name = header.entry().filename.to_string_lossy().to_string();
            if let Some(&idx) = index_by_name.get(name.as_str()) {
                // Non-solid RAR: seek directly over all other entries in O(1) without decompressing!
                if idx != target_index
                    && (!is_solid || header.entry().unpacked_size > ARCHIVE_RAM_PAGE_BYTES)
                {
                    archive = header
                        .skip()
                        .map_err(|e| MaaiError::Archive(e.to_string()))?;
                    continue;
                }
                if header.entry().unpacked_size > MAX_PAGE_BYTES {
                    return Err(MaaiError::Archive("RAR page exceeds 128 MB limit".into()));
                }
                let already_ram = self.cache.get_raw(&self.book_key, idx).is_some();
                if idx == target_index || (is_solid && !already_ram) {
                    let (data, next) = header
                        .read()
                        .map_err(|e| MaaiError::Archive(e.to_string()))?;
                    if idx == target_index {
                        let _ = self
                            .cache
                            .write_disk(&self.book_key, &format!("p-{idx}.bin"), &data);
                        return Ok(data);
                    }
                    // For solid archives, stash passed entries in L2 RAM (zero blocking disk writes!)
                    self.cache.put_raw(&self.book_key, idx, Arc::from(data));
                    archive = next;
                    continue;
                }
            }
            archive = header
                .skip()
                .map_err(|e| MaaiError::Archive(e.to_string()))?;
        }
        Err(MaaiError::Archive("RAR page entry not found".into()))
    }

    #[cfg(feature = "sevenz")]
    fn extract_7z_through(
        &self,
        local_path: &Path,
        password: Option<&str>,
        names: &[String],
        target_index: usize,
    ) -> Result<Vec<u8>> {
        let index_by_name: std::collections::HashMap<&str, usize> = names
            .iter()
            .enumerate()
            .map(|(i, n)| (n.as_str(), i))
            .collect();
        let pw = password
            .map(sevenz_rust::Password::from)
            .unwrap_or_else(sevenz_rust::Password::empty);
        // Only the block containing the target page needs decompression. Inside
        // a solid block, every preceding stream (including metadata) must be read.
        let mut file = fs::File::open(local_path)?;
        let len = file.metadata()?.len();
        let archive = sevenz_rust::Archive::read(&mut file, len, pw.as_slice())
            .map_err(|e| MaaiError::Archive(e.to_string()))?;
        let block = archive
            .files
            .iter()
            .position(|e| e.name() == names[target_index])
            .and_then(|i| {
                archive
                    .stream_map
                    .file_folder_index
                    .get(i)
                    .copied()
                    .flatten()
            })
            .filter(|&i| i < archive.folders.len())
            .ok_or_else(|| MaaiError::Archive("7z page stream not found".into()))?;
        let mut target_data: Option<Vec<u8>> = None;

        sevenz_rust::BlockDecoder::new(block, &archive, pw.as_slice(), &mut file)
            .for_each_entries(&mut |entry, r| {
                if let Some(&idx) = index_by_name.get(entry.name()) {
                    if idx != target_index
                        && (entry.size() > ARCHIVE_RAM_PAGE_BYTES
                            || self.cache.get_raw(&self.book_key, idx).is_some())
                    {
                        // Solid blocks must still be consumed to reach the requested entry.
                        std::io::copy(r, &mut std::io::sink())?;
                        return Ok(true);
                    }
                    if entry.size() > MAX_PAGE_BYTES {
                        return Err(sevenz_rust::Error::other("7z page exceeds 128 MB limit"));
                    }
                    let mut data = Vec::with_capacity(entry.size() as usize);
                    r.take(entry.size() + 1).read_to_end(&mut data)?;
                    if data.len() as u64 != entry.size() {
                        return Err(sevenz_rust::Error::other("7z page size mismatch"));
                    }
                    if idx == target_index {
                        let _ = self
                            .cache
                            .write_disk(&self.book_key, &format!("p-{idx}.bin"), &data);
                        target_data = Some(data);
                        return Ok(false); // Stop early once target page is decoded!
                    }
                    // Stash intermediate solid entries into L2 RAM without blocking on N disk writes
                    self.cache.put_raw(&self.book_key, idx, Arc::from(data));
                } else {
                    std::io::copy(r, &mut std::io::sink())?;
                }
                Ok(true)
            })
            .map_err(|e| MaaiError::Archive(e.to_string()))?;

        target_data.ok_or_else(|| MaaiError::Archive("7z page entry not found".into()))
    }
}

pub fn compute_book_key(path: &Path, len: u64) -> String {
    use std::hash::{Hash, Hasher};
    let mut h = std::collections::hash_map::DefaultHasher::new();
    path.to_string_lossy().hash(&mut h);
    len.hash(&mut h);
    format!("bk-{:016x}", h.finish())
}
