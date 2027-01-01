use image::codecs::jpeg::JpegEncoder;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{io::Cursor, sync::OnceLock, time::Duration};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MetadataCandidate {
    pub source: &'static str,
    pub id: String,
    pub title: String,
    pub series: Option<String>,
    pub author: Option<String>,
    pub summary: Option<String>,
    pub tags: Vec<String>,
    pub year: Option<u32>,
    pub cover_url: Option<String>,
}

fn http_client() -> Result<&'static reqwest::Client, String> {
    static CLIENT: OnceLock<Result<reqwest::Client, String>> = OnceLock::new();
    CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .timeout(Duration::from_secs(15))
                .connect_timeout(Duration::from_secs(10))
                .user_agent("MangaReader/0.1 (https://github.com/bolinghh/manga-reader)")
                .build()
                .map_err(|_| "无法初始化元数据网络客户端。".to_string())
        })
        .as_ref()
        .map_err(Clone::clone)
}

fn strip_html(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut in_tag = false;
    for ch in raw.chars() {
        match ch {
            '<' => in_tag = true,
            '>' => in_tag = false,
            _ if !in_tag => out.push(ch),
            _ => {}
        }
    }
    out.replace("&nbsp;", " ")
        .replace("&amp;", "&")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .trim()
        .to_string()
}

fn percent_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(*byte as char);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

fn extract_bangumi_author(item: &Value) -> Option<String> {
    let infobox = item.get("infobox").and_then(Value::as_array)?;
    for key_pref in ["作者", "作画", "原作", "著者"] {
        for entry in infobox {
            let key = entry.get("key").and_then(Value::as_str).unwrap_or("");
            if key == key_pref {
                if let Some(s) = entry.get("value").and_then(Value::as_str) {
                    let trimmed = s.trim();
                    if !trimmed.is_empty() {
                        return Some(trimmed.to_string());
                    }
                } else if let Some(arr) = entry.get("value").and_then(Value::as_array) {
                    let joined: Vec<&str> = arr
                        .iter()
                        .filter_map(|v| v.get("v").and_then(Value::as_str).map(str::trim))
                        .filter(|s| !s.is_empty())
                        .collect();
                    if !joined.is_empty() {
                        return Some(joined.join(" / "));
                    }
                }
            }
        }
    }
    None
}

