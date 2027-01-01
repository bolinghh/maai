use crate::comic_info::ComicInfoMeta;
use std::{
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::Path,
};

const MAX_RECORD0_BYTES: usize = 512 * 1024;
const MAX_MOBI_IMAGE_BYTES: u64 = 128 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct MobiImageEntry {
    pub offset: u64,
    pub length: u64,
    pub name: String,
}

fn read_u16_be(bytes: &[u8], off: usize) -> Option<u16> {
    let slice = bytes.get(off..off + 2)?;
    Some(u16::from_be_bytes([slice[0], slice[1]]))
}

fn read_u32_be(bytes: &[u8], off: usize) -> Option<u32> {
    let slice = bytes.get(off..off + 4)?;
    Some(u32::from_be_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

fn sniff_image_ext(magic: &[u8]) -> Option<&'static str> {
    if magic.len() >= 3 && magic[0] == 0xFF && magic[1] == 0xD8 && magic[2] == 0xFF {
        Some("jpg")
    } else if magic.len() >= 4 && &magic[0..4] == b"\x89PNG" {
        Some("png")
    } else if magic.len() >= 4 && &magic[0..4] == b"GIF8" {
        Some("gif")
    } else if magic.len() >= 12 && &magic[0..4] == b"RIFF" && &magic[8..12] == b"WEBP" {
        Some("webp")
    } else {
        None
    }
}

struct MobiHeaderInfo {
    first_image_index: Option<usize>,
    cover_offset: Option<usize>,
    thumb_offset: Option<usize>,
    meta: Option<ComicInfoMeta>,
}

fn parse_record0(rec0: &[u8]) -> MobiHeaderInfo {
    let mut info = MobiHeaderInfo {
        first_image_index: None,
        cover_offset: None,
        thumb_offset: None,
        meta: None,
    };
    if rec0.len() < 132 || rec0.get(16..20) != Some(b"MOBI") {
        return info;
    }
    let mobi_header_len = read_u32_be(rec0, 20).unwrap_or(0) as usize;
    if let Some(first_img) = read_u32_be(rec0, 108) {
        if first_img != u32::MAX && first_img > 0 {
            info.first_image_index = Some(first_img as usize);
        }
    }
    let exth_flags = read_u32_be(rec0, 128).unwrap_or(0);
    let mut title: Option<String> = None;
    let mut author: Option<String> = None;

    if (exth_flags & 0x40) != 0 {
        let exth_start = 16usize.saturating_add(mobi_header_len);
        if rec0.get(exth_start..exth_start + 4) == Some(b"EXTH") {
            let count = read_u32_be(rec0, exth_start + 8).unwrap_or(0) as usize;
            let mut pos = exth_start + 12;
            for _ in 0..count.min(256) {
                let Some(rec_type) = read_u32_be(rec0, pos) else { break };
                let Some(rec_len) = read_u32_be(rec0, pos + 4) else { break };
                let rec_len = rec_len as usize;
                if rec_len < 8 || pos.saturating_add(rec_len) > rec0.len() {
                    break;
                }
                let payload = &rec0[pos + 8..pos + rec_len];
                match rec_type {
                    100 => {
                        if author.is_none() {
                            let s = String::from_utf8_lossy(payload).trim().to_string();
                            if !s.is_empty() {
                                author = Some(s);
                            }
                        }
                    }
                    503 => {
                        let s = String::from_utf8_lossy(payload).trim().to_string();
                        if !s.is_empty() {
                            title = Some(s);
                        }
                    }
                    201 if payload.len() >= 4 => {
                        let v = u32::from_be_bytes([payload[0], payload[1], payload[2], payload[3]]);
                        if v != u32::MAX {
                            info.cover_offset = Some(v as usize);
                        }
                    }
                    202 if payload.len() >= 4 => {
                        let v = u32::from_be_bytes([payload[0], payload[1], payload[2], payload[3]]);
                        if v != u32::MAX {
                            info.thumb_offset = Some(v as usize);
                        }
                    }
                    _ => {}
                }
                pos += rec_len;
            }
        }
    }

    if title.is_some() || author.is_some() {
        info.meta = Some(ComicInfoMeta {
            title,
            series: None,
            number: None,
            writer: author,
            penciller: None,
            summary: None,
            genre: None,
            tags: None,
            manga: None,
            language_iso: None,
            year: None,
            page_count: None,
        });
    }
    info
}

pub fn list_mobi_images(path: &Path) -> Result<(Vec<MobiImageEntry>, Option<ComicInfoMeta>), String> {
    let mut file = File::open(path).map_err(|e| format!("无法打开 MOBI 文件：{e}"))?;
    let file_len = file.metadata().map_err(|e| e.to_string())?.len();
    if file_len < 78 {
        return Err("MOBI 文件头无效".into());
    }
    let mut header = [0u8; 78];
    file.read_exact(&mut header).map_err(|e| e.to_string())?;
    let num_recs = read_u16_be(&header, 76).unwrap_or(0) as usize;
    if num_recs < 2 || num_recs > 65_535 {
        return Err("MOBI 记录表无效".into());
    }
    let table_len = num_recs * 8;
    if 78 + (table_len as u64) > file_len {
        return Err("MOBI 记录表超出文件长度".into());
    }
    let mut table = vec![0u8; table_len];
    file.read_exact(&mut table).map_err(|e| e.to_string())?;

    let mut offsets: Vec<u64> = Vec::with_capacity(num_recs + 1);
    for i in 0..num_recs {
        let off = read_u32_be(&table, i * 8).unwrap_or(0) as u64;
        offsets.push(off.min(file_len));
    }
    offsets.push(file_len);

    // Parse Record 0 for MOBI / EXTH metadata and image index hints.
    let rec0_start = offsets[0];
    let rec0_end = offsets[1].max(rec0_start);
    let rec0_len = ((rec0_end - rec0_start) as usize).min(MAX_RECORD0_BYTES);
    let mut rec0 = vec![0u8; rec0_len];
    if rec0_len > 0 {
        file.seek(SeekFrom::Start(rec0_start)).map_err(|e| e.to_string())?;
        file.read_exact(&mut rec0).map_err(|e| e.to_string())?;
    }
    let mobi_info = parse_record0(&rec0);
    let start_idx = mobi_info
        .first_image_index
        .filter(|&i| i >= 1 && i < num_recs)
        .unwrap_or(1);
    let thumb_rec_idx = mobi_info
        .first_image_index
        .zip(mobi_info.thumb_offset)
        .map(|(base, off)| base.saturating_add(off));
    let cover_rec_idx = mobi_info
        .first_image_index
        .zip(mobi_info.cover_offset)
        .map(|(base, off)| base.saturating_add(off));

    let mut raw_entries: Vec<(usize, u64, u64, &'static str)> = Vec::new();
    let mut magic = [0u8; 12];
    for idx in start_idx..num_recs {
        if thumb_rec_idx == Some(idx) {
            continue;
        }
        let start = offsets[idx];
        let end = offsets[idx + 1];
        if end <= start {
            continue;
        }
        let len = end - start;
        if len < 16 || len > MAX_MOBI_IMAGE_BYTES {
            continue;
        }
        file.seek(SeekFrom::Start(start)).map_err(|e| e.to_string())?;
        if file.read_exact(&mut magic).is_err() {
            continue;
        }
        if let Some(ext) = sniff_image_ext(&magic) {
            raw_entries.push((idx, start, len, ext));
        }
    }

    // If cover_offset points to an image record that wasn't first, move it to page 0.
    if let Some(cover_idx) = cover_rec_idx {
        if let Some(pos) = raw_entries.iter().position(|(rec_idx, _, _, _)| *rec_idx == cover_idx) {
            if pos > 0 {
                let cover = raw_entries.remove(pos);
                raw_entries.insert(0, cover);
            }
        }
    }

    if raw_entries.is_empty() {
        return Err("MOBI 文件内没有可阅读的图片页".into());
    }

    let entries: Vec<MobiImageEntry> = raw_entries
        .into_iter()
        .enumerate()
        .map(|(page_no, (_, offset, length, ext))| MobiImageEntry {
            offset,
            length,
            name: format!("{:04}.{ext}", page_no + 1),
        })
        .collect();

    Ok((entries, mobi_info.meta))
}

pub fn read_mobi_slice(path: &Path, offset: u64, length: u64) -> Result<Vec<u8>, String> {
    if length > MAX_MOBI_IMAGE_BYTES {
        return Err("MOBI 页面超过 128 MB 安全上限".into());
    }
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    file.seek(SeekFrom::Start(offset)).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; length as usize];
    file.read_exact(&mut buf).map_err(|e| e.to_string())?;
    Ok(buf)
}
