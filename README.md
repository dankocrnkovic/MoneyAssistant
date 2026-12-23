# Money Assistant

A personal finance desktop app built as a replacement for **Microsoft Money Plus Sunset**. It imports a Money `.mny` file with its whole history and keeps the parts of Money that matter day to day: a fast keyboard register, recurring bills, a budget and a cash flow forecast. On top of that it reads bills from Gmail and paper bills from photos, shows the payment barcode ready to scan, adds an expense from a photo of a receipt and tracks an investment portfolio.

Your data is one local SQLite file on your computer. There is no server and no account, and nothing is sent to an AI service unless you turn that on with your own key.

Windows desktop first, Android later. Built with Tauri 2, React, TypeScript and SQLite. The interface is in English and Croatian.

[Privacy policy](PRIVACY.md) · [Terms of use](TERMS.md) · [MIT License](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)

![Home: balances, alerts, cash flow, income and expenses, budget and upcoming items](docs/screenshots/home.png)

*All screenshots show a demo database with made-up data (`pnpm demo:db`).*

## Features

### Home

A dashboard for the day: total balance, alerts (overdue items, categories over budget, a balance that will drop below zero), this month's income and expenses, the end-of-month forecast, a cash flow chart with the last 3 months and the next 3, income and expenses for the last 12 months, spending by category against its 6-month average, the budget, upcoming items and recent transactions. Every card opens the screen behind it.

### Accounts and register

![Register of a checking account](docs/screenshots/register.png)

- Fast entry by keyboard, with splits and transfers between accounts. A payee you pick fills in the category, amount and memo from its last transaction.
- Amount fields work as a Money-style calculator (`12,50+7,30`, `3*19,99`), and date fields have a calendar.
- The running balance, search by payee, category or memo, and the bill behind a payment one click away (PDF or photo).
- Closed accounts stay in their own list, and can be deleted after a confirmation that says what goes with them. Transfers to other accounts stay there as ordinary transactions, so their balances do not change.

### Add an expense from a receipt photo

![New expense dialog with the receipt photo button](docs/screenshots/add-expense.png)

*Add expense* on Home or in an account's register opens a short form for a single expense: account, amount, date, payee, category and memo. Pick or drop a photo of a fiscal receipt from a café, a restaurant or a shop, and the form fills itself in:

- the amount and date come from the receipt's QR code, and the shop's name, tax number (OIB) and total from the receipt text, read by the offline OCR built into Windows;
- the payee is found by the shop's tax number or name, and remembered for next time;
- the category comes from what you used for that payee before, or from the kind of shop.

You check the form and save. Nothing is sent anywhere; by default there is no AI and no cloud service involved.

**With AI, if you want it.** *Settings → AI receipt reading* sends the photo to OpenAI (model `gpt-6-luna`) with your own API key. It reads every item, picks a category for each and splits the expense when there is more than one. It also suggests a short note of what was bought. The QR code still decides the amount and the date, the split always adds up to the total, and you still confirm the form. Without a connection, credit or a valid key, the receipt is read on your device as usual and the form says why.