async fn search_bangumi_v0(client: &reqwest::Client, query: &str) -> Result<Vec<MetadataCandidate>, String> {
    let resp = client
        .post("https://api.bgm.tv/v0/search/subjects?limit=12")
        .header("Accept", "application/json")
        .json(&serde_json::json!({
            "keyword": query,
            "filter": { "type": [1] }
        }))
        .send()
        .await
        .map_err(|e| format!("无法连接 Bangumi API（{e}），请检查网络或代理设置。"))?;
    if !resp.status().is_success() {
        return Err(format!("Bangumi v0 搜索失败（HTTP {}）", resp.status().as_u16()));
    }
    let json: Value = resp
        .json()
        .await
        .map_err(|_| "Bangumi 返回数据格式无效。".to_string())?;
    let mut list = json
        .get("data")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();

    // Prioritize manga items over light novels when type=1 returns both
    list.sort_by_key(|item| {
        let plat = item.get("platform").and_then(Value::as_str).unwrap_or("");
        if plat.contains("漫画") { 0u8 } else { 1u8 }
    });

    let mut out = Vec::new();
    for item in list.into_iter().take(8) {
        let id = item.get("id").and_then(Value::as_u64).unwrap_or(0);
        let name_cn = item
            .get("name_cn")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let name = item
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let Some(title) = name_cn.or(name).map(str::to_string) else { continue };
        let summary = item
            .get("summary")
            .and_then(Value::as_str)
            .map(strip_html)
            .filter(|s| !s.is_empty());
        let year = item
            .get("date")
            .and_then(Value::as_str)
            .and_then(|d| d.get(0..4))
            .and_then(|y| y.parse::<u32>().ok());
        let author = extract_bangumi_author(&item);
        let mut tags: Vec<String> = item
            .get("tags")
            .and_then(Value::as_array)
            .map(|arr| {
                arr.iter()
                    .filter_map(|t| t.get("name").and_then(Value::as_str).map(str::trim))
                    .filter(|s| !s.is_empty())
                    .take(5)
                    .map(str::to_string)
                    .collect()
            })
            .unwrap_or_default();
        if tags.is_empty() {
            if let Some(meta_tags) = item.get("meta_tags").and_then(Value::as_array) {
                tags = meta_tags
                    .iter()
                    .filter_map(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .take(5)
                    .map(str::to_string)
                    .collect();
            }
        }
        let cover_url = item
            .get("images")
            .and_then(|imgs| {
                imgs.get("large")
                    .or_else(|| imgs.get("common"))
                    .or_else(|| imgs.get("medium"))
            })
            .and_then(Value::as_str)
            .or_else(|| item.get("image").and_then(Value::as_str))
            .map(|u| u.replace("http://", "https://"))
            .filter(|u| !u.is_empty());
        out.push(MetadataCandidate {
            source: "bangumi",
            id: id.to_string(),
            title: title.clone(),
            series: Some(title),
            author,
            summary,
            tags,
            year,
            cover_url,
        });
    }
    Ok(out)
}

async fn search_bangumi_legacy(client: &reqwest::Client, query: &str) -> Result<Vec<MetadataCandidate>, String> {
    let url = format!(
        "https://api.bgm.tv/search/subject/{}?type=1&responseGroup=medium&max_results=8",
        percent_encode(query)
    );
    let resp = client
        .get(url)
        .header("Accept", "application/json")
        .send()
        .await
        .map_err(|e| format!("无法连接 Bangumi API（{e}），请检查网络或代理设置。"))?;
    if !resp.status().is_success() {
        return Err(format!("Bangumi 搜索失败（HTTP {}）", resp.status().as_u16()));
    }
    let json: Value = resp
        .json()
        .await
        .map_err(|_| "Bangumi 返回数据格式无效。".to_string())?;
    let list = json
        .get("list")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut out = Vec::new();
    for item in list {
        let id = item.get("id").and_then(Value::as_u64).unwrap_or(0);
        let name_cn = item
            .get("name_cn")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let name = item
            .get("name")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty());
        let Some(title) = name_cn.or(name).map(str::to_string) else { continue };
        let summary = item
            .get("summary")
            .and_then(Value::as_str)
            .map(strip_html)
            .filter(|s| !s.is_empty());
        let year = item
            .get("air_date")
            .and_then(Value::as_str)
            .and_then(|d| d.get(0..4))
            .and_then(|y| y.parse::<u32>().ok());
        let cover_url = item
            .get("images")
            .and_then(|imgs| {
                imgs.get("large")
                    .or_else(|| imgs.get("common"))
                    .or_else(|| imgs.get("medium"))
            })
            .and_then(Value::as_str)
            .map(|u| u.replace("http://", "https://"))
            .filter(|u| !u.is_empty());
        out.push(MetadataCandidate {
            source: "bangumi",
            id: id.to_string(),
            title: title.clone(),
            series: Some(title),
            author: None,
            summary,
            tags: Vec::new(),
            year,
            cover_url,
        });
    }
    Ok(out)
}

async fn search_bangumi(query: &str) -> Result<Vec<MetadataCandidate>, String> {
    let client = http_client()?;
    match search_bangumi_v0(client, query).await {
        Ok(res) if !res.is_empty() => Ok(res),
        Ok(_) => search_bangumi_legacy(client, query).await,
        Err(v0_err) => search_bangumi_legacy(client, query).await.map_err(|_| v0_err),
    }
}

