//! Connector secrets: stored in the Windows Credential Manager (generic credentials named
//! `velox/connector/<id>/<key>`), referenced from `backends.json` as `${secret:<name>}` and
//! resolved only when the gateway starts the process. Values never go to disk, logs, errors or
//! the frontend.

use crate::domain::error::{VeloxError, VeloxResult};
use std::collections::HashMap;
use std::sync::Mutex;

const SECRET_PREFIX: &str = "${secret:";
const NAME_PREFIX: &str = "velox/connector/";

pub fn secret_name(connector_id: &str, key: &str) -> String {
    format!("{NAME_PREFIX}{connector_id}/{key}")
}

pub fn secret_ref(name: &str) -> String {
    format!("{SECRET_PREFIX}{name}}}")
}

/// Where secrets live. The real one is the Credential Manager; tests use `MemorySecretStore`.
pub trait SecretStore: Send + Sync {
    fn get(&self, name: &str) -> VeloxResult<Option<String>>;
    fn set(&self, name: &str, value: &str) -> VeloxResult<()>;
    /// Deleting a missing secret is not an error.
    fn delete(&self, name: &str) -> VeloxResult<()>;
}

/// Only Velox connector names may be read or written through Velox.
fn check_name(name: &str) -> VeloxResult<()> {
    let valid = name.starts_with(NAME_PREFIX)
        && name.len() < 200
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '/' | '-' | '_' | '.'));
    if valid {
        Ok(())
    } else {
        Err(VeloxError::InvalidInput(format!(
            "Invalid connector secret name: {name}"
        )))
    }
}

/// Replaces every `${secret:<name>}` in `input`. A missing secret is an error that names the
/// secret (never a value), so the gateway reports it instead of starting a broken server.
pub fn resolve_secret_refs(
    input: &str,
    lookup: &dyn Fn(&str) -> VeloxResult<Option<String>>,
) -> VeloxResult<String> {
    if !input.contains(SECRET_PREFIX) {
        return Ok(input.to_string());
    }
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find(SECRET_PREFIX) {
        out.push_str(&rest[..start]);
        let after = &rest[start + SECRET_PREFIX.len()..];
        let Some(end) = after.find('}') else {
            out.push_str(&rest[start..]);
            return Ok(out);
        };
        let name = &after[..end];
        check_name(name)?;
        match lookup(name)? {
            Some(value) => out.push_str(&value),
            None => {
                return Err(VeloxError::Mcp(format!(
                    "Connector secret '{name}' is missing from the Windows Credential Manager; open Connectors in Velox and connect it again"
                )))
            }
        }
        rest = &after[end + 1..];
    }
    out.push_str(rest);
    Ok(out)
}

/// Resolves references with the system store (what the gateway uses when spawning).
pub fn resolve_with_system_store(input: &str) -> VeloxResult<String> {
    if !input.contains(SECRET_PREFIX) {
        return Ok(input.to_string());
    }
    let store = system_store();
    resolve_secret_refs(input, &|name| store.get(name))
}

/// The platform store: Credential Manager on Windows, memory elsewhere (dev builds only).
pub fn system_store() -> &'static dyn SecretStore {
    #[cfg(windows)]
    {
        static STORE: WindowsCredentialStore = WindowsCredentialStore;
        &STORE
    }
    #[cfg(not(windows))]
    {
        static STORE: std::sync::OnceLock<MemorySecretStore> = std::sync::OnceLock::new();
        STORE.get_or_init(MemorySecretStore::default)
    }
}

#[derive(Default)]
pub struct MemorySecretStore {
    values: Mutex<HashMap<String, String>>,
}

impl SecretStore for MemorySecretStore {
    fn get(&self, name: &str) -> VeloxResult<Option<String>> {
        check_name(name)?;
        Ok(self
            .values
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(name)
            .cloned())
    }
    fn set(&self, name: &str, value: &str) -> VeloxResult<()> {
        check_name(name)?;
        self.values
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(name.to_string(), value.to_string());
        Ok(())
    }
    fn delete(&self, name: &str) -> VeloxResult<()> {
        check_name(name)?;
        self.values
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(name);
        Ok(())
    }
}

#[cfg(windows)]
pub struct WindowsCredentialStore;

#[cfg(windows)]
mod wincred {
    use super::*;
    use windows_sys::Win32::Foundation::{GetLastError, ERROR_NOT_FOUND, FILETIME};
    use windows_sys::Win32::Security::Credentials::{
        CredDeleteW, CredFree, CredReadW, CredWriteW, CREDENTIALW, CRED_PERSIST_LOCAL_MACHINE,
        CRED_TYPE_GENERIC,
    };

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn os_error(action: &str, name: &str, code: u32) -> VeloxError {
        VeloxError::Config(format!(
            "Windows Credential Manager could not {action} '{name}' (error {code})"
        ))
    }

