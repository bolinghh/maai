use std::{
    fs::File,
    io::{self, Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::Arc,
};

use moka::sync::Cache;
use serde::{Deserialize, Serialize};

use crate::error::{MaaiError, Result};

/// Stateless, thread-safe positional reader.
///
/// Unlike `std::io::Seek + Read`, positional reads (`read_at`) never mutate a shared
/// kernel file cursor, allowing arbitrary concurrent reads on a single OS file handle
/// (both Windows `FileExt::seek_read` and Unix/Android `FileExt::read_at`), as well as
/// HTTP Range / SMB2 `read_at` remote sources.
pub trait RandomAccessRead: Send + Sync + 'static {
    fn len(&self) -> u64;
    fn is_empty(&self) -> bool {
        self.len() == 0
    }
    fn read_at(&self, offset: u64, buf: &mut [u8]) -> io::Result<usize>;

    fn read_exact_at(&self, mut offset: u64, mut buf: &mut [u8]) -> io::Result<()> {
        while !buf.is_empty() {
            let n = self.read_at(offset, buf)?;
            if n == 0 {
                return Err(io::Error::new(
                    io::ErrorKind::UnexpectedEof,
                    "unexpected EOF during positional read",
                ));
            }
            offset += n as u64;
            buf = &mut buf[n..];
        }
        Ok(())
    }

    fn read_vec_at(&self, offset: u64, len: usize) -> io::Result<Vec<u8>> {
        if len as u64 > self.len().saturating_sub(offset) {
            return Err(io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "read past end of source",
            ));
        }
        let mut out = vec![0u8; len];
        self.read_exact_at(offset, &mut out)?;
        Ok(out)
    }

    /// Optional backing local path (available for local files or materialized caches).
    /// Used by C++ libraries like `unrar` that require a filesystem path.
    fn local_path(&self) -> Option<&Path> {
        None
    }
}

/// Lock-free positional file reader backed by a single OS `File`.
pub struct LocalFileSource {
    file: File,
    len: u64,
    path: Option<PathBuf>,
}

impl LocalFileSource {
    pub fn open(path: impl AsRef<Path>) -> Result<Self> {
        let path = path.as_ref().to_path_buf();
        let file = File::open(&path)?;
        let len = file.metadata()?.len();
        Ok(Self {
            file,
            len,
            path: Some(path),
        })
    }

    /// Wrap an already-opened OS `File` (e.g. Android SAF `ParcelFileDescriptor.detachFd()`).
    /// Returns `Err` if the descriptor is a non-seekable pipe/stream (`ESPIPE`).
    pub fn from_file(mut file: File, path: Option<PathBuf>) -> Result<Self> {
        let len = file.seek(SeekFrom::End(0))?;
        file.seek(SeekFrom::Start(0))?;
        Ok(Self { file, len, path })
    }
}

impl RandomAccessRead for LocalFileSource {
    fn len(&self) -> u64 {
        self.len
    }

    #[cfg(windows)]
    fn read_at(&self, offset: u64, buf: &mut [u8]) -> io::Result<usize> {
        use std::os::windows::fs::FileExt;
        self.file.seek_read(buf, offset)
    }

    #[cfg(unix)]
    fn read_at(&self, offset: u64, buf: &mut [u8]) -> io::Result<usize> {
        use std::os::unix::fs::FileExt;
        self.file.read_at(buf, offset)
    }

    fn local_path(&self) -> Option<&Path> {
        self.path.as_deref()
    }
}

/// In-memory positional reader.
pub struct MemorySource {
    data: Arc<[u8]>,
}

impl MemorySource {
    pub fn new(data: impl Into<Arc<[u8]>>) -> Self {
        Self { data: data.into() }
    }
}

impl RandomAccessRead for MemorySource {
    fn len(&self) -> u64 {
        self.data.len() as u64
    }

    fn read_at(&self, offset: u64, buf: &mut [u8]) -> io::Result<usize> {
        if offset >= self.data.len() as u64 {
            return Ok(0);
        }
        let start = offset as usize;
        let available = self.data.len() - start;
        let to_copy = available.min(buf.len());
        buf[..to_copy].copy_from_slice(&self.data[start..start + to_copy]);
        Ok(to_copy)
    }
}

/// Block-cached wrapper around any remote `RandomAccessRead` (WebDAV Range / SMB2).
/// Dramatically reduces round-trips when parsing ZIP Central Directories or reading small headers.
pub struct BlockCachedSource<S: RandomAccessRead> {
    inner: S,
    block_size: u64,
    blocks: Cache<u64, Arc<[u8]>>,
}

impl<S: RandomAccessRead> BlockCachedSource<S> {
    pub fn new(inner: S, block_size: u64, max_cached_bytes: u64) -> Self {
        let block_size = block_size.max(4096);
        let max_blocks = (max_cached_bytes / block_size).max(8);
        Self {
            inner,
            block_size,
            blocks: Cache::new(max_blocks),
        }
    }

