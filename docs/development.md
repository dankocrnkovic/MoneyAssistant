# Development

How to build Money Assistant, release it and set up the sign-in services it uses. To only use the app, start from the [README](../README.md).

The app is built with Tauri 2, React, TypeScript and SQLite.

- **Work on the app:** [Getting started](#getting-started) · [Structure](#structure) · [How it works](#how-it-works)
- **Build it:** [Windows](#build-for-windows) · [macOS](#build-on-a-mac) · [Android](#build-for-android) · [iPhone and iPad](#build-for-iphone-and-ipad)
- **Publish it:** [Releases](#releases) · [Code signing](#code-signing)
- **Sign-in services:** [Forks](#forks) · [Google](#google-setup) · [Outlook.com](#outlookcom-setup)

## Getting started

Requirements: Node 24, pnpm, Rust (rustup), MSVC Build Tools and WebView2. The `.mny` import also needs Java; `tools/jdk` and `tools/lib` are used in development. For Android see *Build for Android*.

```powershell
pnpm install
pnpm app                        # desktop app (Tauri dev, own identifier hr.money.app.dev)
pnpm --filter money dev         # UI only, in the browser, on data/money.db through the Vite server
pnpm --filter money dev:test    # the same on data/money-test.db, for experiments
pnpm demo:db                    # a demo database with made-up data, data/demo.db, and statements to import, data/demo-statement*
pnpm --filter money dev:demo    # the UI on the demo database, http://localhost:1440 (AI answers are made up)
pnpm icons                      # the app icon for all systems, drawn in scripts/icons.mjs
pnpm screenshots                # the README screenshots from the demo (needs dev:demo running)
pnpm screenshots:guides         # the same for the guides in docs/
pnpm test                       # tests (Vitest)
pnpm typecheck
```

Command-line import from Microsoft Money:

```powershell
.\tools\mny-export\export.ps1   # .mny -> data/money_raw.sqlite
pnpm run import-mny             # money_raw.sqlite -> data/money.db, then checks against the original
```

Personal financial data (`*.mny`, `data/`) is git-ignored and must never be committed.

## Structure

| Folder | Contents |
|---|---|
| `apps/money` | the Tauri app: React UI in `src`, Rust shell in `src-tauri` |
| `packages/core` | domain logic: amounts in cents, dates, balances, recurring items, budget, HUB3 |
| `packages/db` | SQLite schema, migrations and queries behind a small `Db` interface (Tauri plugin or `node:sqlite`) |
| `packages/import-mny` | Microsoft Money import and its verification against the original file |
| `tools/mny-export` | `.mny` export to raw tables (Java, Jackcess) |
| `docs/` | the website with the user guides and screenshots, and this page, which is only on GitHub |

## How it works

- **Amounts** are integer cents and dates are ISO text. Writes are atomic: a split, a transfer or a new payee is saved in one SQLite transaction (`db_batch` in `src-tauri/src/batch.rs`).
- **Migrations.** When a database opens, the app first copies it next to itself (`<name>.backup-<time>.db`) and then applies the new schema migrations. Each migration runs in a single transaction.
- **Encryption.** SQLite is built as SQLCipher with LibTomCrypt from a small local copy of `libsqlite3-sys` (`src-tauri/vendor`), so no OpenSSL or Perl is needed. A database without a password stays an ordinary SQLite file. Sync files and saved bills are sealed with XChaCha20-Poly1305 (`src-tauri/src/crypt.rs`); the key for the sync folder is made from the password with Argon2id.
- **Sync.** Triggers record every changed row, and each device writes its changes as files into its own subfolder, so no two devices write the same file. The other devices apply a row when it is newer than theirs (`packages/db/src/sync.ts`). A bill that two devices read before syncing becomes one, with its link and "paid" (`billMerge.ts`).
- **Statement import.** `packages/core/src/statement.ts` reads the file (CSV, or `.xls` with the small reader in `xls.ts`), tells the bank by the names of the columns, and `statementMatch.ts` pairs its rows with transactions and upcoming items. `packages/db/src/statements.ts` makes the review and writes it, with the import records and the remembered choices as synced rows of `setting` (`statementImport:…`, `statementRule:…`). New rows get ids made from the statement's row, so the same statement imported on two devices before they sync does not double. To add a bank, add its columns and a function that makes rows of them to `statement.ts`; `statementZaba.ts` and `statementPbz.ts` show how a description with everything in one text is taken apart.
- **Money import.** A Java exporter (Jackcess) reads the `.mny` file. The Rust command `mny_export` loads its output into a temporary SQLite database of raw tables. The conversion and verification are the same TypeScript code as `pnpm run import-mny`. The installer bundles a small jlink Java runtime (about 43 MB) as the `mny-export` resource.
- **Translation.** UI strings are written in Croatian inside `t()` (`apps/money/src/i18n`), and English lives in the dictionaries `i18n/en/*.ts`. The test `apps/money/test/i18n.test.ts` reports every string that has no translation.

## Build for Windows

```powershell
pnpm install
pnpm app:installer
```

`scripts/build-installer.ps1` first builds a small Java runtime for the `.mny` import if needed (`tools\mny-export\build-bundle.ps1`). It then builds the app in release mode and writes the installer to `apps\money\src-tauri\target\release\bundle\nsis\Money Assistant_<version>_x64-setup.exe`. It installs for your user only, with no administrator rights, and adds a Start menu shortcut and a clean uninstall. The installer itself is in English or Croatian.

The database is not part of the installation, so uninstalling or upgrading never touches it. To release a new version, see [Releases](#releases).

## Build on a Mac

```sh
pnpm install
pwsh tools/mny-export/build-bundle.ps1   # Java runtime for the .mny import (needs JDK 21 and PowerShell)
pnpm app:build --config '{"bundle":{"createUpdaterArtifacts":false}}'
```

Without the update key (see *Releases*) the build must skip the update files, as above. The app and the `.dmg` are written to `apps/money/src-tauri/target/release/bundle/`. Without a Mac, `.github/workflows/macos.yml` does the same on GitHub Actions on every push to the `macos` branch: it runs the Rust tests (including OCR on the made-up receipts in `apps/money/src-tauri/testdata/ocr`, whose text it shows as a notice on the run's page) and keeps the `.dmg` as an artifact for 14 days.

## Build for Android

Needs JDK 17 and the Android command-line tools (or Android Studio) with `platform-tools`, `platforms;android-36`, `build-tools;36.0.0` and `ndk;29.0.14206865`. Set `JAVA_HOME`, `ANDROID_HOME` and `NDK_HOME`, and run `rustup target add aarch64-linux-android`.

```powershell
pnpm --filter money tauri android dev                                     # on a phone with USB debugging
pnpm --filter money tauri android build --apk --debug --target aarch64    # a debug APK, for adb install -r
```

- **Release key.** Android installs an update only if it is signed with the same key as the installed app, so the release keystore must never change. Keep it and its password outside the repository, with a backup. GitHub Actions gets it from secrets (see `.github/workflows/release.yml`); a local release build reads `gen/android/keystore.properties` (`storeFile`, `keyAlias`, `password`; git-ignored).
- **Debug and release builds** have different signatures. Changing from one to the other means uninstalling the app, which **deletes the database on the phone**.
- **Test native plugins on a release APK too.** R8 removes classes that ML Kit creates by reflection, unless `proguard-rules.pro` keeps them; a debug APK does not show this.
- **OneDrive sign-in** uses an app registered in Microsoft Entra for personal accounts, with the delegated permissions `Files.ReadWrite.AppFolder` and `offline_access`. That permission covers only the app's own folder, which Microsoft makes in `Apps` and names after the registration; `src/onedrive.rs` expects `Apps/Money Assistant` and refuses any other folder. Versions up to 0.9.0 asked for `Files.ReadWrite`, so keep that permission in the registration while such versions are in use. Computers use the same registration, which has `http://localhost` under *Mobile and desktop applications*; its id is also in `src/microsoft.rs`. For Android the registration lists the package `hr.money.app` and the signature hash of each signing key. The same hash is in `res/raw/msal_config.json` (debug and release) and `msalSignatureHash` in `app/build.gradle.kts`. A new signing key must be added in all these places.
- **Google sign-in**, for Google Drive and for Gmail, goes through Google Play services, which recognize the app by its package and signing key. Each signing key needs its own Android client in Google Cloud (see *Google setup*); nothing is written in the code. The two sign-ins are separate (`DrivePlugin.kt`, `GmailPlugin.kt`, `google_scopes.rs`): Play services add to a token all that the user has allowed before, unless the request says not to.

## Build for iPhone and iPad

There is no paid Apple Developer account behind the project, so the app is built unsigned (`tauri ios build --no-sign`), and `.github/workflows/release.yml` attaches it to each release. The Xcode project is not in git: `tauri ios init` makes it for each build.

`.github/workflows/ios.yml` tries the app without a Mac, on every push to the `ios` branch or by hand. It runs the Rust tests in the iOS simulator (with OCR on the made-up receipts), walks through the screens on an iPad and an iPhone with a made-up database (`scripts/ios-selftest.js`), and keeps the screenshots and the `.ipa` as artifacts for 14 days.

- **Frameworks.** Xcode does not know which Apple frameworks the Rust code uses: list each one in `tauri.ios.conf.json`, or the app closes on the device when it needs it.
- **OneDrive sign-in** uses the same registration as Android and computers. It lists the bundle ID `hr.money.assistant` under *iOS / macOS*, with the redirect `msauth.hr.money.assistant://auth`.
- **Google sign-in**, for Google Drive and for Gmail, needs an iOS client (see *Google setup*).

## Releases

`.github/workflows/release.yml` builds the Windows installer, the macOS app, the Android APK and the app for iPhone and iPad on GitHub Actions, side by side. The Windows and macOS builds also make the Java runtime for the `.mny` import (libraries from Maven Central, checked by SHA-256 in `tools/mny-export/fetch-libs.ps1`). A last job attaches the files to a **draft** release:

- Windows: `MoneyAssistant_<version>_x64-setup.exe`, for the first install and for updates;
- macOS: `MoneyAssistant_<version>_aarch64.dmg` for the first install, and `MoneyAssistant_<version>_aarch64.app.tar.gz` for updates;
- Android: `MoneyAssistant_<version>_android-aarch64.apk`, for the first install and for updates;
- iPhone and iPad: `MoneyAssistant_<version>_ios-unsigned.ipa`, which users sign with their own Apple account;
- `latest.json` with all platforms except iPhone and iPad, and the update signatures (so no `.sig` files are attached).

The Windows build is required. If the macOS, Android or iOS build fails, the draft is made without it, with a warning on the run, so check the files before publishing. To release:

1. bump `version` in `apps/money/src-tauri/tauri.conf.json` (and to match in `Cargo.toml` and `apps/money/package.json`) and commit;
2. push a matching tag: `git tag v0.2.0` and `git push origin v0.2.0` (or run *Release* by hand in the Actions tab; with *draft* unticked it is a trial run that keeps the files as an artifact and touches no release);
3. when the workflow finishes, open the draft under Releases, check it and click *Publish release*.

**What's new.** The release notes list the titles of the commits since the last published release (`scripts/release-notes.mjs`). The app shows the same list, from `latest.json`, in the notice of a new version and in *Settings → Updates*, so write commit titles that users understand. Version bumps and commits that change only the website, guides, tests or workflows are left out. To see the list before tagging, run `node scripts/release-notes.mjs v0.7.5` with the last released version. Editing the notes on GitHub does not change what the app shows.

**Updates.** The app's updater (Tauri) reads `latest.json` from the latest *published* release and installs only an update signed with the update key. On Android the app reads the same file and hands the APK to the system installer, which checks the APK's own signature (see *Build for Android*). The public half of the update key is `plugins.updater.pubkey` in `tauri.conf.json`. The private key is `%USERPROFILE%\.tauri\money-assistant.key` (no password) and must never be committed. Add its contents as the repository secret `TAURI_SIGNING_PRIVATE_KEY`; the release workflow fails without it. Keep a copy of the key somewhere safe: without it, installed apps cannot be updated anymore. A local `pnpm app:installer` uses the same key file if it exists and otherwise builds without update files.

**Content security policy.** `app.security.csp` in `src-tauri/tauri.conf.json` tells the web view what the app's pages may load and run: scripts only from the app itself (inline scripts, `eval` and scripts from other servers are refused; WebAssembly is allowed for the barcode reader), requests only to the app and to its native side (`ipc:`), images also from memory (`blob:`, `data:`), the pdf.js worker only from the app. Styles may be inline, and `dangerousDisableAssetCspModification` lists `style-src` so that Tauri does not add a nonce there, which would switch that off. Tauri adds the hashes of the scripts in `index.html` by itself. The policy applies to the built app only: with `pnpm app` the pages come from the Vite server, which sends none, so a new kind of resource (a font from a URL, a frame, a request from the web view) has to be tried in a build (`pnpm --filter money tauri build --debug --no-bundle`), where a refused one shows in the web inspector's console.

**Workflow safety.** The actions used in `.github/workflows` are pinned to commits, with the version in a comment, so that a version tag moved later cannot change what a release runs. Dependabot proposes their updates once a week (`.github/dependabot.yml`); `dtolnay/rust-toolchain` is pinned to a commit of its branch `stable` and is updated by hand. The build jobs can only read the repository, and only the last job may write a release. The update key is in the environment only of the steps that sign: on Windows `scripts/build-installer.ps1 -NoBundle` compiles the app without it, and `-BundleOnly` packages and signs the installer. `.github/workflows/audit.yml` looks once a week for known vulnerabilities in the npm packages and Rust crates and fails when it finds one; how to report a security problem is in `SECURITY.md`.

For sync through Google Drive and bills from Gmail, add the repository secret `GOOGLE_DRIVE_CLIENT_JSON` (*Settings → Secrets and variables → Actions*) with the contents of `google-drive-client.json`. Without it, the apps for computers do not offer Google Drive, and for Gmail users enter their own Client ID and secret in Settings.

## Code signing

An installer you build on your own computer has no "downloaded from the internet" mark, so SmartScreen does not block it. Signing only matters when you share it with others:

1. Get a code signing certificate. For an individual in the EU this can be Certum Standard Code Signing in the cloud, used with SimplySign Desktop.
2. Install the Windows SDK, which provides `signtool.exe`.
3. Copy `apps/money/src-tauri/tauri.sign.example.json` to `tauri.sign.conf.json` (git-ignored) and fill in the certificate thumbprint.
4. Run `pnpm app:installer -- -Sign`.

## Forks

The [MIT License](../LICENSE) lets you change the app and publish your own version. It covers the code, not the author's registrations with Google and Microsoft. Those stand for this app only: users see its name when they sign in, and Google and Microsoft hold its author responsible for how they are used.

**If you share your own version with anyone, use your own registrations and a name of your own**, and replace:

- **Microsoft:** the ids of OneDrive and Outlook.com in `apps/money/src-tauri/src/microsoft.rs`, the OneDrive id in both `msal_config.json` files (see [Build for Android](#build-for-android)) and `docs/.well-known/microsoft-identity-association.json`;
- **Google:** the iOS client in `apps/money/src-tauri/src/google.rs`. The clients for computers are not in the repository, so you add your own (see [Google](#google-setup));
- **Privacy policy and terms:** `PRIVACY.md` and `TERMS.md` speak for the author of this app. Write your own.

The ids in the code are not secret, but that is not permission to use them in another app. Registrations that are misused can be shut down at any time.

> **Disclaimer.** Versions of the app published by others are not made, checked or supported by the author of Money Assistant. To the extent permitted by law, the author is not liable for them, for misuse of the code or of these registrations, or for any damage that results. The only official downloads are the [releases of this repository](https://github.com/dankocrnkovic/MoneyAssistant/releases).

## Google setup

Sync through Google Drive and reading bills from Gmail need a Google Cloud project that represents the app. **One person creates it once**: whoever builds the app. Everyone else signs in to their own account with the same clients. It is free.

1. **Project.** In the [Google Cloud Console](https://console.cloud.google.com/projectcreate), create a project, for example "Money Assistant". Enable the [Google Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com) and the [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com) in it.
2. **Consent screen** ([Google Auth Platform](https://console.cloud.google.com/auth/overview)):
   - **Branding:** set the app's name and add your e-mail address. For publishing you also need a home page, a privacy policy and terms. Pages in the GitHub repository will do for that, but Google verifies the name and logo only with pages on **a domain you own**, not on `github.com` or `github.io`. See [Verify the name and logo](#verify-the-name-and-logo).
   - **Audience:** External.
   - **Data access:** add the scopes `https://www.googleapis.com/auth/drive.file`, which covers only files the app made, and `https://www.googleapis.com/auth/gmail.readonly`.
3. **Desktop client.** Under [Clients](https://console.cloud.google.com/auth/clients), create a **Desktop app** client and download its JSON. Save it as `apps/money/src-tauri/google-drive-client.json`; `build.rs` builds it into the app. The file is git-ignored and must never be committed. Without it, the app for computers does not offer Google Drive, and for Gmail the Client ID and secret can be entered in Settings.
4. **Android clients.** Create one **Android** client for each signing key, with the package `hr.money.app` and the key's SHA-1 (`keytool -list -v -keystore <file>`): one for the release key and one for the debug key of each developer. They need no file.
5. **iOS client.** Create an **iOS** client with the bundle ID `hr.money.assistant`. It has no secret: put its id, without `.apps.googleusercontent.com`, in `ios_client!` in `apps/money/src-tauri/src/google.rs`. While that is empty, the app for iPhone and iPad offers neither Google Drive nor Gmail.
6. **Publish.** Under Audience, click **Publish app** so the status is **In production**. In Testing, the sign-in expires every 7 days. For Gmail, verification is not needed for personal use with up to 100 users. Instead, Google shows "Google hasn't verified this app" at sign-in, and you continue with *Advanced → Go to … (unsafe)*.

All these clients must be in one project:

- Google shows an app's files in Drive only to clients of the project that made them.
- An Android client is tied to the app's package and signing key, and Google takes each such pair in one project only. So Drive and Gmail cannot have a project each.

Mail and files are still two sign-ins (`google_scopes.rs`). Each asks for its own scope only, and the app refuses a sign-in that got both. *Disconnect…* and *Sign out* only forget the sign-in on that device. They must not revoke it at Google: that would withdraw the user's consent for the whole project, on every device.

Gmail accounts connected with version 0.7.5 or earlier used another project. They keep working with its client, which is stored with the sign-in, and move to the common one on *Reconnect*. If the old client is deleted, the app asks the user to connect again.

Labels, filters and connecting the app are the same for everyone: see [Bills from Gmail](bills-from-gmail.md).

### Verify the name and logo

This is optional. It only puts the app's name and logo on Google's sign-in screen; reading Gmail has a separate review.

1. **Website.** Turn on GitHub Pages (*Settings → Pages*, branch `main`, folder `/docs`) and set your domain there under *Custom domain*. At your DNS provider, add a `CNAME` record from that name to `xxx.github.io` (`xxx` is the GitHub account). On Cloudflare set it to **DNS only**, otherwise GitHub cannot check the domain. Then turn on *Enforce HTTPS*.
2. **Domain.** In [Search Console](https://search.google.com/search-console), signed in as the owner of the Google Cloud project, add a property of the type **Domain** and confirm it with the `TXT` record Google gives you. Keep that record.
3. **Branding.** Enter the home page, `privacy.html` and `terms.html` on that domain, and the domain itself under *Authorized domains*. Then start the verification. If it fails right after the domain was confirmed, wait 24 hours.

After you change `PRIVACY.md` or `TERMS.md`, run `pnpm site` to copy them to the website.

## Outlook.com setup

Reading bills from Outlook.com needs an app registration in Microsoft Entra. The one used by this app is in `src-tauri/src/microsoft.rs`; its id is not secret, but your own version of the app needs its own registration (see [Forks](#forks)). It is free.

It must not be the one for OneDrive (see *Build for Android*). Microsoft's sign-in is good for everything the user has allowed that registration, so with a common one the sync could read mail too.

1. **Registration.** In the [Entra admin center](https://entra.microsoft.com) open *App registrations → New registration*. Set a name that users will see, for example "Money Assistant mail", and choose **Personal accounts only**.
2. **Redirect address.** Under *Authentication* add the platform **Mobile and desktop applications** with the address `http://localhost`, without a port.
3. **Permissions.** Under *API permissions* add the delegated Microsoft Graph permissions `Mail.Read`, `offline_access`, `openid` and `profile`. Admin consent is not needed.
4. **Pages.** Under *Branding & properties* add the addresses of the home page, the terms and the privacy policy. To confirm the *Publisher domain*, Microsoft reads `/.well-known/microsoft-identity-association.json` on it, which is in `docs/.well-known`; put the ids of your own registrations there.
5. **Id.** Put the *Application (client) ID* in the function `outlook` in `src-tauri/src/microsoft.rs`. No secret is needed.

How to use it: [Bills from Outlook.com](bills-from-outlook.md).

## Third-party notices

`THIRD_PARTY_NOTICES.md` lists the third-party components with their license texts and is installed with the app. `pnpm notices` regenerates it after dependencies change, and the installer build does so automatically.
