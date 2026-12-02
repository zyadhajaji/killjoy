//! Encryption at rest for the user's trading data (RULEBOOK-SPEC 4e).
//! NOT COMPILED OR TESTED - the DPAPI FFI below in particular.
//!
//! What is encrypted: every line of trades.jsonl, violations.jsonl, journal.jsonl, events.jsonl
//! and honour.jsonl (AES-256-GCM, fresh random nonce per line, stored as "kj1:<hex>").
//! What is not: killjoy.toml, state.json, rulebook.json (settings and lock state, no history).
//!
//! The 32-byte data key lives in data.key, wrapped with Windows DPAPI under the account the
//! agent runs as (LocalSystem for the service). Copying the data folder to another machine or
//! reading the disk offline yields nothing. It does NOT protect against an administrator on
//! the same machine: they can run code as SYSTEM. That is stated in the privacy section.
//!
//! Lines without the "kj1:" prefix are read as plain text, so files written before encryption
//! was switched on keep working.

use aes_gcm::aead::{Aead, KeyInit};
use aes_gcm::{Aes256Gcm, Nonce};
use std::path::Path;
use std::sync::OnceLock;

const PREFIX: &str = "kj1:";
pub const DATA_KEY_FILE: &str = "data.key";

static KEY: OnceLock<Option<[u8; 32]>> = OnceLock::new();

/// Call once at start-up. On failure the agent keeps running and writes plain text, loudly:
/// losing the trader's history would be worse than storing it unencrypted.
pub fn init(data_dir: &Path) {
    let key = match load_or_create(data_dir) {
        Ok(k) => Some(k),
        Err(e) => {
            log::error!("DATA IS NOT ENCRYPTED AT REST: cannot load or create the data key: {e}");
            None
        }
    };
    let _ = KEY.set(key);
}

pub fn active() -> bool {
    key().is_some()
}

fn key() -> Option<&'static [u8; 32]> {
    KEY.get().and_then(|k| k.as_ref())
}

fn load_or_create(data_dir: &Path) -> Result<[u8; 32], String> {
    let path = data_dir.join(DATA_KEY_FILE);
    if let Ok(text) = std::fs::read_to_string(&path) {
        let wrapped = hex::decode(text.trim()).map_err(|e| format!("{} is not hex: {e}", path.display()))?;
        let raw = dpapi::unprotect(&wrapped)?;
        // An existing key that cannot be unwrapped is never replaced: that would orphan the data.
        return <[u8; 32]>::try_from(raw.as_slice()).map_err(|_| "data key has the wrong length".to_string());
    }
    let fresh: [u8; 32] = rand::random();
    let wrapped = dpapi::protect(&fresh)?;
    std::fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
    std::fs::write(&path, hex::encode(wrapped)).map_err(|e| format!("writing {}: {e}", path.display()))?;
    // No DPAPI outside Windows: the file is the key, so only the agent's account may read it.
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600));
    }
    Ok(fresh)
}

/// Encrypt one line for an append-only file. Falls back to the plain text if no key is loaded.
pub fn seal_line(plain: &str) -> String {
    let Some(key) = key() else { return plain.to_string() };
    let Ok(cipher) = Aes256Gcm::new_from_slice(key) else { return plain.to_string() };
    let nonce: [u8; 12] = rand::random();
    match cipher.encrypt(Nonce::from_slice(&nonce), plain.as_bytes()) {
        Ok(ct) => format!("{PREFIX}{}{}", hex::encode(nonce), hex::encode(ct)),
        Err(_) => plain.to_string(),
    }
}

/// Decrypt one line. Plain (legacy) lines pass through. None = cannot be read with this key.
pub fn open_line(line: &str) -> Option<String> {
    let Some(body) = line.strip_prefix(PREFIX) else { return Some(line.to_string()) };
    let raw = hex::decode(body).ok()?;
    if raw.len() < 12 {
        return None;
    }
    let (nonce, ct) = raw.split_at(12);
    let cipher = Aes256Gcm::new_from_slice(key()?).ok()?;
    let plain = cipher.decrypt(Nonce::from_slice(nonce), ct).ok()?;
    String::from_utf8(plain).ok()
}

