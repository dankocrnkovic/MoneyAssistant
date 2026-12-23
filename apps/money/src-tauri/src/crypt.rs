//! Encryption of the database, the sync folder and the bill files (docs/09-zastita-lozinkom.md).
//! Only keys and the sealed file format are here; the algorithms come from the RustCrypto crates.
//!
//! - The database: SQLCipher's own way from a password to its key (PBKDF2-HMAC-SHA512, 256,000
//!   rounds, salt = the file's first 16 bytes), done here once instead of on every connection. Any
//!   SQLCipher 4 program opens such a file with the password alone.
//! - Sync files: Argon2id from the same password with another salt (kept in the folder's
//!   group.json), so neither key gives away the other.
//! - Bill files: a random key kept in the (encrypted) database.

use argon2::{Algorithm, Argon2, Params, Version};
use chacha20poly1305::aead::{Aead, KeyInit, Payload};
use chacha20poly1305::{XChaCha20Poly1305, XNonce};
use hmac::{Hmac, Mac};
use sha2::{Digest, Sha256, Sha512};
use unicode_normalization::UnicodeNormalization;
use zeroize::Zeroizing;

pub type Key = Zeroizing<[u8; 32]>;
pub type Salt = [u8; 16];

/// SQLCipher 4's default number of rounds.
const DB_ROUNDS: u32 = 256_000;

/// The start of a sealed file: a name and the version of the format.
const MAGIC: &[u8; 8] = b"MONEYSF1";
const ID_LEN: usize = 16;
const NONCE_LEN: usize = 24;
const HEADER_LEN: usize = MAGIC.len() + ID_LEN + NONCE_LEN;

pub fn random<const N: usize>() -> Result<[u8; N], String> {
    let mut out = [0u8; N];
    getrandom::fill(&mut out).map_err(|e| e.to_string())?;
    Ok(out)
}

