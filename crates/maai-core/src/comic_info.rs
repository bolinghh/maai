use quick_xml::{events::Event, Reader};
use serde::{Deserialize, Serialize};
use std::{
    fs::{self, File},
    io::Read,
    path::Path,
};

pub(crate) const MAX_COMIC_INFO_BYTES: u64 = 1024 * 1024;

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComicInfoMeta {
    pub title: Option<String>,
    pub series: Option<String>,
    pub number: Option<String>,
    pub writer: Option<String>,
    pub penciller: Option<String>,
    pub summary: Option<String>,
    pub genre: Option<String>,
    pub tags: Option<String>,
    pub manga: Option<String>,
    pub language_iso: Option<String>,
    pub year: Option<u32>,
    pub page_count: Option<u32>,
}

pub(crate) fn is_comic_info_name(name: &str) -> bool {
    let normalized = name.replace('\\', "/");
    let base = normalized.rsplit('/').next().unwrap_or(&normalized);
    base.eq_ignore_ascii_case("comicinfo.xml")
}

pub(crate) fn parse_comic_info_bytes(bytes: &[u8]) -> Option<ComicInfoMeta> {
    let text = String::from_utf8_lossy(bytes);
    parse_comic_info_xml(text.trim_start_matches('\u{feff}'))
}

pub(crate) fn read_sidecar_comic_info(path: &Path) -> Option<ComicInfoMeta> {
    let sidecar = sidecar_comic_info_path(path)?;
    if !sidecar.is_file() {
        return None;
    }
    let size = fs::metadata(&sidecar).map(|m| m.len()).unwrap_or(0);
    if size == 0 || size > MAX_COMIC_INFO_BYTES {
        return None;
    }
    let bytes = fs::read(&sidecar).ok()?;
    parse_comic_info_bytes(&bytes)
}

pub fn parse_comic_info_xml(xml: &str) -> Option<ComicInfoMeta> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut meta = ComicInfoMeta::default();
    let mut buf = Vec::new();
    let mut depth = 0usize;
    let mut current_tag = String::new();
    let mut text_buf = String::new();
    let mut has_root = false;

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => {
                let name = String::from_utf8_lossy(e.name().as_ref()).to_ascii_lowercase();
                if depth == 0 && name == "comicinfo" {
                    has_root = true;
                } else if depth == 1 && has_root {
                    current_tag = name;
                    text_buf.clear();
                }
                depth += 1;
            }
            Ok(Event::End(_)) => {
                depth = depth.saturating_sub(1);
                if depth == 1 && has_root && !current_tag.is_empty() {
                    let val = text_buf.trim().to_string();
                    if !val.is_empty() {
                        match current_tag.as_str() {
                            "title" => meta.title = Some(val),
                            "series" => meta.series = Some(val),
                            "number" => meta.number = Some(val),
                            "writer" => meta.writer = Some(val),
                            "penciller" => meta.penciller = Some(val),
                            "summary" => meta.summary = Some(val),
                            "genre" => meta.genre = Some(val),
                            "tags" => meta.tags = Some(val),
                            "manga" => meta.manga = Some(val),
                            "languageiso" => meta.language_iso = Some(val),
                            "year" => meta.year = val.parse::<u32>().ok(),
                            "pagecount" => meta.page_count = val.parse::<u32>().ok(),
                            _ => {}
                        }
                    }
                    text_buf.clear();
                    current_tag.clear();
                } else if depth == 0 {
                    current_tag.clear();
                    text_buf.clear();
                }
            }
            Ok(Event::Text(e)) if depth == 2 && has_root && !current_tag.is_empty() => {
                if let Ok(raw) = e.unescape() {
                    text_buf.push_str(&raw);
                }
            }
            Ok(Event::CData(e)) if depth == 2 && has_root && !current_tag.is_empty() => {
                text_buf.push_str(&String::from_utf8_lossy(e.as_ref()));
            }
            Ok(Event::Eof) => break,
            Err(_) => return None,
            _ => {}
        }
        buf.clear();
    }

    has_root.then_some(meta)
}

