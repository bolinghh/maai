use std::{
    io::{BufReader, Read, Seek, SeekFrom},
    sync::Arc,
};

use flate2::read::DeflateDecoder;
use zip::{CompressionMethod, ZipArchive};

use crate::{
    error::{MaaiError, Result},
    source::{PositionalCursor, RandomAccessRead},
};

use super::MAX_PAGE_BYTES;

// Limit the actual output too, even when the central directory reports a smaller size.
fn read_entry_data(mut reader: impl Read, size: u64) -> Result<Vec<u8>> {
    let mut data = Vec::with_capacity(size.min(1024 * 1024) as usize);
    reader.by_ref().take(size).read_to_end(&mut data)?;
    if data.len() as u64 != size || reader.read(&mut [0])? != 0 {
        return Err(MaaiError::Archive("ZIP entry size mismatch".into()));
    }
    Ok(data)
}

#[derive(Debug, Clone)]
pub struct ZipEntryInfo {
    pub index: usize,
    pub name: String,
    pub uncompressed_size: u64,
    pub compressed_size: u64,
    pub data_start: Option<u64>,
    pub compression: CompressionMethod,
    pub encrypted: bool,
}

/// Lock-free concurrent ZIP reader over any `RandomAccessRead`.
///
/// Parses the Central Directory once at open time. Subsequent page reads:
/// - Stored (unencrypted): direct `source.read_exact_at(data_start, ...)` — zero decompression, zero lock!
/// - Deflated (unencrypted): streaming positional reads + `flate2::DeflateDecoder` — zero lock!
/// - Other methods / encrypted: opens an independent lightweight `ZipArchive<PositionalCursor>` per call — zero lock!
pub struct ConcurrentZip {
    source: Arc<dyn RandomAccessRead>,
    entries: Vec<ZipEntryInfo>,
    password: Option<String>,
}

impl ConcurrentZip {
    pub fn open(source: Arc<dyn RandomAccessRead>, password: Option<String>) -> Result<Self> {
        let cursor = PositionalCursor::new(Arc::clone(&source));
        let mut archive = ZipArchive::new(cursor)
            .map_err(|e| MaaiError::Archive(format!("failed to open zip: {e}")))?;

        let mut entries = Vec::with_capacity(archive.len());
        let mut password_required = false;

        for idx in 0..archive.len() {
            match archive.by_index_raw(idx) {
                Ok(entry) => {
                    if entry.is_dir() {
                        continue;
                    }
                    let name = entry.name().to_string();
                    let encrypted = entry.encrypted();
                    let data_start = if !encrypted {
                        Some(entry.data_start())
                    } else {
                        None
                    };
                    entries.push(ZipEntryInfo {
                        index: idx,
                        name,
                        uncompressed_size: entry.size(),
                        compressed_size: entry.compressed_size(),
                        data_start,
                        compression: entry.compression(),
                        encrypted,
                    });
                }
                Err(zip::result::ZipError::UnsupportedArchive(_)) => {
                    password_required = true;
                }
                Err(_) => {}
            }
        }

        if password_required && entries.is_empty() && password.is_none() {
            return Err(MaaiError::PasswordRequired);
        }

        Ok(Self {
            source,
            entries,
            password,
        })
    }

    pub fn entries(&self) -> &[ZipEntryInfo] {
        &self.entries
    }

    /// Read the first `max_bytes` of an entry (for ultra-fast `imagesize` dimension probing).
    pub fn read_prefix(&self, entry: &ZipEntryInfo, max_bytes: usize) -> Result<Vec<u8>> {
        if let Some(start) = entry.data_start {
            match entry.compression {
                CompressionMethod::Stored => {
                    let len = entry.uncompressed_size.min(max_bytes as u64) as usize;
                    return self.source.read_vec_at(start, len).map_err(MaaiError::Io);
                }
                CompressionMethod::Deflated => {
                    // Read a small compressed chunk (typically 2-4 KB suffices for JPEG/PNG/WebP headers).
                    let comp_len = entry
                        .compressed_size
                        .min(max_bytes.saturating_mul(2).max(4096) as u64)
                        as usize;
                    let comp = self.source.read_vec_at(start, comp_len)?;
                    let mut dec = DeflateDecoder::new(comp.as_slice());
                    let mut out = vec![0u8; max_bytes];
                    let mut filled = 0usize;
                    while filled < max_bytes {
                        match dec.read(&mut out[filled..]) {
                            Ok(0) => break,
                            Ok(n) => filled += n,
                            Err(_) => break,
                        }
                    }
                    out.truncate(filled);
                    if !out.is_empty() {
                        return Ok(out);
                    }
                }
                _ => {}
            }
        }
        // Fallback: full read
        let mut full = self.read_entry(entry)?;
        full.truncate(max_bytes);
        Ok(full)
    }

    /// Lock-free concurrent entry read.
    pub fn read_entry(&self, entry: &ZipEntryInfo) -> Result<Vec<u8>> {
        if entry.uncompressed_size > MAX_PAGE_BYTES {
            return Err(MaaiError::Archive(
                "archive page exceeds the 128 MB safety limit".into(),
            ));
        }

        if let Some(start) = entry.data_start {
            match entry.compression {
                CompressionMethod::Stored => {
                    return self
                        .source
                        .read_vec_at(start, entry.uncompressed_size as usize)
                        .map_err(MaaiError::Io);
                }
                CompressionMethod::Deflated => {
                    let mut cursor = PositionalCursor::new(Arc::clone(&self.source));
                    cursor.seek(SeekFrom::Start(start))?;
                    let input =
                        BufReader::with_capacity(64 * 1024, cursor.take(entry.compressed_size));
                    let decoder = flate2::bufread::DeflateDecoder::new(input);
                    return read_entry_data(decoder, entry.uncompressed_size);
                }
                _ => {}
            }
        }

        // Encrypted or exotic compression (bzip2 / zstd / deflate64):
        // Construct a thread-local ZipArchive over PositionalCursor (still zero mutex!).
        let cursor = PositionalCursor::new(Arc::clone(&self.source));
        let mut archive = ZipArchive::new(cursor)
            .map_err(|e| MaaiError::Archive(format!("zip reopen failed: {e}")))?;
        let file = if let Some(pw) = self.password.as_deref() {
            archive
                .by_index_decrypt(entry.index, pw.as_bytes())
                .map_err(|_| MaaiError::PasswordRequired)?
        } else {
            archive.by_index(entry.index).map_err(|e| {
                let msg = e.to_string();
                if msg.contains("Password") || msg.contains("encrypt") {
                    MaaiError::PasswordRequired
                } else {
                    MaaiError::Archive(msg)
                }
            })?
        };
        read_entry_data(file, entry.uncompressed_size)
    }
}