#[derive(Deserialize)]
struct AniListResp {
    data: Option<AniListData>,
}
#[derive(Deserialize)]
struct AniListData {
    #[serde(rename = "Page")]
    page: Option<AniListPage>,
}
#[derive(Deserialize)]
struct AniListPage {
    media: Vec<AniListMedia>,
}
#[derive(Deserialize)]
struct AniListMedia {
    id: u64,
    title: AniListTitle,
    description: Option<String>,
    genres: Option<Vec<String>>,
    #[serde(rename = "startDate")]
    start_date: Option<AniListDate>,
    #[serde(rename = "coverImage")]
    cover_image: Option<AniListCover>,
    staff: Option<AniListStaff>,
}
#[derive(Deserialize)]
struct AniListTitle {
    native: Option<String>,
    romaji: Option<String>,
    english: Option<String>,
}
#[derive(Deserialize)]
struct AniListDate {
    year: Option<u32>,
}
#[derive(Deserialize)]
struct AniListCover {
    #[serde(rename = "extraLarge")]
    extra_large: Option<String>,
    large: Option<String>,
}
#[derive(Deserialize)]
struct AniListStaff {
    nodes: Option<Vec<AniListPerson>>,
}
#[derive(Deserialize)]
struct AniListPerson {
    name: Option<AniListPersonName>,
}
#[derive(Deserialize)]
struct AniListPersonName {
    full: Option<String>,
}

async fn search_anilist(query: &str) -> Result<Vec<MetadataCandidate>, String> {
    let client = http_client()?;
    let gql = r#"query ($search: String) {
      Page(page: 1, perPage: 8) {
        media(search: $search, type: MANGA, sort: SEARCH_MATCH) {
          id
          title { native romaji english }
          description(asHtml: false)
          genres
          startDate { year }
          coverImage { extraLarge large }
          staff(perPage: 2) { nodes { name { full } } }
        }
      }
    }"#;
    let resp = client
        .post("https://graphql.anilist.co")
        .json(&serde_json::json!({ "query": gql, "variables": { "search": query } }))
        .send()
        .await
        .map_err(|e| format!("无法连接 AniList API（{e}），请检查网络或代理设置。"))?;
    if !resp.status().is_success() {
        return Err(format!("AniList 搜索失败（{}）", resp.status().as_u16()));
    }
    let parsed: AniListResp = resp
        .json()
        .await
        .map_err(|_| "AniList 返回数据格式无效。".to_string())?;
    let items = parsed
        .data
        .and_then(|d| d.page)
        .map(|p| p.media)
        .unwrap_or_default();
    let mut out = Vec::new();
    for item in items {
        let title = item
            .title
            .native
            .or(item.title.english)
            .or(item.title.romaji)
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        let Some(title) = title else { continue };
        let author = item
            .staff
            .and_then(|s| s.nodes)
            .and_then(|n| n.into_iter().filter_map(|p| p.name.and_then(|nm| nm.full)).next());
        let summary = item
            .description
            .map(|d| strip_html(&d))
            .filter(|s| !s.is_empty());
        let cover_url = item
            .cover_image
            .and_then(|c| c.extra_large.or(c.large));
        out.push(MetadataCandidate {
            source: "anilist",
            id: item.id.to_string(),
            title: title.clone(),
            series: Some(title),
            author,
            summary,
            tags: item.genres.unwrap_or_default(),
            year: item.start_date.and_then(|d| d.year),
            cover_url,
        });
    }
    Ok(out)
}

pub async fn search_manga_metadata(query: String, source: String) -> Result<Vec<MetadataCandidate>, String> {
    let q = query.trim();
    if q.is_empty() || q.len() > 200 {
        return Err("请输入有效的搜索书名。".into());
    }
    match source.as_str() {
        "bangumi" => search_bangumi(q).await,
        "anilist" => search_anilist(q).await,
        _ => Err("不支持的元数据源。".into()),
    }
}

fn is_allowed_cover_url(raw: &str) -> bool {
    let Ok(url) = reqwest::Url::parse(raw) else { return false };
    if url.scheme() != "https" {
        return false;
    }
    matches!(
        url.host_str(),
        Some("lain.bgm.tv" | "bgm.tv" | "api.bgm.tv" | "s4.anilist.co" | "anilist.co")
    )
}

