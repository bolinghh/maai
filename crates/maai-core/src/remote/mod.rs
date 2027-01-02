#[cfg(feature = "remote-lan")]
pub mod lan;
#[cfg(feature = "remote-smb")]
pub mod smb;
#[cfg(feature = "remote-webdav")]
pub mod webdav;

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum RemoteSourceConfig {
    /// Connects to a Maai Windows Desktop (one-click LAN share) or NAS Docker `maai-server`.
    MaaiServer {
        id: String,
        name: String,
        #[serde(alias = "base_url")]
        base_url: String,
        #[serde(default)]
        token: String,
    },
    /// Zero-setup WebDAV (Synology / fnOS / Nextcloud / Alist / OpenList).
    WebDav {
        id: String,
        name: String,
        #[serde(alias = "base_url")]
        base_url: String,
        username: Option<String>,
        password: Option<String>,
    },
    /// Zero-setup SMB2/SMB3 share (Windows Shared Folder / NAS Samba).
    Smb {
        id: String,
        name: String,
        host: String,
        share: String,
        username: Option<String>,
        password: Option<String>,
        #[serde(alias = "base_path", default)]
        base_path: String,
    },
}

impl RemoteSourceConfig {
    pub fn id(&self) -> &str {
        match self {
            Self::MaaiServer { id, .. } | Self::WebDav { id, .. } | Self::Smb { id, .. } => id,
        }
    }

    pub fn name(&self) -> &str {
        match self {
            Self::MaaiServer { name, .. }
            | Self::WebDav { name, .. }
            | Self::Smb { name, .. } => name,
        }
    }

    pub fn kind_str(&self) -> &'static str {
        match self {
            Self::MaaiServer { .. } => "maai-server",
            Self::WebDav { .. } => "webdav",
            Self::Smb { .. } => "smb",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size: u64,
}
