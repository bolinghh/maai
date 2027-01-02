use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::{
    archive::PageMeta,
    error::{MaaiError, Result},
    library::{BookRecord, ProgressSyncItem},
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LanServerInfo {
    pub server_id: String,
    pub name: String,
    pub version: String,
    pub book_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LanPagesResponse {
    pub book_id: String,
    pub title: String,
    pub pages: Vec<PageMeta>,
}

/// Client for connecting to a Maai Windows Desktop LAN share or NAS Docker `maai-server`.
#[derive(Clone)]
pub struct LanClient {
    http: reqwest::Client,
    base_url: String,
    token: String,
}

impl LanClient {
    pub fn new(base_url: impl Into<String>, token: impl Into<String>) -> Result<Self> {
        let base = base_url.into().trim_end_matches('/').to_string();
        let http = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(30))
            .user_agent("MaaiReader/0.2")
            .build()
            .map_err(|e| MaaiError::Remote(e.to_string()))?;
        Ok(Self {
            http,
            base_url: base,
            token: token.into(),
        })
    }

    pub fn base_url(&self) -> &str {
        &self.base_url
    }

    fn auth(&self, req: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
        if self.token.is_empty() {
            req
        } else {
            req.bearer_auth(&self.token)
        }
    }

    pub async fn info(&self) -> Result<LanServerInfo> {
        let resp = self
            .auth(self.http.get(format!("{}/api/v1/info", self.base_url)))
            .send()
            .await
            .map_err(|e| MaaiError::Remote(e.to_string()))?;
        if !resp.status().is_success() {
            return Err(MaaiError::Remote(format!("server returned {}", resp.status())));
        }
        resp.json().await.map_err(|e| MaaiError::Remote(e.to_string()))
    }

    pub async fn list_books(&self, query: Option<&str>) -> Result<Vec<BookRecord>> {
        let mut req = self.http.get(format!("{}/api/v1/library", self.base_url));
        if let Some(q) = query.filter(|s| !s.trim().is_empty()) {
            req = req.query(&[("q", q)]);
        }
        let resp = self
            .auth(req)
            .send()
            .await
            .map_err(|e| MaaiError::Remote(e.to_string()))?;
        if !resp.status().is_success() {
            return Err(MaaiError::Remote(format!("library HTTP {}", resp.status())));
        }
        resp.json().await.map_err(|e| MaaiError::Remote(e.to_string()))
    }

    pub async fn get_book_pages(&self, book_id: &str) -> Result<LanPagesResponse> {
        let resp = self
            .auth(
                self.http
                    .get(format!("{}/api/v1/books/{book_id}/pages", self.base_url)),
            )
            .send()
            .await
            .map_err(|e| MaaiError::Remote(e.to_string()))?;
        if !resp.status().is_success() {
            return Err(MaaiError::Remote(format!("pages HTTP {}", resp.status())));
        }
        resp.json().await.map_err(|e| MaaiError::Remote(e.to_string()))
    }

    pub async fn fetch_page(
        &self,
        book_id: &str,
        index: usize,
        max_width: Option<u32>,
        format: Option<&str>,
    ) -> Result<Vec<u8>> {
        let mut url = format!("{}/api/v1/books/{book_id}/page/{index}", self.base_url);
        let mut params = Vec::new();
        if let Some(w) = max_width.filter(|&w| w > 0) {
            params.push(format!("w={w}"));
        }
        if let Some(fmt) = format {
            params.push(format!("fmt={fmt}"));
        }
        if !params.is_empty() {
            url.push('?');
            url.push_str(&params.join("&"));
        }
        let mut resp = self
            .auth(self.http.get(url))
            .send()
            .await
            .map_err(|e| MaaiError::Remote(e.to_string()))?;
        if !resp.status().is_success() {
            return Err(MaaiError::Remote(format!("page HTTP {}", resp.status())));
        }
        let limit = crate::archive::MAX_PAGE_BYTES as usize;
        if resp.content_length().is_some_and(|len| len > limit as u64) {
            return Err(MaaiError::Remote("LAN page exceeds 128 MB limit".into()));
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = resp
            .chunk()
            .await
            .map_err(|e| MaaiError::Remote(e.to_string()))?
        {
            if chunk.len() > limit - bytes.len() {
                return Err(MaaiError::Remote("LAN page exceeds 128 MB limit".into()));
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
    }

    pub fn fetch_page_blocking(
        &self,
        book_id: &str,
        index: usize,
        max_width: Option<u32>,
        format: Option<&str>,
    ) -> Result<Vec<u8>> {
        let client = self.clone();
        let book_id = book_id.to_string();
        let fmt = format.map(str::to_string);
        if let Ok(handle) = tokio::runtime::Handle::try_current() {
            tokio::task::block_in_place(|| {
                handle.block_on(client.fetch_page(&book_id, index, max_width, fmt.as_deref()))
            })
        } else {
            let rt = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .map_err(|e| MaaiError::Remote(e.to_string()))?;
            rt.block_on(client.fetch_page(&book_id, index, max_width, fmt.as_deref()))
        }
    }

    pub async fn sync_progress(&self, items: &[ProgressSyncItem]) -> Result<Vec<ProgressSyncItem>> {
        let resp = self
            .auth(
                self.http
                    .post(format!("{}/api/v1/sync/progress", self.base_url))
                    .json(items),
            )
            .send()
            .await
            .map_err(|e| MaaiError::Remote(e.to_string()))?;
        if !resp.status().is_success() {
            return Err(MaaiError::Remote(format!("sync HTTP {}", resp.status())));
        }
        resp.json().await.map_err(|e| MaaiError::Remote(e.to_string()))
    }
}
