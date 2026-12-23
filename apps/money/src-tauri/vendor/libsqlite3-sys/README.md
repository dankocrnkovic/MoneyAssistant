# libsqlite3-sys, built as SQLCipher with LibTomCrypt

A cut-down copy of [libsqlite3-sys 0.40.0](https://github.com/rusqlite/rusqlite) (MIT) that
replaces the published crate through `[patch.crates-io]` in `../../Cargo.toml`.

Why: the app encrypts its database with SQLCipher (docs/09-zastita-lozinkom.md). The published
crate builds SQLCipher only against OpenSSL (Perl and `make` on every build machine) or, on Apple,
CommonCrypto. `sqlcipher-src`, the source it already uses, also carries LibTomCrypt, a crypto
provider SQLCipher supports itself. Building with it needs nothing but a C compiler and is the
same on Windows, macOS and Android.

What is ours: `build.rs` (short: one configuration, no linking to a system SQLite) and
`Cargo.toml`. `src/`, `bindings.rs` (upstream `sqlcipher/bindgen_bundled_version.rs`) and `LICENSE`
are unchanged copies.

Upgrading: when sqlx allows a newer libsqlite3-sys, copy those files again and take the
`sqlcipher-src` version its `Cargo.toml` asks for. When upstream offers LibTomCrypt itself, delete
this folder and the patch.