/// All readable lines of an encrypted (or legacy plain) jsonl file.
pub fn read_lines(path: &Path) -> Vec<String> {
    let text = std::fs::read_to_string(path).unwrap_or_default();
    let mut unreadable = 0usize;
    let lines: Vec<String> = text
        .lines()
        .filter(|l| !l.trim().is_empty())
        .filter_map(|l| {
            let opened = open_line(l);
            if opened.is_none() {
                unreadable += 1;
            }
            opened
        })
        .collect();
    if unreadable > 0 {
        log::error!("{}: {unreadable} lines could not be decrypted (wrong machine or key lost)", path.display());
    }
    lines
}

#[cfg(windows)]
mod dpapi {
    //! CryptProtectData / CryptUnprotectData, declared by hand to avoid a bindings crate.
    use std::ffi::c_void;
    use std::ptr::{null, null_mut};

    #[repr(C)]
    struct Blob {
        len: u32,
        data: *mut u8,
    }

    const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x1;

    #[link(name = "crypt32")]
    extern "system" {
        fn CryptProtectData(
            data_in: *const Blob,
            description: *const u16,
            entropy: *const Blob,
            reserved: *mut c_void,
            prompt: *mut c_void,
            flags: u32,
            data_out: *mut Blob,
        ) -> i32;
        fn CryptUnprotectData(
            data_in: *const Blob,
            description: *mut *mut u16,
            entropy: *const Blob,
            reserved: *mut c_void,
            prompt: *mut c_void,
            flags: u32,
            data_out: *mut Blob,
        ) -> i32;
    }

    #[link(name = "kernel32")]
    extern "system" {
        fn LocalFree(mem: *mut c_void) -> *mut c_void;
    }

    fn take(out: Blob) -> Vec<u8> {
        // SAFETY: on success the API returns `len` bytes at `data`, allocated with LocalAlloc.
        unsafe {
            let bytes = std::slice::from_raw_parts(out.data, out.len as usize).to_vec();
            LocalFree(out.data as *mut c_void);
            bytes
        }
    }

    pub fn protect(plain: &[u8]) -> Result<Vec<u8>, String> {
        let input = Blob { len: plain.len() as u32, data: plain.as_ptr() as *mut u8 };
        let mut out = Blob { len: 0, data: null_mut() };
        // SAFETY: valid pointers for the duration of the call; no prompt, no entropy.
        let ok = unsafe { CryptProtectData(&input, null(), null(), null_mut(), null_mut(), CRYPTPROTECT_UI_FORBIDDEN, &mut out) };
        if ok == 0 {
            return Err(format!("CryptProtectData failed: {}", std::io::Error::last_os_error()));
        }
        Ok(take(out))
    }

    pub fn unprotect(wrapped: &[u8]) -> Result<Vec<u8>, String> {
        let input = Blob { len: wrapped.len() as u32, data: wrapped.as_ptr() as *mut u8 };
        let mut out = Blob { len: 0, data: null_mut() };
        // SAFETY: as above.
        let ok = unsafe {
            CryptUnprotectData(&input, null_mut(), null(), null_mut(), null_mut(), CRYPTPROTECT_UI_FORBIDDEN, &mut out)
        };
        if ok == 0 {
            return Err(format!("CryptUnprotectData failed: {}", std::io::Error::last_os_error()));
        }
        Ok(take(out))
    }
}

#[cfg(not(windows))]
mod dpapi {
    //! macOS: TODO wrap with the Keychain. Until then the key file is the key (root-only folder).
    pub fn protect(plain: &[u8]) -> Result<Vec<u8>, String> {
        Ok(plain.to_vec())
    }
    pub fn unprotect(wrapped: &[u8]) -> Result<Vec<u8>, String> {
        Ok(wrapped.to_vec())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_lines_pass_through_and_garbage_is_rejected() {
        assert_eq!(open_line(r#"{"a":1}"#).as_deref(), Some(r#"{"a":1}"#));
        assert_eq!(open_line("kj1:zz"), None);
        assert_eq!(open_line("kj1:00"), None);
    }

    #[test]
    fn aes_gcm_roundtrip_with_a_given_key() {
        // The global key needs DPAPI; test the cipher path directly.
        let key = [7u8; 32];
        let cipher = Aes256Gcm::new_from_slice(&key).unwrap();
        let nonce = [1u8; 12];
        let ct = cipher.encrypt(Nonce::from_slice(&nonce), b"trade".as_ref()).unwrap();
        assert_ne!(ct, b"trade");
        assert_eq!(cipher.decrypt(Nonce::from_slice(&nonce), ct.as_ref()).unwrap(), b"trade");
    }
}
