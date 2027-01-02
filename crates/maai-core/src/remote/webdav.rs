use std::{
    io,
    sync::Arc,
    time::Duration,
};

use quick_xml::{events::Event, Reader};
use reqwest::{
    header::{CONTENT_LENGTH, CONTENT_RANGE, RANGE},
    Method,
};
use url::Url;

use crate::{
    error::{MaaiError, Result},
    remote::RemoteEntry,
    source::{BlockCachedSource, RandomAccessRead},
};

/// WebDAV client supporting PROPFIND directory listing and HTTP Range random-access reads.
#[derive(Clone)]
pub struct WebDavClient {
    http: reqwest::Client,
    base_url: Url,
    username: Option<String>,
    password: Option<String>,
}

impl WebDavClient {
    pub fn new(base_url: &str, username: Option<String>, password: Option<String>) -> Result<Self> {
        let normalized = if base_url.ends_with('/') {
            base_url.to_string()
        } else {
            format!("{base_url}/")
        };
        let url = Url::parse(&normalized)
            .map_err(|e| MaaiError::Remote(format!("invalid WebDAV URL: {e}")))?;
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(10))
            .timeout(Duration::from_secs(30))
            .user_agent("MaaiReader/0.2")
            .build()
            .map_err(|e| MaaiError::Remote(e.to_string()))?;
        Ok(Self {
            http,
            base_url: url,
            username,
            password,
        })
    }

    fn resolve_url(&self, rel_path: &str) -> Result<Url> {
        let trimmed = rel_path.trim_start_matches('/');
        if trimmed.is_empty() {
            return Ok(self.base_url.clone());
        }
        self.base_url
            .join(trimmed)
            .map_err(|e| MaaiError::Remote(format!("invalid WebDAV path: {e}")))
    }

    fn auth(&self, req: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        match (&self.username, &self.password) {
            (Some(u), p) if !u.is_empty() => req.basic_auth(u, p.as_deref()),
            _ => req,
        }
    }

    /// List files and folders under `rel_path` via WebDAV `PROPFIND (Depth: 1)`.
    pub async fn list_dir(&self, rel_path: &str) -> Result<Vec<RemoteEntry>> {
        let url = self.resolve_url(rel_path)?;
        let method = Method::from_bytes(b"PROPFIND")
            .map_err(|e| MaaiError::Remote(e.to_string()))?;
        let body = r#"<?xml version="1.0" encoding="utf-8"?>
<d:propfind xmlns:d="DAV:">
  <d:prop>
    <d:resourcetype/>
    <d:getcontentlength/>
  </d:prop>
</d:propfind>"#;
        let resp = self
            .auth(
                self.http
                    .request(method, url.clone())
                    .header("Depth", "1")
                    .header("Content-Type", "application/xml; charset=utf-8")
                    .body(body),
            )
            .send()
            .await
            .map_err(|e| MaaiError::Remote(format!("WebDAV PROPFIND failed: {e}")))?;

        if !resp.status().is_success() {
            return Err(MaaiError::Remote(format!(
                "WebDAV PROPFIND returned HTTP {}",
                resp.status()
            )));
        }

        let xml = resp
            .text()
            .await
            .map_err(|e| MaaiError::Remote(e.to_string()))?;
        Ok(parse_propfind_xml(&xml, url.path()))
    }

    /// Open a remote file as a block-cached `RandomAccessRead` using HTTP `Range` requests.
    /// Opening a 200 MB remote CBZ only transfers ~64 KB to parse its Central Directory!
    pub async fn open_range_source(&self, rel_path: &str) -> Result<Arc<dyn RandomAccessRead>> {
        let url = self.resolve_url(rel_path)?;
        let resp = self
            .auth(self.http.head(url.clone()))
            .send()
            .await
            .map_err(|e| MaaiError::Remote(format!("WebDAV HEAD failed: {e}")))?;
        if !resp.status().is_success() {
            return Err(MaaiError::Remote(format!(
                "WebDAV HEAD returned HTTP {}",
                resp.status()
            )));
        }
        let len = resp
            .headers()
            .get(CONTENT_LENGTH)
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.parse::<u64>().ok())
            .ok_or_else(|| MaaiError::Remote("WebDAV server did not return Content-Length".into()))?;

        let raw = WebDavRangeSource {
            http: self.http.clone(),
            url,
            username: self.username.clone(),
            password: self.password.clone(),
            len,
            rt: tokio::runtime::Handle::current(),
        };
        // 128 KB blocks, 16 MB block cache per open remote file
        Ok(Arc::new(BlockCachedSource::new(
            raw,
            128 * 1024,
            16 * 1024 * 1024,
        )))
    }

    /// Test connectivity & auth against the WebDAV endpoint (`PROPFIND Depth: 0`, fallback `OPTIONS`/`HEAD`).
    pub async fn test_connection(&self) -> Result<()> {
        let method = Method::from_bytes(b"PROPFIND")
            .map_err(|e| MaaiError::Remote(e.to_string()))?;
        let resp = self
            .auth(
                self.http
                    .request(method, self.base_url.clone())
                    .header("Depth", "0"),
            )
            .send()
            .await
            .map_err(|e| MaaiError::Remote(format!("WebDAV connection failed: {e}")))?;
        let code = resp.status();
        if code.is_success() || code.as_u16() == 207 {
            return Ok(());
        }
        Err(MaaiError::Remote(format!(
            "WebDAV returned HTTP {}",
            code
        )))
    }

    /// Download a small remote file (e.g. lightweight sync snapshot JSON). Returns `Ok(None)` on 404.
    pub async fn get_bytes(&self, rel_path: &str) -> Result<Option<Vec<u8>>> {
        let url = self.resolve_url(rel_path)?;
        let resp = self
            .auth(self.http.get(url))
            .send()
            .await
            .map_err(|e| MaaiError::Remote(format!("WebDAV GET failed: {e}")))?;
        if resp.status() == reqwest::StatusCode::NOT_FOUND {
            return Ok(None);
        }
        if !resp.status().is_success() {
            return Err(MaaiError::Remote(format!(
                "WebDAV GET returned HTTP {}",
                resp.status()
            )));
        }
        let bytes = resp
            .bytes()
            .await
            .map_err(|e| MaaiError::Remote(e.to_string()))?;
        Ok(Some(bytes.to_vec()))
    }

    /// Ensure parent collections exist for a nested relative path via `MKCOL`.
    pub async fn ensure_parent_dirs(&self, rel_path: &str) -> Result<()> {
        let trimmed = rel_path.trim_start_matches('/');
        let parts: Vec<&str> = trimmed.split('/').filter(|s| !s.is_empty()).collect();
        if parts.len() <= 1 {
            return Ok(());
        }
        let mkcol = Method::from_bytes(b"MKCOL")
            .map_err(|e| MaaiError::Remote(e.to_string()))?;
        let mut cur = String::new();
        for dir in &parts[..parts.len() - 1] {
            if !cur.is_empty() {
                cur.push('/');
            }
            cur.push_str(dir);
            let url = self.resolve_url(&format!("{cur}/"))?;
            let resp = self
                .auth(self.http.request(mkcol.clone(), url))
                .send()
                .await
                .map_err(|e| MaaiError::Remote(format!("WebDAV MKCOL failed: {e}")))?;
            let code = resp.status().as_u16();
            // 201 Created, 200/204 OK, 405 Method Not Allowed / 301 / 409 already exists
            if !(resp.status().is_success() || code == 405 || code == 301 || code == 409) {
                return Err(MaaiError::Remote(format!(
                    "WebDAV MKCOL returned HTTP {code}"
                )));
            }
        }
        Ok(())
    }

    /// Upload bytes to a remote path via HTTP `PUT` (creating parent directories if needed).
    pub async fn put_bytes(&self, rel_path: &str, data: Vec<u8>, content_type: &str) -> Result<()> {
        let _ = self.ensure_parent_dirs(rel_path).await;
        let url = self.resolve_url(rel_path)?;
        let resp = self
            .auth(
                self.http
                    .put(url)
                    .header("Content-Type", content_type)
                    .body(data),
            )
            .send()
            .await
            .map_err(|e| MaaiError::Remote(format!("WebDAV PUT failed: {e}")))?;
        if !resp.status().is_success() {
            return Err(MaaiError::Remote(format!(
                "WebDAV PUT returned HTTP {}",
                resp.status()
            )));
        }
        Ok(())
    }
}