fn read_comic_info_bytes(path: &Path) -> Result<Option<Vec<u8>>, String> {
    let meta = fs::metadata(path).map_err(|error| error.to_string())?;
    if meta.is_dir() {
        let Ok(entries) = fs::read_dir(path) else {
            return Ok(None);
        };
        for entry in entries.flatten() {
            let candidate = entry.path();
            if candidate.is_file()
                && candidate
                    .file_name()
                    .and_then(|v| v.to_str())
                    .is_some_and(|n| n.eq_ignore_ascii_case("comicinfo.xml"))
            {
                let size = entry.metadata().map(|m| m.len()).unwrap_or(0);
                if size == 0 || size > MAX_COMIC_INFO_BYTES {
                    return Ok(None);
                }
                return fs::read(&candidate).map(Some).map_err(|e| e.to_string());
            }
        }
        return Ok(None);
    }

    let ext = path
        .extension()
        .and_then(|v| v.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();

    match ext.as_str() {
        "cbz" | "zip" => {
            let file = File::open(path).map_err(|e| e.to_string())?;
            let mut archive = zip::ZipArchive::new(file).map_err(|e| e.to_string())?;
            // Scan central directory names in RAM before seeking any local file header.
            let target_idx = archive
                .file_names()
                .enumerate()
                .find(|(_, name)| is_comic_info_name(name))
                .map(|(idx, _)| idx);
            if let Some(index) = target_idx {
                let mut entry = archive.by_index(index).map_err(|e| e.to_string())?;
                if entry.is_file() && entry.size() <= MAX_COMIC_INFO_BYTES {
                    let mut data = Vec::with_capacity(entry.size() as usize);
                    entry
                        .by_ref()
                        .take(MAX_COMIC_INFO_BYTES + 1)
                        .read_to_end(&mut data)
                        .map_err(|e| e.to_string())?;
                    if data.len() as u64 <= MAX_COMIC_INFO_BYTES {
                        return Ok(Some(data));
                    }
                }
            }
            Ok(None)
        }
        #[cfg(feature = "rar")]
        "cbr" | "rar" => {
            // Check central listing first so solid RAR archives without ComicInfo.xml are never decompressed.
            let has_info = unrar::Archive::new(path)
                .open_for_listing()
                .map_err(|e| e.to_string())?
                .filter_map(Result::ok)
                .any(|e| {
                    e.is_file()
                        && e.unpacked_size <= MAX_COMIC_INFO_BYTES
                        && is_comic_info_name(&e.filename.to_string_lossy())
                });
            if !has_info {
                return Ok(None);
            }
            let mut archive = unrar::Archive::new(path)
                .open_for_processing()
                .map_err(|e| e.to_string())?;
            while let Some(header) = archive.read_header().map_err(|e| e.to_string())? {
                let name = header.entry().filename.to_string_lossy().to_string();
                if header.entry().is_file()
                    && is_comic_info_name(&name)
                    && header.entry().unpacked_size <= MAX_COMIC_INFO_BYTES
                {
                    let (data, _) = header.read().map_err(|e| e.to_string())?;
                    if data.len() as u64 <= MAX_COMIC_INFO_BYTES {
                        return Ok(Some(data));
                    }
                    return Ok(None);
                }
                archive = header.skip().map_err(|e| e.to_string())?;
            }
            Ok(None)
        }
        #[cfg(feature = "sevenz")]
        "cb7" | "7z" => {
            let mut reader = sevenz_rust::SevenZReader::open(path, sevenz_rust::Password::empty())
                .map_err(|e| e.to_string())?;
            // Inspect 7z header table before ever invoking for_each_entries (avoids full-archive decompression).
            let has_info = reader.archive().files.iter().any(|entry| {
                !entry.is_directory()
                    && is_comic_info_name(entry.name())
                    && entry.size() <= MAX_COMIC_INFO_BYTES
            });
            if !has_info {
                return Ok(None);
            }
            let mut found: Option<Vec<u8>> = None;
            reader
                .for_each_entries(|entry, r| {
                    if !entry.is_directory()
                        && is_comic_info_name(entry.name())
                        && entry.size() <= MAX_COMIC_INFO_BYTES
                    {
                        let mut data = Vec::with_capacity(entry.size() as usize);
                        if r.take(MAX_COMIC_INFO_BYTES + 1).read_to_end(&mut data).is_ok()
                            && data.len() as u64 <= MAX_COMIC_INFO_BYTES
                        {
                            found = Some(data);
                        }
                        return Ok(false);
                    }
                    Ok(true)
                })
                .map_err(|e| e.to_string())?;
            Ok(found)
        }
        _ => Ok(None),
    }
}

fn sidecar_comic_info_path(path: &Path) -> Option<std::path::PathBuf> {
    let parent = path.parent()?;
    let stem = path.file_stem()?.to_str()?;
    Some(parent.join(format!("{stem}.ComicInfo.xml")))
}

fn escape_xml(value: &str) -> String {
    value
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&apos;")
}

pub fn build_comic_info_xml(meta: &ComicInfoMeta) -> String {
    let mut lines = vec![
        r#"<?xml version="1.0" encoding="utf-8"?>"#.to_string(),
        "<ComicInfo>".to_string(),
    ];
    let mut push = |tag: &str, value: Option<&str>| {
        if let Some(v) = value.map(str::trim).filter(|s| !s.is_empty()) {
            lines.push(format!("  <{tag}>{}</{tag}>", escape_xml(v)));
        }
    };
    push("Title", meta.title.as_deref());
    push("Series", meta.series.as_deref());
    push("Number", meta.number.as_deref());
    push("Writer", meta.writer.as_deref());
    push("Penciller", meta.penciller.as_deref());
    push("Summary", meta.summary.as_deref());
    push("Genre", meta.genre.as_deref());
    push("Tags", meta.tags.as_deref());
    push("Manga", meta.manga.as_deref());
    push("LanguageISO", meta.language_iso.as_deref());
    if let Some(year) = meta.year {
        lines.push(format!("  <Year>{year}</Year>"));
    }
    if let Some(count) = meta.page_count {
        lines.push(format!("  <PageCount>{count}</PageCount>"));
    }
    lines.push("</ComicInfo>".to_string());
    lines.join("\n")
}

pub fn read_comic_info(path: String) -> Result<Option<ComicInfoMeta>, String> {
    let target = Path::new(&path);
    if let Ok(Some(bytes)) = read_comic_info_bytes(target) {
        let text = String::from_utf8_lossy(&bytes);
        if let Some(parsed) = parse_comic_info_xml(&text) {
            return Ok(Some(parsed));
        }
    }
    if let Some(sidecar) = sidecar_comic_info_path(target) {
        if sidecar.is_file() {
            if let Ok(bytes) = fs::read(&sidecar) {
                if bytes.len() as u64 <= MAX_COMIC_INFO_BYTES {
                    let text = String::from_utf8_lossy(&bytes);
                    if let Some(parsed) = parse_comic_info_xml(&text) {
                        return Ok(Some(parsed));
                    }
                }
            }
        }
    }
    if target
        .extension()
        .and_then(|v| v.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("epub"))
    {
        if let Ok((_, _, epub_meta)) = crate::epub::list_epub_with_archive(target) {
            return Ok(epub_meta);
        }
    }
    Ok(None)
}

pub fn write_comic_info(path: String, meta: ComicInfoMeta) -> Result<String, String> {
    let target = Path::new(&path);
    let fs_meta = fs::metadata(target).map_err(|e| e.to_string())?;
    let out_path = if fs_meta.is_dir() {
        target.join("ComicInfo.xml")
    } else {
        sidecar_comic_info_path(target).ok_or_else(|| "无法确定 ComicInfo.xml 保存路径。".to_string())?
    };
    let xml = build_comic_info_xml(&meta);
    crate::atomic_write_file(&out_path, xml.as_bytes()).map_err(|e| e.to_string())?;
    Ok(out_path.to_string_lossy().to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_xml_entities_and_cdata_without_truncation() {
        let xml = r#"<ComicInfo><Title>Tom &amp; Jerry</Title><Summary><![CDATA[First & Second]]></Summary><Year>2026</Year></ComicInfo>"#;
        let meta = parse_comic_info_xml(xml).unwrap();
        assert_eq!(meta.title.as_deref(), Some("Tom & Jerry"));
        assert_eq!(meta.summary.as_deref(), Some("First & Second"));
        assert_eq!(meta.year, Some(2026));
    }
}
