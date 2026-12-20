# Money Assistant

A personal finance desktop app built as a replacement for **Microsoft Money Plus Sunset**. It imports a Money `.mny` file with its whole history and keeps the parts of Money that matter day to day: a fast keyboard register, recurring bills, a budget and a cash flow forecast. On top of that it reads bills from Gmail and shows the payment barcode, and it tracks an investment portfolio.

Your data is one local SQLite file and never leaves your computer. There is no server and no account.

Windows desktop first, Android later. Built with Tauri 2, React, TypeScript and SQLite. The interface is in English and Croatian.

[Privacy policy](PRIVACY.md) · [Terms of use](TERMS.md) · [MIT License](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)

## Features

- **Accounts and register.** Fast entry by keyboard, splits and transfers between accounts. A payee you pick fills in the category, amount and memo from its last transaction. Amount fields work as a Money-style calculator (`12,50+7,30`, `3*19,99`).
- **Home.** A dashboard with alerts, key figures, a balance chart, income and expenses, the budget, upcoming items and recent transactions.
- **Upcoming.** Recurring bills and deposits. You can enter, skip or edit them, or change a single occurrence only (date, amount, split). Items set to automatic entry are entered when the database opens.
- **Bills from Gmail.** The app reads PDF bills from the Gmail labels you choose (read-only access). It decodes the Croatian HUB3 (PDF417) payment barcode and matches each bill to its recurring item. When you enter the bill, the barcode is on screen, ready to scan with a mobile banking app. Paper bills work too: add a PDF or a phone photo (JPG, PNG, WebP). The barcode is read from the photo, and its text, such as the due date, comes from the offline OCR built into Windows.
- **Cash flow.** Actual balance history plus a forecast for 1 month to 3 years. The forecast uses recurring items, scheduled transactions and optional estimated spending.
- **Budget.** Plan against actual for each month, for both income and expenses.
- **Analytics.** Breakdowns by category or payee, by month or year, with comparisons and trends.
- **Portfolio.** Stocks and funds use prices from Yahoo Finance and ECB exchange rates. Savings accounts are tracked too. Buying and selling picks the cash account that pays or receives.
- **Categories and payees.** Add, rename, move, hide, merge, or delete with transactions moved elsewhere.
- **Microsoft Money import.** Reads a `.mny` file, including password-protected ones, into a new database. Balances, recurring items and the budget are then checked against Money's own figures.
- **Settings.** Pick the database, keep a list of recent ones, back up to a folder of your choice when the app closes, choose the interface language, and install updates from GitHub Releases.

## Privacy

- All data is stored in a SQLite file that you choose. Nothing is uploaded anywhere.
- **Gmail** (optional) uses the read-only scope `gmail.readonly` and reads only the labels you name. The sign-in token stays in Windows Credential Manager. Bill PDFs are saved in a `bills/` folder next to your database.
- **Portfolio prices** go to Yahoo Finance and send only ticker symbols. ECB exchange rates send nothing.
- **Update checks** read the latest release from GitHub and send nothing about you; they can be turned off in Settings.

Details are in the [privacy policy](PRIVACY.md).

## Install (Windows)