    fn fetch_block(&self, block_idx: u64) -> io::Result<Arc<[u8]>> {
        self.blocks
            .try_get_with(block_idx, || {
                let start = block_idx * self.block_size;
                let len = self.inner.len().saturating_sub(start).min(self.block_size) as usize;
                self.inner.read_vec_at(start, len).map(Arc::from)
            })
            .map_err(|e| io::Error::new(e.kind(), e))
    }
}

impl<S: RandomAccessRead> RandomAccessRead for BlockCachedSource<S> {
    fn len(&self) -> u64 {
        self.inner.len()
    }

    fn read_at(&self, mut offset: u64, mut buf: &mut [u8]) -> io::Result<usize> {
        let total = self.inner.len();
        if offset >= total || buf.is_empty() {
            return Ok(0);
        }
        let mut total_read = 0usize;
        while !buf.is_empty() && offset < total {
            let block_idx = offset / self.block_size;
            let in_block = (offset % self.block_size) as usize;
            let block = self.fetch_block(block_idx)?;
            if in_block >= block.len() {
                break;
            }
            let avail = block.len() - in_block;
            let n = avail.min(buf.len());
            buf[..n].copy_from_slice(&block[in_block..in_block + n]);
            offset += n as u64;
            buf = &mut buf[n..];
            total_read += n;
        }
        Ok(total_read)
    }

    fn local_path(&self) -> Option<&Path> {
        self.inner.local_path()
    }
}

/// Cursor adapter implementing `std::io::Read + std::io::Seek` over any `Arc<dyn RandomAccessRead>`.
/// Each cursor has its own position, so multiple cursors can read the same underlying source concurrently!
#[derive(Clone)]
pub struct PositionalCursor {
    source: Arc<dyn RandomAccessRead>,
    pos: u64,
}

impl PositionalCursor {
    pub fn new(source: Arc<dyn RandomAccessRead>) -> Self {
        Self { source, pos: 0 }
    }
}

impl Read for PositionalCursor {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.source.read_at(self.pos, buf)?;
        self.pos = self.pos.saturating_add(n as u64);
        Ok(n)
    }
}

impl Seek for PositionalCursor {
    fn seek(&mut self, style: SeekFrom) -> io::Result<u64> {
        let len = self.source.len() as i64;
        let next = match style {
            SeekFrom::Start(p) => p as i64,
            SeekFrom::End(delta) => len.saturating_add(delta),
            SeekFrom::Current(delta) => (self.pos as i64).saturating_add(delta),
        };
        if next < 0 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "cannot seek before start of stream",
            ));
        }
        self.pos = next as u64;
        Ok(self.pos)
    }
}

/// High-level descriptor of where a book comes from.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum BookSource {
    LocalFile {
        path: PathBuf,
    },
    LocalDir {
        path: PathBuf,
    },
    /// Android SAF file descriptor transferred via `detachFd()`.
    #[serde(skip)]
    RawFd {
        fd: i32,
        display_name: String,
        cache_key: String,
    },
    /// Remote file on WebDAV server (read via HTTP Range requests).
    RemoteWebDav {
        source_id: String,
        url: String,
        username: Option<String>,
        password: Option<String>,
        display_name: String,
    },
    /// Remote file on SMB2/SMB3 share (read via pure-Rust SMB positional read).
    RemoteSmb {
        source_id: String,
        host: String,
        share: String,
        remote_path: String,
        username: Option<String>,
        password: Option<String>,
        display_name: String,
    },
    /// Book served by a remote `maai-server` (Windows PC or NAS Docker).
    RemoteLan {
        source_id: String,
        base_url: String,
        token: String,
        book_id: String,
        display_name: String,
    },
}

/// Materialize any `RandomAccessRead` to a local cache file if it doesn't already have a local path.
/// Used for solid archives (`unrar`) or non-seekable streams.
pub fn materialize_to_file(
    source: &dyn RandomAccessRead,
    dest_path: &Path,
) -> Result<PathBuf> {
    if let Some(p) = source.local_path() {
        return Ok(p.to_path_buf());
    }
    if dest_path.is_file() && dest_path.metadata().map(|m| m.len()).unwrap_or(0) == source.len() {
        return Ok(dest_path.to_path_buf());
    }
    if let Some(parent) = dest_path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = dest_path.with_extension(format!("tmp-{}", uuid::Uuid::new_v4()));
    let result = (|| -> io::Result<()> {
        let mut out = File::create_new(&tmp)?;
        let mut offset = 0u64;
        let total = source.len();
        let mut buf = vec![0u8; 256 * 1024];
        while offset < total {
            let count = (total - offset).min(buf.len() as u64) as usize;
            source.read_exact_at(offset, &mut buf[..count])?;
            io::Write::write_all(&mut out, &buf[..count])?;
            offset += count as u64;
        }
        drop(out);
        std::fs::rename(&tmp, dest_path)
    })();
    if let Err(err) = result {
        let _ = std::fs::remove_file(&tmp);
        return Err(MaaiError::Io(err));
    }
    Ok(dest_path.to_path_buf())
}