    impl SecretStore for WindowsCredentialStore {
        fn get(&self, name: &str) -> VeloxResult<Option<String>> {
            check_name(name)?;
            let target = wide(name);
            let mut cred: *mut CREDENTIALW = std::ptr::null_mut();
            // SAFETY: `target` is NUL-terminated; on success `cred` is freed with CredFree.
            let ok = unsafe { CredReadW(target.as_ptr(), CRED_TYPE_GENERIC, 0, &mut cred) };
            if ok == 0 {
                let code = unsafe { GetLastError() };
                if code == ERROR_NOT_FOUND {
                    return Ok(None);
                }
                return Err(os_error("read", name, code));
            }
            // SAFETY: CredReadW succeeded, so `cred` points at a valid CREDENTIALW whose blob
            // holds `CredentialBlobSize` bytes.
            let value = unsafe {
                let c = &*cred;
                let bytes = if c.CredentialBlob.is_null() || c.CredentialBlobSize == 0 {
                    Vec::new()
                } else {
                    std::slice::from_raw_parts(c.CredentialBlob, c.CredentialBlobSize as usize)
                        .to_vec()
                };
                CredFree(cred as *const _);
                bytes
            };
            String::from_utf8(value)
                .map(Some)
                .map_err(|_| VeloxError::Config(format!("Secret '{name}' is not valid UTF-8")))
        }

        fn set(&self, name: &str, value: &str) -> VeloxResult<()> {
            check_name(name)?;
            let mut target = wide(name);
            let mut user = wide("velox");
            let mut blob = value.as_bytes().to_vec();
            let cred = CREDENTIALW {
                Flags: 0,
                Type: CRED_TYPE_GENERIC,
                TargetName: target.as_mut_ptr(),
                Comment: std::ptr::null_mut(),
                LastWritten: FILETIME {
                    dwLowDateTime: 0,
                    dwHighDateTime: 0,
                },
                CredentialBlobSize: blob.len() as u32,
                CredentialBlob: blob.as_mut_ptr(),
                Persist: CRED_PERSIST_LOCAL_MACHINE,
                AttributeCount: 0,
                Attributes: std::ptr::null_mut(),
                TargetAlias: std::ptr::null_mut(),
                UserName: user.as_mut_ptr(),
            };
            // SAFETY: every pointer in `cred` outlives the call.
            let ok = unsafe { CredWriteW(&cred, 0) };
            // Best effort: do not leave the plaintext copy lying in freed memory.
            blob.iter_mut().for_each(|b| *b = 0);
            if ok == 0 {
                return Err(os_error("save", name, unsafe { GetLastError() }));
            }
            Ok(())
        }

        fn delete(&self, name: &str) -> VeloxResult<()> {
            check_name(name)?;
            let target = wide(name);
            // SAFETY: `target` is NUL-terminated.
            let ok = unsafe { CredDeleteW(target.as_ptr(), CRED_TYPE_GENERIC, 0) };
            if ok == 0 {
                let code = unsafe { GetLastError() };
                if code != ERROR_NOT_FOUND {
                    return Err(os_error("delete", name, code));
                }
            }
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_references_and_reports_missing_ones_without_values() {
        let store = MemorySecretStore::default();
        store
            .set("velox/connector/github/token", "ghp_123")
            .unwrap();
        let lookup = |n: &str| store.get(n);
        assert_eq!(
            resolve_secret_refs("Bearer ${secret:velox/connector/github/token}", &lookup).unwrap(),
            "Bearer ghp_123"
        );
        assert_eq!(resolve_secret_refs("plain ${HOME}", &lookup).unwrap(), "plain ${HOME}");
        let err = resolve_secret_refs("${secret:velox/connector/linear/token}", &lookup)
            .unwrap_err()
            .to_string();
        assert!(err.contains("velox/connector/linear/token"), "{err}");
        assert!(err.contains("missing"), "{err}");
    }

    #[test]
    fn only_velox_connector_names_are_accepted() {
        let store = MemorySecretStore::default();
        assert!(store.set("other/app/password", "x").is_err());
        assert!(resolve_secret_refs("${secret:git:https://github.com}", &|n| store.get(n)).is_err());
        assert_eq!(secret_name("github", "token"), "velox/connector/github/token");
        assert_eq!(
            secret_ref("velox/connector/github/token"),
            "${secret:velox/connector/github/token}"
        );
    }

    /// Round trip through the real Credential Manager with a throwaway name, deleted after.
    #[cfg(windows)]
    #[test]
    fn windows_credential_manager_round_trip() {
        let store = WindowsCredentialStore;
        let name = format!("velox/connector/test-{}/token", uuid::Uuid::new_v4().simple());
        assert_eq!(store.get(&name).unwrap(), None);
        store.set(&name, "välue with spaces").unwrap();
        assert_eq!(store.get(&name).unwrap().as_deref(), Some("välue with spaces"));
        store.set(&name, "second").unwrap();
        assert_eq!(store.get(&name).unwrap().as_deref(), Some("second"));
        store.delete(&name).unwrap();
        assert_eq!(store.get(&name).unwrap(), None);
        store.delete(&name).unwrap();
    }
}