pub fn random_key() -> Result<Key, String> {
    Ok(Zeroizing::new(random::<32>()?))
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn unhex<const N: usize>(s: &str) -> Option<[u8; N]> {
    if s.len() != N * 2 || !s.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let mut out = [0u8; N];
    for (i, b) in out.iter_mut().enumerate() {
        *b = u8::from_str_radix(&s[2 * i..2 * i + 2], 16).ok()?;
    }
    Some(out)
}

pub fn key_from_hex(s: &str) -> Option<Key> {
    unhex::<32>(s.trim()).map(Zeroizing::new)
}

/// The same password in one form of Unicode: "č" can be written in two ways, by keyboard and system.
fn normalized(password: &str) -> Zeroizing<String> {
    Zeroizing::new(password.nfc().collect())
}

pub fn db_key(password: &str, salt: &Salt) -> Key {
    let mut key = Zeroizing::new([0u8; 32]);
    pbkdf2::pbkdf2_hmac::<Sha512>(normalized(password).as_bytes(), salt, DB_ROUNDS, key.as_mut_slice());
    key
}

pub fn sync_key(password: &str, salt: &Salt) -> Result<Key, String> {
    // 64 MiB, 3 passes: above OWASP's minimum, and still under a second on a phone.
    let params = Params::new(64 * 1024, 3, 1, Some(32)).map_err(|e| e.to_string())?;
    let mut key = Zeroizing::new([0u8; 32]);
    Argon2::new(Algorithm::Argon2id, Version::V0x13, params)
        .hash_password_into(normalized(password).as_bytes(), salt, key.as_mut_slice())
        .map_err(|e| e.to_string())?;
    Ok(key)
}

/// HMAC-SHA256 of `data`, as hex.
pub fn mac(key: &Key, data: &[u8]) -> String {
    let mut mac = <Hmac<Sha256> as hmac::KeyInit>::new_from_slice(key.as_slice()).expect("any key length");
    mac.update(data);
    hex(&mac.finalize().into_bytes())
}

/// A name for a key that says nothing about it: in file headers and in group.json.
pub fn key_id(key: &Key) -> String {
    mac(key, b"money-assistant key id")[..ID_LEN * 2].to_string()
}

pub fn sha256_hex(bytes: &[u8]) -> String {
    hex(&Sha256::digest(bytes))
}

/// Encrypts a whole file (XChaCha20-Poly1305, a new random nonce each time). `context` (the
/// file's place) is checked on opening, so one sealed file cannot stand in for another.
pub fn seal(key: &Key, context: &str, plain: &[u8]) -> Result<Vec<u8>, String> {
    let nonce = random::<NONCE_LEN>()?;
    let mut out = Vec::with_capacity(HEADER_LEN + plain.len() + 16);
    out.extend_from_slice(MAGIC);
    out.extend_from_slice(&unhex::<ID_LEN>(&key_id(key)).expect("hex id"));
    out.extend_from_slice(&nonce);
    let sealed = cipher(key)
        .encrypt(&XNonce::from(nonce), Payload { msg: plain, aad: context.as_bytes() })
        .map_err(|_| "Šifriranje datoteke nije uspjelo.".to_string())?;
    out.extend_from_slice(&sealed);
    Ok(out)
}

/// The id of the key a file was sealed with; None for any other file.
pub fn sealed_with(bytes: &[u8]) -> Option<String> {
    (bytes.len() >= HEADER_LEN && bytes.starts_with(MAGIC)).then(|| hex(&bytes[MAGIC.len()..MAGIC.len() + ID_LEN]))
}

/// The contents of a sealed file; an error when it was sealed with another key, for another
/// place, or changed since.
pub fn open(key: &Key, context: &str, bytes: &[u8]) -> Result<Vec<u8>, String> {
    if sealed_with(bytes).as_deref() != Some(key_id(key).as_str()) {
        return Err("Datoteka je šifrirana drugim ključem.".into());
    }
    let nonce: [u8; NONCE_LEN] = bytes[MAGIC.len() + ID_LEN..HEADER_LEN].try_into().expect("length checked");
    cipher(key)
        .decrypt(&XNonce::from(nonce), Payload { msg: &bytes[HEADER_LEN..], aad: context.as_bytes() })
        .map_err(|_| "Šifrirana datoteka je oštećena ili zamijenjena.".into())
}

fn cipher(key: &Key) -> XChaCha20Poly1305 {
    XChaCha20Poly1305::new_from_slice(key.as_slice()).expect("32 bytes")
}

/// A password to offer: five groups of four, without characters that look alike (100 bits).
pub fn new_password() -> Result<String, String> {
    const CHARS: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let bytes = random::<20>()?;
    let groups: Vec<String> = bytes
        .chunks(4)
        .map(|g| g.iter().map(|b| CHARS[*b as usize % CHARS.len()] as char).collect())
        .collect();
    Ok(groups.join("-"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sealed_files() {
        let (key, other) = (random_key().unwrap(), random_key().unwrap());
        let sealed = seal(&key, "replicas/a/1.jsonl", "iznos 12,50 €".as_bytes()).unwrap();
        assert_eq!(sealed_with(&sealed), Some(key_id(&key)));
        assert_eq!(open(&key, "replicas/a/1.jsonl", &sealed).unwrap(), "iznos 12,50 €".as_bytes());
        assert!(!sealed.windows(5).any(|w| w == b"iznos"));
        assert!(open(&key, "replicas/b/1.jsonl", &sealed).is_err(), "another place");
        assert!(open(&other, "replicas/a/1.jsonl", &sealed).is_err(), "another key");
        for at in [0, MAGIC.len(), MAGIC.len() + ID_LEN, HEADER_LEN, sealed.len() - 1] {
            let mut bad = sealed.clone();
            bad[at] ^= 1;
            assert!(open(&key, "replicas/a/1.jsonl", &bad).is_err(), "changed at {at}");
        }
        assert!(open(&key, "x", &sealed[..HEADER_LEN - 1]).is_err());
        assert_ne!(sealed, seal(&key, "replicas/a/1.jsonl", "iznos 12,50 €".as_bytes()).unwrap());
        assert_eq!(sealed_with(b"%PDF-1.7"), None);
    }

    /// Fixed results, so a new version of a crate cannot change the keys unnoticed. The values
    /// were computed with Node's own crypto (OpenSSL), not with this code.
    #[test]
    fn keys_from_passwords() {
        let salt: Salt = *b"0123456789abcdef";
        assert_eq!(hex(db_key("tajna lozinka č", &salt).as_slice()), "e6dd4d12f5d01d9e7ebc9e0d1247346b1589f96acf2f82613af75fa825b2d270");
        assert_eq!(hex(sync_key("tajna lozinka č", &salt).unwrap().as_slice()), "d0bf64bf184f62efd7fd1d3e6139fc05f3e95372f1d27dbbab6be6505fe62330");
        assert_eq!(*db_key("tajna lozinka c\u{30c}", &salt), *db_key("tajna lozinka č", &salt), "one form of č");
    }

    #[test]
    fn passwords_to_offer() {
        let p = new_password().unwrap();
        assert_eq!(p.len(), 24);
        assert_ne!(p, new_password().unwrap());
    }
}
