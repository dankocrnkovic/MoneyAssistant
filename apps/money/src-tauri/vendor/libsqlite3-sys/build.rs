//! Builds SQLCipher with LibTomCrypt as its crypto provider (see README.md).

use std::env;
use std::path::Path;

/// The parts of LibTomCrypt that SQLCipher uses: AES-CBC, HMAC and PBKDF2 with SHA-1/256/512, and
/// Fortuna seeded by the system's random generator. Everything else is left out. The same switches
/// go to every file, because they change the headers.
const TOMCRYPT: &[(&str, Option<&str>)] = &[
    ("LTC_NOTHING", None),
    ("LTC_NO_TEST", None),
    // Bad arguments come back as errors instead of ending the process.
    ("ARGTYPE", Some("4")),
    ("LTC_RIJNDAEL", None),
    ("LTC_CBC_MODE", None),
    ("LTC_SHA1", None),
    ("LTC_SHA256", None),
    ("LTC_SHA512", None),
    ("LTC_HASH_HELPERS", None),
    ("LTC_HMAC", None),
    ("LTC_PKCS_5", None),
    ("LTC_FORTUNA", None),
    ("LTC_FORTUNA_WD", Some("10")),
    ("LTC_FORTUNA_POOLS", Some("32")),
    ("LTC_RNG_GET_BYTES", None),
    // Outside Windows the seed is read from /dev/urandom. Without these two (or with LTC_NO_FILE)
    // LibTomCrypt would quietly fall back to timing jitter.
    ("LTC_DEVRANDOM", None),
    ("LTC_TRY_URANDOM_FIRST", None),
];

/// The options libsqlite3-sys builds the bundled SQLite with.
const SQLITE: &[(&str, Option<&str>)] = &[
    ("SQLITE_CORE", None),
    ("SQLITE_DEFAULT_FOREIGN_KEYS", Some("1")),
    ("SQLITE_ENABLE_API_ARMOR", None),
    ("SQLITE_ENABLE_COLUMN_METADATA", None),
    ("SQLITE_ENABLE_DBSTAT_VTAB", None),
    ("SQLITE_ENABLE_FTS3", None),
    ("SQLITE_ENABLE_FTS3_PARENTHESIS", None),
    ("SQLITE_ENABLE_FTS5", None),
    ("SQLITE_ENABLE_JSON1", None),
    ("SQLITE_ENABLE_LOAD_EXTENSION", Some("1")),
    ("SQLITE_ENABLE_RTREE", None),
    ("SQLITE_ENABLE_STAT4", None),
    ("SQLITE_SOUNDEX", None),
    ("SQLITE_THREADSAFE", Some("1")),
    ("SQLITE_USE_URI", None),
    ("HAVE_USLEEP", Some("1")),
    ("HAVE_ISNAN", None),
    ("_POSIX_THREAD_SAFE_FUNCTIONS", None),
];

/// What SQLCipher needs on top.
const SQLCIPHER: &[(&str, Option<&str>)] = &[
    ("SQLITE_HAS_CODEC", None),
    ("SQLCIPHER_CRYPTO_LIBTOMCRYPT", None),
    ("SQLITE_EXTRA_INIT", Some("sqlcipher_extra_init")),
    ("SQLITE_EXTRA_SHUTDOWN", Some("sqlcipher_extra_shutdown")),
    ("HAVE_STDINT_H", Some("1")),
];

fn define(build: &mut cc::Build, flags: &[(&str, Option<&str>)]) {
    for (name, value) in flags {
        build.define(name, *value);
    }
}

fn main() {
    println!("cargo:rerun-if-changed=build.rs");
    println!("cargo:rerun-if-changed=bindings.rs");
    let out = env::var("OUT_DIR").unwrap();
    std::fs::copy("bindings.rs", Path::new(&out).join("bindgen.rs")).expect("bindings");

    let dir = sqlcipher_src::source_dir();
    let windows = env::var_os("CARGO_CFG_WINDOWS").is_some();
    let android = env::var("CARGO_CFG_TARGET_OS").is_ok_and(|v| v == "android");

    let mut sqlite = cc::Build::new();
    sqlite
        .file(dir.join(sqlcipher_src::SOURCE_FILE))
        .include(dir.join(sqlcipher_src::LIBTOMCRYPT_INCLUDE_DIR))
        .warnings(false);
    define(&mut sqlite, SQLITE);
    define(&mut sqlite, SQLCIPHER);
    define(&mut sqlite, TOMCRYPT);
    // Temporary tables and indexes stay in memory, never in a readable file. On Android SQLite
    // cannot find a folder for them either.
    sqlite.define("SQLITE_TEMP_STORE", Some(if android { "3" } else { "2" }));
    if !windows {
        sqlite.define("HAVE_LOCALTIME_R", None);
    }
    if cfg!(feature = "unlock_notify") {
        sqlite.define("SQLITE_ENABLE_UNLOCK_NOTIFY", None);
    }
    if cfg!(feature = "preupdate_hook") {
        sqlite.define("SQLITE_ENABLE_PREUPDATE_HOOK", None);
    }
    sqlite.compile("sqlite3");

    // After SQLCipher, which uses it: some linkers resolve libraries in order.
    let mut tomcrypt = cc::Build::new();
    tomcrypt
        .files(sqlcipher_src::LIBTOMCRYPT_SOURCES.iter().map(|f| dir.join(f)))
        .include(dir.join(sqlcipher_src::LIBTOMCRYPT_INCLUDE_DIR))
        .define("LTC_SOURCE", None)
        .warnings(false);
    define(&mut tomcrypt, TOMCRYPT);
    tomcrypt.compile("tomcrypt");
    if windows {
        // The system's random generator (CryptGenRandom), in LibTomCrypt's rng_get_bytes.
        println!("cargo:rustc-link-lib=advapi32");
    }
    println!("cargo:include={}", dir.display());
}