struct WebDavRangeSource {
    http: reqwest::Client,
    url: Url,
    username: Option<String>,
    password: Option<String>,
    len: u64,
    rt: tokio::runtime::Handle,
}

impl RandomAccessRead for WebDavRangeSource {
    fn len(&self) -> u64 {
        self.len
    }

    fn read_at(&self, offset: u64, buf: &mut [u8]) -> io::Result<usize> {
        if offset >= self.len || buf.is_empty() {
            return Ok(0);
        }
        let len = (self.len - offset).min(buf.len() as u64);
        let end = offset + len - 1;
        let mut req = self
            .http
            .get(self.url.clone())
            .header(RANGE, format!("bytes={offset}-{end}"));
        if let Some(user) = self.username.as_deref().filter(|s| !s.is_empty()) {
            req = req.basic_auth(user, self.password.as_deref());
        }

        tokio::task::block_in_place(|| {
            self.rt.block_on(async {
                let mut resp = req.send().await.map_err(io::Error::other)?;
                // A server ignoring Range may send the entire book starting at byte zero.
                // Do not buffer that response or put those bytes in a nonzero cache block.
                match resp.status() {
                    reqwest::StatusCode::PARTIAL_CONTENT => {
                        let range = resp
                            .headers()
                            .get(CONTENT_RANGE)
                            .and_then(|v| v.to_str().ok());
                        let expected = format!("bytes {offset}-{end}/");
                        let total = range.and_then(|r| r.strip_prefix(&expected));
                        if total != Some("*")
                            && total.and_then(|n| n.parse().ok()) != Some(self.len)
                        {
                            return Err(io::Error::new(
                                io::ErrorKind::InvalidData,
                                "incorrect WebDAV Content-Range",
                            ));
                        }
                    }
                    reqwest::StatusCode::OK if len == self.len => {}
                    status => {
                        return Err(io::Error::other(format!(
                            "WebDAV range request failed (HTTP {status})"
                        )))
                    }
                }

                let mut written = 0;
                while let Some(chunk) = resp.chunk().await.map_err(io::Error::other)? {
                    if chunk.len() > len as usize - written {
                        return Err(io::Error::new(
                            io::ErrorKind::InvalidData,
                            "oversized WebDAV range",
                        ));
                    }
                    buf[written..written + chunk.len()].copy_from_slice(&chunk);
                    written += chunk.len();
                }
                if written != len as usize {
                    return Err(io::Error::new(
                        io::ErrorKind::UnexpectedEof,
                        "incomplete WebDAV range",
                    ));
                }
                Ok(written)
            })
        })
    }
}

