use thiserror::Error;

#[derive(Debug, Error)]
pub enum MaaiError {
    #[error("I/O error: {0}")]
    Io(#[from] std::io::Error),

    #[error("archive error: {0}")]
    Archive(String),

    #[error("password required or invalid password")]
    PasswordRequired,

    #[error("page index {index} out of range (total {total})")]
    PageOutOfRange { index: usize, total: usize },

    #[error("image decode error: {0}")]
    Decode(String),

    #[error("database error: {0}")]
    Database(String),

    #[error("remote error: {0}")]
    Remote(String),

    #[error("unsupported format: {0}")]
    Unsupported(String),

    #[error("task cancelled")]
    Cancelled,

    #[error("{0}")]
    Other(String),
}

pub type Result<T> = std::result::Result<T, MaaiError>;

impl From<String> for MaaiError {
    fn from(value: String) -> Self {
        Self::Other(value)
    }
}

impl From<rusqlite::Error> for MaaiError {
    fn from(value: rusqlite::Error) -> Self {
        Self::Database(value.to_string())
    }
}
