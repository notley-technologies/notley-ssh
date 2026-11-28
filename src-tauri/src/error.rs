use serde::{Serialize, Serializer};

/// Errors returned to the frontend. They serialize as `{ code, message }` so the
/// UI can branch on `code` (e.g. ask for a passphrase) and show `message`.
#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("The vault is locked. Unlock it to continue.")]
    Locked,
    #[error("That master password is not correct.")]
    BadPassword,
    #[error("A vault already exists on this device.")]
    VaultExists,
    #[error("This key is protected by a passphrase.")]
    PassphraseRequired,
    #[error("{0} was not found.")]
    NotFound(&'static str),
    #[error("{0}")]
    Invalid(String),
    #[error("{0}")]
    Ssh(String),
    #[error("The vault file is damaged or was not written by Notley SSH.")]
    Corrupt,
    #[error(transparent)]
    Io(#[from] std::io::Error),
}

impl AppError {
    fn code(&self) -> &'static str {
        match self {
            AppError::Locked => "LOCKED",
            AppError::BadPassword => "BAD_PASSWORD",
            AppError::VaultExists => "VAULT_EXISTS",
            AppError::PassphraseRequired => "PASSPHRASE_REQUIRED",
            AppError::NotFound(_) => "NOT_FOUND",
            AppError::Invalid(_) => "INVALID",
            AppError::Ssh(_) => "SSH",
            AppError::Corrupt => "CORRUPT",
            AppError::Io(_) => "IO",
        }
    }
}

impl Serialize for AppError {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        use serde::ser::SerializeStruct;
        let mut st = s.serialize_struct("AppError", 2)?;
        st.serialize_field("code", self.code())?;
        st.serialize_field("message", &self.to_string())?;
        st.end()
    }
}

impl From<russh::Error> for AppError {
    fn from(e: russh::Error) -> Self {
        AppError::Ssh(e.to_string())
    }
}

impl From<russh::keys::Error> for AppError {
    fn from(e: russh::keys::Error) -> Self {
        AppError::Invalid(e.to_string())
    }
}

impl From<russh::keys::ssh_key::Error> for AppError {
    fn from(e: russh::keys::ssh_key::Error) -> Self {
        AppError::Invalid(e.to_string())
    }
}

impl From<serde_json::Error> for AppError {
    fn from(_: serde_json::Error) -> Self {
        AppError::Corrupt
    }
}

pub type AppResult<T> = Result<T, AppError>;