fn parse_propfind_xml(xml: &str, request_path: &str) -> Vec<RemoteEntry> {
    let mut reader = Reader::from_str(xml);
    reader.config_mut().trim_text(true);
    let mut buf = Vec::new();
    let mut entries = Vec::new();

    let mut in_response = false;
    let mut current_tag = String::new();
    let mut href = String::new();
    let mut is_dir = false;
    let mut size = 0u64;

    let req_norm = request_path.trim_end_matches('/');

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => {
                let local = String::from_utf8_lossy(e.local_name().as_ref()).to_ascii_lowercase();
                if local == "response" {
                    in_response = true;
                    href.clear();
                    is_dir = false;
                    size = 0;
                } else if in_response {
                    if local == "collection" {
                        is_dir = true;
                    }
                    current_tag = local;
                }
            }
            Ok(Event::Empty(e)) => {
                let local = String::from_utf8_lossy(e.local_name().as_ref()).to_ascii_lowercase();
                if in_response && local == "collection" {
                    is_dir = true;
                }
            }
            Ok(Event::Text(t)) if in_response => {
                if let Ok(text) = t.unescape() {
                    match current_tag.as_str() {
                        "href" => href.push_str(text.trim()),
                        "getcontentlength" => {
                            if let Ok(v) = text.trim().parse::<u64>() {
                                size = v;
                            }
                        }
                        _ => {}
                    }
                }
            }
            Ok(Event::End(e)) => {
                let local = String::from_utf8_lossy(e.local_name().as_ref()).to_ascii_lowercase();
                if local == "response" && in_response {
                    in_response = false;
                    let path_only = Url::parse(&href)
                        .map(|u| u.path().to_string())
                        .unwrap_or_else(|_| href.clone());
                    let norm = path_only.trim_end_matches('/');
                    if !norm.is_empty() && norm != req_norm {
                        let name = norm
                            .rsplit('/')
                            .next()
                            .unwrap_or(norm)
                            .to_string();
                        let decoded_name = percent_decode_utf8(&name);
                        entries.push(RemoteEntry {
                            name: decoded_name,
                            path: path_only,
                            is_dir,
                            size,
                        });
                    }
                } else {
                    current_tag.clear();
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
        buf.clear();
    }

    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| natord::compare(&a.name, &b.name))
    });
    entries
}

fn percent_decode_utf8(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex(bytes[i + 1]), hex(bytes[i + 2])) {
                out.push((h << 4) | l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).to_string()
}

fn hex(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}