pub async fn save_metadata_cover_for_comics(
    db: &crate::library::LibraryDb,
    url: String,
    cover_id: String,
    comic_ids: Vec<String>,
) -> Result<i64, String> {
    if !is_allowed_cover_url(&url) {
        return Err("封面地址不受支持。".into());
    }
    if comic_ids.is_empty() {
        return Err("没有需要更新封面的书目。".into());
    }
    let resp = http_client()?
        .get(&url)
        .send()
        .await
        .map_err(|_| "下载封面失败。".to_string())?;
    if !resp.status().is_success() {
        return Err("封面图片下载失败。".into());
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|_| "读取封面图片失败。".to_string())?;
    if bytes.is_empty() || bytes.len() > 8 * 1024 * 1024 {
        return Err("封面图片无效或过大。".into());
    }
    let raw_bytes = bytes.to_vec();
    let encoded = tokio::task::spawn_blocking(move || -> Result<Vec<u8>, String> {
        // Fast-path: if already compact JPEG/WebP under 180 KB, validate dimensions and write directly.
        let mime = crate::library::sniff_image_mime(&raw_bytes);
        if matches!(mime, "image/jpeg" | "image/webp") && raw_bytes.len() <= 180 * 1024 {
            if let Ok(reader) = image::ImageReader::new(Cursor::new(&raw_bytes)).with_guessed_format() {
                if let Ok((w, h)) = reader.into_dimensions() {
                    if w > 0 && h > 0 && w <= 900 && h <= 1400 {
                        return Ok(raw_bytes);
                    }
                }
            }
        }
        let img = image::load_from_memory(&raw_bytes).map_err(|_| "封面图片格式无效。".to_string())?;
        let thumb = img.thumbnail(360, 540).into_rgb8();
        let mut cursor = Cursor::new(Vec::with_capacity(28 * 1024));
        let mut encoder = JpegEncoder::new_with_quality(&mut cursor, 80);
        encoder
            .encode_image(&thumb)
            .map_err(|_| "封面编码失败。".to_string())?;
        Ok(cursor.into_inner())
    })
    .await
    .map_err(|_| "封面处理任务异常。".to_string())??;

    let rev = db.write_cover_bytes(&cover_id, &encoded)?;
    db.update_comics_cover_meta(&comic_ids, Some(&cover_id), rev)?;
    Ok(rev)
}

pub async fn fetch_metadata_cover(url: String) -> Result<String, String> {
    if !is_allowed_cover_url(&url) {
        return Err("封面地址不受支持。".into());
    }
    let resp = http_client()?
        .get(&url)
        .send()
        .await
        .map_err(|_| "下载封面失败。".to_string())?;
    if !resp.status().is_success() {
        return Err("封面图片下载失败。".into());
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|_| "读取封面图片失败。".to_string())?;
    if bytes.len() > 8 * 1024 * 1024 {
        return Err("封面图片过大。".into());
    }
    let img = image::load_from_memory(&bytes).map_err(|_| "封面图片格式无效。".to_string())?;
    let thumb = img.thumbnail(480, 720).into_rgb8();
    let mut cursor = Cursor::new(Vec::with_capacity(32 * 1024));
    let mut encoder = JpegEncoder::new_with_quality(&mut cursor, 85);
    encoder
        .encode_image(&thumb)
        .map_err(|_| "封面编码失败。".to_string())?;
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let raw = cursor.into_inner();
    let mut b64 = String::with_capacity((raw.len() + 2) / 3 * 4);
    for chunk in raw.chunks(3) {
        let b0 = chunk[0] as usize;
        let b1 = *chunk.get(1).unwrap_or(&0) as usize;
        let b2 = *chunk.get(2).unwrap_or(&0) as usize;
        let n = (b0 << 16) | (b1 << 8) | b2;
        b64.push(TABLE[(n >> 18) & 63] as char);
        b64.push(TABLE[(n >> 12) & 63] as char);
        b64.push(if chunk.len() > 1 { TABLE[(n >> 6) & 63] as char } else { '=' });
        b64.push(if chunk.len() > 2 { TABLE[n & 63] as char } else { '=' });
    }
    Ok(format!("data:image/jpeg;base64,{b64}"))
}