1. Create a key at [platform.openai.com/api-keys](https://platform.openai.com/api-keys). The account needs prepaid API credit; a ChatGPT subscription does not include it. A receipt costs about 0.001 USD (an estimate).
2. In *Settings → AI receipt reading*, paste the key and click *Save key*. It goes to the system's secure store and is checked with a short test question.
3. Tick *Send receipt photos to AI* and confirm what is sent: the photo, your category names and the names of up to 300 payees.

The design is in [docs/10-ai-api.md](docs/10-ai-api.md) (in Croatian).

### Upcoming

![Upcoming recurring items, with an overdue one](docs/screenshots/upcoming.png)

Recurring bills and deposits, with overdue items on top and the totals for this month and the next. You can enter, skip or edit them, or change a single occurrence only (date, amount, split). Items set to automatic entry are entered when the database opens.

### Bills: Gmail, PDFs and photos, with the payment barcode

![Paying a bill: the HUB3 barcode next to the transaction it becomes](docs/screenshots/bill-barcode.png)

- The app reads PDF bills from the Gmail labels you choose (read-only access). Paper bills work too: add a PDF or a phone photo (JPG, PNG, WebP).
- It decodes the Croatian HUB3 (PDF417) payment barcode, also from tilted photos, and reads the due date from the bill text with the offline Windows OCR.
- Each bill is matched to its recurring item by IBAN, sender and reference pattern, and to the occurrence nearest its due date. Bills already paid in the register are marked paid.
- When you pay, the barcode is on screen next to the transaction it becomes, ready to scan with a mobile banking app, with every field one click from the clipboard.

### Cash flow

![Cash flow: balance history and forecast](docs/screenshots/cash-flow.png)

The actual balance of the accounts you choose, followed by a forecast from recurring items, scheduled transactions and, optionally, an estimate of everyday spending. By default it shows the last 3 months and the next 6; history goes back up to 2 years and the forecast up to 3. A warning threshold marks the days the balance would drop below it, and a monthly table sums inflows, outflows and the ending balance.

### Budget

![Budget: plan against actual for each item](docs/screenshots/budget.png)

Plan against actual for each month, for income and expenses, monthly or yearly amounts. A budget item counts its category and the subcategories that have no item of their own; spending outside every item is shown apart.

### Analytics

![Analytics: expenses by month, compared with the year before](docs/screenshots/analytics.png)

Expenses or income by category or by payee, for the last 12 months, a calendar year or all time, compared with the period before. Drill down from a category to its subcategories and payees, open a month to see its transactions, and follow trend lines per row.

### Portfolio

![Portfolio: value over time, stocks, funds and savings](docs/screenshots/portfolio.png)

Stocks and funds with prices from Yahoo Finance and ECB exchange rates, and savings accounts with their interest. Buying, selling, deposits and withdrawals move money to or from the cash account you pick. Value over time against what was invested, unrealized and realized gains.

### Private mode

![Home in private mode: balances and income blurred](docs/screenshots/private-mode.png)

For demos and screenshots: *Settings → Privacy* blurs account balances, income and the portfolio everywhere, while spending stays readable.

### And also

- **Categories and payees.** Add, rename, move, hide, merge, or delete with transactions moved elsewhere.
- **Microsoft Money import.** Reads a `.mny` file, including password-protected ones, into a new database. Balances, recurring items and the budget are then checked against Money's own figures.
- **Password protection.** One password encrypts the database, its backups, saved bills and sync files (SQLCipher). The app still opens without typing it on your own devices; a copied file does not open anywhere else.
- **Bills and receipts on every device.** Bill PDFs and receipt photos are saved with their transactions and, with sync on, open on your other devices too.
- **Settings.** Pick the database, keep a list of recent ones, back up to a folder of your choice when the app closes, choose the interface language, and install updates from GitHub Releases.

## Privacy

- All data is stored in a SQLite file that you choose. Nothing is uploaded unless you turn on a feature that does so.
- **Gmail** (optional) uses the read-only scope `gmail.readonly` and reads only the labels you name. The sign-in token stays in Windows Credential Manager. Bill PDFs are saved in a `bills/` folder next to your database and, if sync is on, in your sync folder.
- **Photos of bills and receipts** are read on your computer, with the barcode reader in the app and the OCR built into Windows. Bill photos you add, and smaller copies of receipt photos, are saved in the same `bills/` folder.
- **Password** (optional): encrypts all of this, and the keys stay in the system's secure store. A lost password cannot be recovered.
- **AI receipt reading** (optional, off by default) sends receipt photos with the names of your categories and payees to OpenAI, with your own API key, which stays in the system's secure store.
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

`scripts/build-installer.ps1` first builds a small Java runtime for the `.mny` import if needed (`tools\mny-export\build-bundle.ps1`). It then builds the app in release mode and writes the installer to `apps\money\src-tauri\target\release\bundle\nsis\Money Assistant_<version>_x64-setup.exe`. It installs for your user only, with no administrator rights, and adds a Start menu shortcut and a clean uninstall. The installer itself is in English or Croatian.

The database is not part of the installation, so uninstalling or upgrading never touches it. To release a new version, bump `version` in `apps/money/src-tauri/tauri.conf.json`.

### Releases

`.github/workflows/release.yml` builds the Windows installer and the macOS app on GitHub Actions, side by side (a Windows and a macOS runner). Each build makes the Java runtime for the `.mny` import (libraries from Maven Central, checked by SHA-256 in `tools/mny-export/fetch-libs.ps1`). A last job attaches the files to a **draft** release:

- Windows: `MoneyAssistant_<version>_x64-setup.exe`, for the first install and for updates;
- macOS: `MoneyAssistant_<version>_aarch64.dmg` for the first install, and `MoneyAssistant_<version>_aarch64.app.tar.gz` for updates;
- `latest.json` with both platforms and the update signatures (so no `.sig` files are attached).

The Windows build is required. If only the macOS build fails, the release goes out for Windows alone, with a warning on the run. To release:

1. bump `version` in `apps/money/src-tauri/tauri.conf.json` and commit;
2. push a matching tag: `git tag v0.2.0` and `git push origin v0.2.0` (or run *Release* by hand in the Actions tab; with *draft* unticked it is a trial run that keeps the files as an artifact and touches no release);
3. when the workflow finishes, open the draft under Releases, check it and click *Publish release*.

**Updates.** The app's updater (Tauri) reads `latest.json` from the latest *published* release and installs only an update signed with the update key (on both systems); its public half is `plugins.updater.pubkey` in `tauri.conf.json`. The private key is `%USERPROFILE%\.tauri\money-assistant.key` (no password) and must never be committed. Add its contents as the repository secret `TAURI_SIGNING_PRIVATE_KEY`; the release workflow fails without it. Keep a copy of the key somewhere safe: without it, installed apps cannot be updated anymore. A local `pnpm app:installer` uses the same key file if it exists and otherwise builds without update files.

For the Gmail client to be built in, add the repository secret `GOOGLE_CLIENT_JSON` (*Settings → Secrets and variables → Actions*) with the contents of `google-client.json`. Without it, users enter their own Client ID and secret in Settings.

### Code signing

An installer you build on your own computer has no "downloaded from the internet" mark, so SmartScreen does not block it. Signing only matters when you share it with others:

1. Get a code signing certificate. For an individual in the EU this can be Certum Standard Code Signing in the cloud, used with SimplySign Desktop.
2. Install the Windows SDK, which provides `signtool.exe`.
3. Copy `apps/money/src-tauri/tauri.sign.example.json` to `tauri.sign.conf.json` (git-ignored) and fill in the certificate thumbprint.
4. Run `pnpm app:installer -- -Sign`.

## Install (macOS)

For Macs with Apple silicon (M1 or later), macOS 13 or later. Download `MoneyAssistant_<version>_aarch64.dmg` from [Releases](https://github.com/dankocrnkovic/MoneyAssistant/releases). (Until a release has it, a test build comes from the *macOS* workflow: *Actions → macOS →* the latest run *→ Artifacts*, a zip with the `.dmg` inside; downloading it needs a GitHub sign-in.) Plan and status: [docs/08-macos.md](docs/08-macos.md) (in Croatian).

1. Open `MoneyAssistant_<version>_aarch64.dmg` and drag *Money Assistant* onto *Applications*.
2. Start it from *Applications* (Launchpad or Spotlight), not from the `.dmg`: updates replace the app in place.
3. The app is not signed by an Apple developer account, so the first start is blocked with a message that Apple cannot check it. Open *System Settings → Privacy & Security*, scroll to *Security*, click **Open Anyway** (shown for about an hour after the attempt) and confirm with your password. This is needed only once. Control-click *→ Open* no longer does this since macOS 15.

   Or, in Terminal: `xattr -dr com.apple.quarantine "/Applications/Money Assistant.app"`

Later versions install from the app, as on Windows: *Settings → Updates*. The Gmail token is kept in the Keychain; after an update macOS may ask once more to allow Money Assistant to use it (*Always Allow*). Text from photos of bills and receipts comes from Apple's Vision, which has no Croatian: amounts and dates read well, but š and đ are often read without the mark.

### Build on a Mac

```sh
pnpm install
pwsh tools/mny-export/build-bundle.ps1   # Java runtime for the .mny import (needs JDK 21 and PowerShell)
pnpm app:build --config '{"bundle":{"createUpdaterArtifacts":false}}'
```

Without the update key (see *Releases*) the build must skip the update files, as above. The app and the `.dmg` are written to `apps/money/src-tauri/target/release/bundle/`. Without a Mac, `.github/workflows/macos.yml` does the same on GitHub Actions on every push to the `macos` branch: it runs the Rust tests (including OCR on the made-up receipts in `apps/money/src-tauri/testdata/ocr`, whose text it shows as a notice on the run's page) and keeps the `.dmg` as an artifact for 14 days.

## Development

Requirements: Node 24, pnpm, Rust (rustup), MSVC Build Tools and WebView2. The `.mny` import also needs Java; `tools/jdk` and `tools/lib` are used in development. Android will need Android Studio with the SDK and NDK.

```powershell
pnpm install
pnpm app                        # desktop app (Tauri dev, own identifier hr.money.app.dev)
pnpm --filter money dev         # UI only, in the browser, on data/money.db through the Vite server
pnpm --filter money dev:test    # the same on data/money-test.db, for experiments
pnpm demo:db                    # a demo database with made-up data, data/demo.db
pnpm --filter money dev:demo    # the UI on the demo database, http://localhost:1440 (AI answers are made up)
pnpm screenshots                # the README screenshots from the demo (needs dev:demo running)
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
- **Encryption.** SQLite is built as SQLCipher with LibTomCrypt from a small local copy of `libsqlite3-sys` (`src-tauri/vendor`), so no OpenSSL or Perl is needed. A database without a password stays an ordinary SQLite file. The design is in [docs/09-zastita-lozinkom.md](docs/09-zastita-lozinkom.md) (in Croatian).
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
   - **Branding:** set the app name to "Money Assistant" and add your e-mail address. For publishing you also need these pages from the repository (`xxx` is the GitHub account it is on):
     - home page: `https://github.com/xxx/MoneyAssistant`;
     - privacy policy: `https://github.com/xxx/MoneyAssistant/blob/main/PRIVACY.md`;
     - terms: `https://github.com/xxx/MoneyAssistant/blob/main/TERMS.md`;
     - authorized domain: `github.com`.

     If Google does not accept `github.com`, turn on GitHub Pages (*Settings → Pages*, branch `main`, folder `/`). It renders the same Markdown files at `https://xxx.github.io/MoneyAssistant/` (`PRIVACY.html`, `TERMS.html`), and the authorized domain becomes `xxx.github.io`.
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
