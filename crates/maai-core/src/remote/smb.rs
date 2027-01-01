use std::{io, str::FromStr, sync::Arc};

use smb::{
    resource::GetLen, Client, ClientConfig, FileAccessMask, FileBothDirectoryInformation,
    FileCreateArgs, ReadAt, UncPath,
};
use tokio::sync::Mutex as AsyncMutex;

use crate::{
    error::{MaaiError, Result},
    remote::RemoteEntry,
    source::{BlockCachedSource, RandomAccessRead},
};

/// Pure-Rust SMB2/SMB3 client (zero C/Samba dependency — cross-compiles cleanly to Windows & Android).
#[derive(Clone)]
pub struct SmbClient {
    host: String,
    share: String,
    username: Option<String>,
    password: Option<String>,
}

impl SmbClient {
    pub fn new(
        host: impl Into<String>,
        share: impl Into<String>,
        username: Option<String>,
        password: Option<String>,
    ) -> Self {
        Self {
            host: host.into(),
            share: share.into(),
            username,
            password,
        }
    }

    fn share_unc(&self) -> Result<UncPath> {
        let raw = format!(
            "\\\\{}\\{}",
            self.host.trim_matches('\\'),
            self.share.trim_matches('\\')
        );
        UncPath::from_str(&raw).map_err(|e| MaaiError::Remote(format!("invalid SMB UNC {raw}: {e}")))
    }

    async fn connect(&self) -> Result<(Client, UncPath)> {
        let client = Client::new(ClientConfig::default());
        let unc = self.share_unc()?;
        let user = self.username.as_deref().unwrap_or("guest");
        let pass = self.password.clone().unwrap_or_default();
        client
            .share_connect(&unc, user, pass)
            .await
            .map_err(|e| MaaiError::Remote(format!("SMB share_connect failed: {e}")))?;
        Ok((client, unc))
    }

    /// List entries inside a directory on the SMB share.
    pub async fn list_dir(&self, rel_path: &str) -> Result<Vec<RemoteEntry>> {
        let (client, unc) = self.connect().await?;
        let norm_rel = rel_path.trim_matches(['/', '\\']).replace('/', "\\");
        let dir_unc = if norm_rel.is_empty() {
            unc.clone()
        } else {
            unc.clone().with_path(&norm_rel)
        };
        let args = FileCreateArgs::make_open_existing(
            smb::DirAccessMask::new()
                .with_list_directory(true)
                .with_read_attributes(true)
                .into(),
        );
        let res = client
            .create_file(&dir_unc, &args)
            .await
            .map_err(|e| MaaiError::Remote(format!("SMB open dir failed: {e}")))?;
        let dir = Arc::new(res.unwrap_dir());
        let mut entries = Vec::new();

        let stream = smb::Directory::query::<FileBothDirectoryInformation>(&dir, "*")
            .await
            .map_err(|e| MaaiError::Remote(format!("SMB query dir failed: {e}")))?;

        use futures_util::StreamExt;
        tokio::pin!(stream);
        while let Some(item) = stream.next().await {
            let info = item.map_err(|e| MaaiError::Remote(e.to_string()))?;
            let name = info.file_name.to_string();
            if name == "." || name == ".." {
                continue;
            }
            let is_dir = info.file_attributes.directory();
            let path = if norm_rel.is_empty() {
                name.clone()
            } else {
                format!("{}/{name}", norm_rel.replace('\\', "/"))
            };
            entries.push(RemoteEntry {
                name,
                path,
                is_dir,
                size: info.end_of_file,
            });
        }

        let _ = dir.close().await;
        entries.sort_by(|a, b| {
            b.is_dir
                .cmp(&a.is_dir)
                .then_with(|| natord::compare(&a.name, &b.name))
        });
        Ok(entries)
    }

    /// Open a remote SMB file as a block-cached `RandomAccessRead` using SMB2/3 `read_at`.
    pub async fn open_range_source(&self, rel_path: &str) -> Result<Arc<dyn RandomAccessRead>> {
        let (client, unc) = self.connect().await?;
        let norm_rel = rel_path.trim_matches(['/', '\\']).replace('/', "\\");
        let file_unc = unc.with_path(&norm_rel);
        let args =
            FileCreateArgs::make_open_existing(FileAccessMask::new().with_generic_read(true).into());
        let res = client
            .create_file(&file_unc, &args)
            .await
            .map_err(|e| MaaiError::Remote(format!("SMB open file failed: {e}")))?;
        let file = res.unwrap_file();
        let len = file
            .get_len()
            .await
            .map_err(|e| MaaiError::Remote(format!("SMB get_len failed: {e}")))?;

        let raw = SmbRangeSource {
            _client: client,
            file: AsyncMutex::new(file),
            len,
            rt: tokio::runtime::Handle::current(),
        };
        Ok(Arc::new(BlockCachedSource::new(
            raw,
            128 * 1024,
            16 * 1024 * 1024,
        )))
    }
}

struct SmbRangeSource {
    _client: Client,
    file: AsyncMutex<smb::File>,
    len: u64,
    rt: tokio::runtime::Handle,
}

impl RandomAccessRead for SmbRangeSource {
    fn len(&self) -> u64 {
        self.len
    }

    fn read_at(&self, offset: u64, buf: &mut [u8]) -> io::Result<usize> {
        if offset >= self.len || buf.is_empty() {
            return Ok(0);
        }
        let to_read = ((self.len - offset) as usize).min(buf.len());
        tokio::task::block_in_place(|| {
            self.rt.block_on(async {
                let file = self.file.lock().await;
                file.read_at(&mut buf[..to_read], offset)
                    .await
                    .map_err(|e| io::Error::new(io::ErrorKind::Other, e.to_string()))
            })
        })
    }
}