Download the installer from [Releases](https://github.com/dankocrnkovic/MoneyAssistant/releases): `MoneyAssistant_<version>_x64-setup.exe`. It installs for your user only and needs no administrator rights. The installers are not code-signed yet, so Windows SmartScreen may warn about an unknown publisher: click *More info → Run anyway*.

Later versions install from the app: *Settings → Updates → Check for updates*. By default the app also checks when it starts and shows a notice when a new version is out.

### Build the installer yourself

```powershell
pnpm install
pnpm app:installer
```

`scripts/build-installer.ps1` first builds a small Java runtime for the `.mny` import if needed (`tools\mny-export\build-bundle.ps1`). It then builds the app in release mode and writes the installers to `apps\money\src-tauri\target\release\bundle\`:

- `nsis\Money Assistant_<version>_x64-setup.exe` installs for your user only, with no administrator rights. It adds a Start menu shortcut and a clean uninstall. The installer itself is in English or Croatian.
- `msi\Money Assistant_<version>_x64_en-US.msi` is for installing on several computers.

The database is not part of the installation, so uninstalling or upgrading never touches it. To release a new version, bump `version` in `apps/money/src-tauri/tauri.conf.json`.

### Releases

`.github/workflows/release.yml` builds the installers on GitHub Actions (Windows runner). It builds the Java runtime for the `.mny` import (libraries from Maven Central, checked by SHA-256 in `tools/mny-export/fetch-libs.ps1`) and attaches the installers, their update signature and `latest.json` to a **draft** release. To release:

1. bump `version` in `apps/money/src-tauri/tauri.conf.json` and commit;
2. push a matching tag: `git tag v0.2.0` and `git push origin v0.2.0` (or run *Release* by hand in the Actions tab);
3. when the workflow finishes, open the draft under Releases, check it and click *Publish release*.

**Updates.** The app's updater (Tauri) reads `latest.json` from the latest *published* release and installs only an installer signed with the update key; its public half is `plugins.updater.pubkey` in `tauri.conf.json`. The private key is `%USERPROFILE%\.tauri\money-assistant.key` (no password) and must never be committed. Add its contents as the repository secret `TAURI_SIGNING_PRIVATE_KEY`; the release workflow fails without it. Keep a copy of the key somewhere safe: without it, installed apps cannot be updated anymore. A local `pnpm app:installer` uses the same key file if it exists and otherwise builds without update files.

For the Gmail client to be built in, add the repository secret `GOOGLE_CLIENT_JSON` (*Settings → Secrets and variables → Actions*) with the contents of `google-client.json`. Without it, users enter their own Client ID and secret in Settings.

### Code signing

An installer you build on your own computer has no "downloaded from the internet" mark, so SmartScreen does not block it. Signing only matters when you share it with others:

1. Get a code signing certificate. For an individual in the EU this can be Certum Standard Code Signing in the cloud, used with SimplySign Desktop.
2. Install the Windows SDK, which provides `signtool.exe`.
3. Copy `apps/money/src-tauri/tauri.sign.example.json` to `tauri.sign.conf.json` (git-ignored) and fill in the certificate thumbprint.
4. Run `pnpm app:installer -- -Sign`.

## Development

Requirements: Node 24, pnpm, Rust (rustup), MSVC Build Tools and WebView2. The `.mny` import also needs Java; `tools/jdk` and `tools/lib` are used in development. Android will need Android Studio with the SDK and NDK.

```powershell
pnpm install
pnpm app                        # desktop app (Tauri dev, own identifier hr.money.app.dev)
pnpm --filter money dev         # UI only, in the browser, on data/money.db through the Vite server
pnpm --filter money dev:test    # the same on data/money-test.db, for experiments
pnpm test                       # tests (Vitest)
pnpm typecheck
```

Command-line import from Microsoft Money:

```powershell
.\tools\mny-export\export.ps1   # .mny -> data/money_raw.sqlite
pnpm run import-mny             # money_raw.sqlite -> data/money.db, then checks against Money
```

### Structure

| Folder | Contents |
|---|---|
| `apps/money` | the Tauri app: React UI in `src`, Rust shell in `src-tauri` |
| `packages/core` | domain logic: amounts in cents, dates, balances, recurring items, budget, HUB3 |
| `packages/db` | SQLite schema, migrations and queries behind a small `Db` interface (Tauri plugin or `node:sqlite`) |
| `packages/import-mny` | Microsoft Money import and its verification against Money's own figures |
| `tools/mny-export` | `.mny` export to raw tables (Java, Jackcess) |
| `docs/` | analysis of Money, its decoded data format, architecture and the bills feature (in Croatian) |

### How it works

- **Amounts** are integer cents and dates are ISO text. Writes are atomic: a split, a transfer or a new payee is saved in one SQLite transaction (`db_batch` in `src-tauri/src/batch.rs`).
- **Migrations.** When a database opens, the app first copies it next to itself (`<name>.backup-<time>.db`) and then applies the new schema migrations. Each migration runs in a single transaction.
- **Money import.** A Java exporter (Jackcess) reads the `.mny` file. The Rust command `mny_export` loads its output into a temporary SQLite database of raw tables. The conversion and verification are the same TypeScript code as `pnpm run import-mny`. The installer bundles a small jlink Java runtime (about 43 MB) as the `mny-export` resource.
- **Translation.** UI strings are written in Croatian inside `t()` (`apps/money/src/i18n`), and English lives in the dictionaries `i18n/en/*.ts`. The test `apps/money/test/i18n.test.ts` reports every string that has no translation.

### Register keyboard

| Key | Action |
|---|---|
| last row | new transaction |
| Enter / double-click / Edit | edit the selected transaction; Enter saves |
| Esc | cancel |
| ↑ / ↓ | move the selection |
| Del | delete, after confirmation; deleting a transfer removes both sides |
| + / − in a date | one day forward or back |
| `[Account]` in the category | transfer to that account |
| ▾ in an amount field / Alt+↓ | calculator keypad |
| calendar icon in a date field / Alt+↓ | calendar: arrow keys move by day or week, PgUp/PgDn by month |

## Gmail setup

Reading bills from Gmail needs a Google Cloud project that represents the app. **One person creates it once**: whoever builds the app. Everyone else signs in to their own Gmail with the same client. It is free.

1. **Project.** In the [Google Cloud Console](https://console.cloud.google.com/projectcreate), create a project, for example "Money Assistant".
2. **Gmail API.** Enable the [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com).
3. **Consent screen** ([Google Auth Platform](https://console.cloud.google.com/auth/overview)):
   - **Branding:** set the app name to "Money Assistant" and add your e-mail address. For publishing you also need these pages from this repository:
     - home page: `https://github.com/dankocrnkovic/MoneyAssistant`;
     - privacy policy: `https://github.com/dankocrnkovic/MoneyAssistant/blob/main/PRIVACY.md`;
     - terms: `https://github.com/dankocrnkovic/MoneyAssistant/blob/main/TERMS.md`;
     - authorized domain: `github.com`.

     If Google does not accept `github.com`, turn on GitHub Pages (*Settings → Pages*, branch `main`, folder `/`). It renders the same Markdown files at `https://dankocrnkovic.github.io/MoneyAssistant/` (`PRIVACY.html`, `TERMS.html`), and the authorized domain becomes `dankocrnkovic.github.io`.
   - **Audience:** External.
   - **Data access:** add the scope `https://www.googleapis.com/auth/gmail.readonly`.
4. **Client.** Under [Clients](https://console.cloud.google.com/auth/clients), create a **Desktop app** client and download its JSON. Save it as `apps/money/src-tauri/google-client.json`; `build.rs` builds it into the app. The file is git-ignored and must never be committed. Without it, the Client ID and secret can be entered in Settings.
5. **Publish.** Under Audience, click **Publish app** so the status is **In production**. In Testing, the sign-in expires every 7 days. Verification is not needed for personal use with up to 100 users. Instead, Google shows "Google hasn't verified this app" once at sign-in, and you continue with *Advanced → Go to Money Assistant (unsafe)*.
6. **Gmail label.** Create a label for bills, for example *Bills*. Then add a Gmail filter for each biller that applies the label, and also apply it to existing conversations.
7. **In the app:** go to *Settings → Bills from Gmail → Connect Gmail…*, then add your bill labels.

You can revoke access in the app (*Disconnect Gmail*) or in your [Google account](https://myaccount.google.com/connections).

The full design is in [docs/05-pametni-racuni.md](docs/05-pametni-racuni.md) (in Croatian).

## License

[MIT](LICENSE) © 2026 Danko Crnković.

The app includes third-party components under their own licenses (MIT, Apache 2.0, BSD, ISC, MPL 2.0 and others), listed with their license texts in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The file is installed with the app; `pnpm notices` regenerates it after dependencies change, and the installer build does so automatically.

Money Assistant is an independent project, not affiliated with or endorsed by Microsoft. Microsoft Money is a trademark of Microsoft Corporation. Personal financial data (`*.mny`, `data/`) is git-ignored and is not part of this repository.
