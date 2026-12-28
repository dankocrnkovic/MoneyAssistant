# Money Assistant

A personal finance app for everyday use: a fast keyboard register, recurring bills, a budget and a cash flow forecast. It reads bills from Gmail and Outlook.com and paper bills from photos, shows the payment barcode ready to scan, adds an expense from a photo of a receipt and tracks an investment portfolio. You can start with an empty database or import your history from a Microsoft Money file.

Your data is a local SQLite file on your own device. If you want, one password encrypts it, and your computers and phone stay in sync through your own cloud folder. There is no server and no account with us, and nothing is sent to an AI service unless you turn that on with your own key.

For Windows, macOS, Android, iPhone and iPad. Built with Tauri 2, React, TypeScript and SQLite. The interface is in English and Croatian.

[Privacy policy](PRIVACY.md) · [Terms of use](TERMS.md) · [MIT License](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)

[![Buy me a coffee](docs/assets/buy-me-a-coffee.svg)](https://buymeacoffee.com/dankocrnkovic)

![Home: balances, alerts, cash flow, income and expenses, budget and upcoming items](docs/screenshots/home.png)

*All screenshots show a demo database with made-up data (`pnpm demo:db`).*

## Guides

Step by step, with pictures:

| | |
|---|---|
| **Install** | [Windows](docs/install-windows.md) · [macOS](docs/install-macos.md) · [Android](docs/install-android.md) · [iPhone and iPad](docs/install-ios.md) |
| **Use** | [Bills from Gmail](docs/bills-from-gmail.md) · [Bills from Outlook.com](docs/bills-from-outlook.md) · [Sync through OneDrive or Google Drive](docs/sync.md) |

The app is not signed with a paid certificate and is not in an app store, so each system warns you before the first start. The install guides show what to do.

## Features

### Home

A dashboard for the day: total balance, alerts (overdue items, categories over budget, a balance that will drop below zero), this month's income and expenses, the end-of-month forecast, a cash flow chart with the last 3 months and the next 3, income and expenses for the last 12 months, spending by category against its 6-month average, the budget, upcoming items and recent transactions. Every card opens the screen behind it.

### Accounts and register

![Register of a checking account](docs/screenshots/register.png)

- Fast entry by keyboard, with splits and transfers between accounts. A payee you pick fills in the category, amount and memo from its last transaction.
- Amount fields work as a calculator (`12,50+7,30`, `3*19,99`), and date fields have a calendar.
- The running balance, search by payee, category or memo, and the bill behind a payment one click away (PDF or photo).
- Every account is in the menu, one click away. On a phone, *Transactions* opens your default account, and the account name at the top switches to another one. If only one account is open, it is the default.
- The gear next to an account's name (on a phone, in the list of accounts) changes its name and type, makes it the default, and closes or reopens it. The choice of default account syncs to your other devices.
- Closed accounts stay in their own list, and can be deleted after a confirmation that says what goes with them. Transfers to other accounts stay there as ordinary transactions, so their balances do not change.

### Add a transaction, also from a receipt photo

![New transaction dialog with the receipt photo button](docs/screenshots/add-expense.png)

*Add transaction* on Home or in an account's register opens a short form for an expense, a deposit or a transfer to another of your accounts. Pick or drop a photo of a fiscal receipt from a café, a restaurant or a shop, or of a payment slip, and the form fills itself in:

- the amount and date come from the receipt's QR code, and the shop's name, tax number (OIB) and total from the receipt text, read on the device (Windows OCR, Vision on a Mac, iPhone and iPad, ML Kit on Android);
- from a payment slip (HUB 3A), also one below a letter, the barcode gives the payee, the amount and the description, and the date is today;
- the payee is found by the shop's tax number or name, and remembered for next time;
- the category comes from what you used for that payee before, or from the kind of shop.

On a phone, *Take a photo* opens the camera. You check the form and save. A smaller copy of the photo is kept with the expense and opens from the register; you can remove it at any time. By default the photo is not sent to any service for reading.

**With AI, if you want it.** *Settings → AI receipt reading* sends the photo to OpenAI (model `gpt-6-luna`) with your own API key. It reads every item, picks a category for each and splits the expense when there is more than one. It also suggests a short note of what was bought. The QR code still decides the amount and the date, the split always adds up to the total, and you still confirm the form. Without a connection, credit or a valid key, the receipt is read on your device as usual and the form says why.

1. Create a key at [platform.openai.com/api-keys](https://platform.openai.com/api-keys). The account needs prepaid API credit; a ChatGPT subscription does not include it. A receipt costs about 0.001 USD (an estimate).
2. In *Settings → AI receipt reading*, paste the key and click *Save key*. It goes to the system's secure store and is checked with a short test question. If you use sync and a password, your other devices get the key too, encrypted; otherwise it stays on this one.
3. Tick *Send receipt photos to AI* and confirm what is sent: the photo, your category names and the names of up to 300 payees. You do this on each device separately.

### Upcoming

![Upcoming recurring items, with an overdue one](docs/screenshots/upcoming.png)

Recurring bills and deposits, with overdue items on top and the totals for this month and the next. You can enter, skip or edit them, or change a single occurrence only (date, amount, split). Items set to automatic entry are entered when the database opens.

### Bills: mail, PDFs and photos, with the payment barcode

![Paying a bill: the HUB3 barcode next to the transaction it becomes](docs/screenshots/bill-barcode.png)

- The app reads PDF bills from the Gmail labels and Outlook.com folders you choose (read-only access). You can connect both, up to five accounts of each. Paper bills work too: add a PDF or a phone photo (JPG, PNG, WebP).
- It decodes the Croatian HUB3 (PDF417) payment barcode, also from tilted photos, and reads the due date from the bill text on your device.
- Each bill is matched to its recurring item by IBAN, sender and reference pattern, and to the occurrence nearest its due date. Bills already paid in the register are marked paid.
- When you pay, the barcode is on screen next to the transaction it becomes, ready to scan with a mobile banking app, with every field one click from the clipboard.
- The PDF or photo is saved in the `bills/` folder next to the database and stays with the transaction, so you can open it years later.

The number next to *Bills* counts bills that are not linked yet, and linked ones you have not seen. A bill counts as seen once it has been listed on that screen, on any of your devices.

Mail is connected on a computer. Its bills reach your phone through sync. How to set it up and use it: [Bills from Gmail](docs/bills-from-gmail.md), [Bills from Outlook.com](docs/bills-from-outlook.md).

### Sync between your devices

Each device works on its own copy of the database, also offline, and only the changes travel through a folder in your own cloud. There is no server in between.

- **OneDrive.** Sign in to the same personal Microsoft account on every device, computer or phone. The app uses the folder `Apps/Money Assistant` there, so there is nothing to choose, and the OneDrive program is not needed.
- **Google Drive.** Sign in to the same Google account on every device. The app makes a folder `Money Assistant` there. It can only see files it made itself, not the rest of your Drive, so don't add, move or rename files in that folder.
- **Another folder.** Computers can instead use a folder on disk that another program syncs, for example Dropbox or a NAS (*Advanced* in the same place). A phone cannot use such a folder. The `Money Assistant` folder of the Google Drive program cannot be used this way: sign in instead.
- All devices must use the same cloud and the same account. A device is signed in to one cloud at a time.
- Saved bills and receipt photos sync too. A computer downloads all of them, a phone only the ones you open.
- If you change the same item on two devices, the newer change wins, and Settings shows how many were not applied.

How to turn it on, add a device or move to the other cloud: [Sync between devices](docs/sync.md).

If a computer already syncs `Apps/Money Assistant` through the OneDrive program, it keeps working. *Connect directly to OneDrive* in Settings changes it over; the other devices do not have to change at the same time.

### Password protection

*Settings → Password protection* sets one password that encrypts everything the app stores: the database, new backups, saved bills and receipt photos, and the files in the sync folder.

- **You don't type it every day.** The key is kept in the system's secure store, so the app opens as usual on your own devices. A copy of the database does not open anywhere else without the password. This is not an app lock: whoever can use your unlocked device can open the app.
- **With sync**, first update the app on all devices. Each of them then asks for the password once. You can change or remove it later, and the other devices follow.
- **A lost password cannot be recovered.** Without it, you cannot open the database on a new device or from an encrypted backup. Keep it somewhere safe, such as a password manager.
- Copies made before you set the password stay readable until you delete them.

### Cash flow

![Cash flow: balance history and forecast](docs/screenshots/cash-flow.png)

The actual balance of the accounts you choose, followed by a forecast from recurring items, scheduled transactions and, optionally, an estimate of everyday spending. By default it shows the last 3 months and the next 6; history goes back up to 2 years and the forecast up to 3. A warning threshold marks the days the balance would drop below it, and a monthly table sums inflows, outflows and the ending balance.

### Budget

![Budget: plan against actual for each item](docs/screenshots/budget.png)

Plan against actual for each month, for income and expenses, monthly or yearly amounts. A budget item counts its category and the subcategories that have no item of their own; spending outside every item is shown apart.

### Analytics

![Analytics: expenses by month, compared with the year before](docs/screenshots/analytics.png)

Expenses or income by category or by payee, for the last 30 days, the last 12 months, a calendar year, one month of it or all time, compared with the period before. Drill down from a category to its subcategories, level by level, and to its payees, open a month or a day to see its transactions, and follow trend lines per row.

### Portfolio

![Portfolio: value over time, stocks, funds and savings](docs/screenshots/portfolio.png)

Stocks and funds with prices from Yahoo Finance and ECB exchange rates, and savings accounts with their interest. Buying, selling, deposits and withdrawals move money to or from the cash account you pick. Value over time against what was invested, unrealized and realized gains.

### Import from Microsoft Money

If you have a Microsoft Money file (`.mny`), you can bring its history with you: accounts, transactions, recurring items, the budget and investments. Password-protected files work too. The import creates a new database and only reads the Money file. Balances, recurring items and the budget are then checked against the figures in the original file, and the app tells you if anything differs.

### Private mode

![Home in private mode: balances and income blurred](docs/screenshots/private-mode.png)

For demos and screenshots: *Settings → Privacy* blurs account balances, income and the portfolio everywhere, while spending stays readable.

### And also

- **Categories and payees.** Categories have up to three levels (Car : Fuel : Diesel). Add, rename, move, hide, merge, or delete with transactions moved elsewhere.
- **Backups.** The database is copied to a folder of your choice when the app closes, if anything changed since the last copy, and before every upgrade of its format. The `bills/` folder is not part of these copies.
- **More than one database?** Keep each in its own folder: databases in the same folder share `bills/`.
- **Settings.** Pick the database, keep a list of recent ones, choose the interface language and a light or dark theme, and install updates from GitHub Releases.

The app for Android and iPhone has the same screens in a phone layout; an iPad shows them as on a computer. Money import, connecting Gmail or Outlook.com and backups to a folder are only on computers.

## Privacy

- Your data is stored on your own device, in a SQLite file and a `bills/` folder next to it. It is not uploaded unless you turn on a feature that does so.
- **Sync** (optional) copies the database and the saved bills to your OneDrive or Google Drive, or to another folder you choose. Without a password, anyone with access to that folder can read them.
- **Gmail** (optional) uses the read-only scope `gmail.readonly` and reads only the labels you name. The sign-in token stays in the system's secure store. Bill PDFs are saved in a `bills/` folder next to your database and, if sync is on, in your sync folder.
- **Outlook.com** (optional) uses the read-only permission `Mail.Read` and looks only at mails with attachments in the folders you choose. The sign-in stays on the computer, encrypted with a key in the system's secure store. Bill PDFs are kept in the same way as those from Gmail. PDFs in mail that are not bills are deleted as soon as they are read.
- **Photos of bills and receipts** are read on your device, with the barcode reader in the app and the system's OCR. On Android the OCR is Google's ML Kit, which reads the photo on the phone but sends Google technical data about its use. Bill photos you add, and smaller copies of receipt photos, are saved in the same `bills/` folder.
- **Password** (optional): encrypts all of this, and the keys stay in the system's secure store. A lost password cannot be recovered.
- **AI receipt reading** (optional, off by default) sends receipt photos with the names of your categories and payees to OpenAI, with your own API key, which is kept in the system's secure store. It syncs to your other devices only if a password protects the sync folder.
- **Portfolio prices** go to Yahoo Finance and send only ticker symbols. ECB exchange rates send nothing.
- **Update checks** read the latest release from GitHub and send nothing about you; they can be turned off in Settings.

Details are in the [privacy policy](PRIVACY.md).

## Windows

**To install the app, follow the [Windows guide](docs/install-windows.md).** The rest of this section is for building and releasing it.

### Build the installer yourself

```powershell
pnpm install
pnpm app:installer
```

`scripts/build-installer.ps1` first builds a small Java runtime for the `.mny` import if needed (`tools\mny-export\build-bundle.ps1`). It then builds the app in release mode and writes the installer to `apps\money\src-tauri\target\release\bundle\nsis\Money Assistant_<version>_x64-setup.exe`. It installs for your user only, with no administrator rights, and adds a Start menu shortcut and a clean uninstall. The installer itself is in English or Croatian.

The database is not part of the installation, so uninstalling or upgrading never touches it. To release a new version, bump `version` in `apps/money/src-tauri/tauri.conf.json`.

### Releases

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

**Updates.** The app's updater (Tauri) reads `latest.json` from the latest *published* release and installs only an update signed with the update key. On Android the app reads the same file and hands the APK to the system installer, which checks the APK's own signature (see *Build for Android*). The public half of the update key is `plugins.updater.pubkey` in `tauri.conf.json`. The private key is `%USERPROFILE%\.tauri\money-assistant.key` (no password) and must never be committed. Add its contents as the repository secret `TAURI_SIGNING_PRIVATE_KEY`; the release workflow fails without it. Keep a copy of the key somewhere safe: without it, installed apps cannot be updated anymore. A local `pnpm app:installer` uses the same key file if it exists and otherwise builds without update files.

For the Gmail client to be built in, add the repository secret `GOOGLE_CLIENT_JSON` (*Settings → Secrets and variables → Actions*) with the contents of `google-client.json`. Without it, users enter their own Client ID and secret in Settings. In the same way, `GOOGLE_DRIVE_CLIENT_JSON` holds the contents of `google-drive-client.json` for sync through Google Drive; without it, the apps for computers do not offer Google Drive.

### Code signing

An installer you build on your own computer has no "downloaded from the internet" mark, so SmartScreen does not block it. Signing only matters when you share it with others:

1. Get a code signing certificate. For an individual in the EU this can be Certum Standard Code Signing in the cloud, used with SimplySign Desktop.
2. Install the Windows SDK, which provides `signtool.exe`.
3. Copy `apps/money/src-tauri/tauri.sign.example.json` to `tauri.sign.conf.json` (git-ignored) and fill in the certificate thumbprint.
4. Run `pnpm app:installer -- -Sign`.

## macOS

**To install the app, follow the [macOS guide](docs/install-macos.md).** It needs Apple silicon and macOS 13 or later.

### Build on a Mac

```sh
pnpm install
pwsh tools/mny-export/build-bundle.ps1   # Java runtime for the .mny import (needs JDK 21 and PowerShell)
pnpm app:build --config '{"bundle":{"createUpdaterArtifacts":false}}'
```

Without the update key (see *Releases*) the build must skip the update files, as above. The app and the `.dmg` are written to `apps/money/src-tauri/target/release/bundle/`. Without a Mac, `.github/workflows/macos.yml` does the same on GitHub Actions on every push to the `macos` branch: it runs the Rust tests (including OCR on the made-up receipts in `apps/money/src-tauri/testdata/ocr`, whose text it shows as a notice on the run's page) and keeps the `.dmg` as an artifact for 14 days.

## Android

**To install the app, follow the [Android guide](docs/install-android.md).** It needs Android 7 or later and a 64-bit ARM processor.

### Build for Android

Needs JDK 17 and the Android command-line tools (or Android Studio) with `platform-tools`, `platforms;android-36`, `build-tools;36.0.0` and `ndk;29.0.14206865`. Set `JAVA_HOME`, `ANDROID_HOME` and `NDK_HOME`, and run `rustup target add aarch64-linux-android`.

```powershell
pnpm --filter money tauri android dev                                     # on a phone with USB debugging
pnpm --filter money tauri android build --apk --debug --target aarch64    # a debug APK, for adb install -r
```

- **Release key.** Android installs an update only if it is signed with the same key as the installed app, so the release keystore must never change. Keep it and its password outside the repository, with a backup. GitHub Actions gets it from secrets (see `.github/workflows/release.yml`); a local release build reads `gen/android/keystore.properties` (`storeFile`, `keyAlias`, `password`; git-ignored).
- **Debug and release builds** have different signatures. Changing from one to the other means uninstalling the app, which **deletes the database on the phone**.
- **Test native plugins on a release APK too.** R8 removes classes that ML Kit creates by reflection, unless `proguard-rules.pro` keeps them; a debug APK does not show this.
- **OneDrive sign-in** uses an app registered in Microsoft Entra for personal accounts, with the delegated permissions `Files.ReadWrite` and `offline_access`. Computers use the same registration, which has `http://localhost` under *Mobile and desktop applications*; its id is also in `src/microsoft.rs`. For Android the registration lists the package `hr.money.app` and the signature hash of each signing key. The same hash is in `res/raw/msal_config.json` (debug and release) and `msalSignatureHash` in `app/build.gradle.kts`. A new signing key must be added in all these places.
- **Google Drive sign-in** goes through Google Play services, which recognize the app by its package and signing key. Each signing key needs its own Android client in Google Cloud (see *Google Drive setup*); nothing is written in the code.

## iPhone and iPad

**To install the app, follow the [iPhone and iPad guide](docs/install-ios.md).** It needs iOS or iPadOS 15 or later, and a computer every 7 days.

There is no paid Apple Developer account behind the project, so the app is built unsigned (`tauri ios build --no-sign`), and `.github/workflows/release.yml` attaches it to each release. The Xcode project is not in git: `tauri ios init` makes it for each build.

`.github/workflows/ios.yml` tries the app without a Mac, on every push to the `ios` branch or by hand. It runs the Rust tests in the iOS simulator (with OCR on the made-up receipts), walks through the screens on an iPad and an iPhone with a made-up database (`scripts/ios-selftest.js`), and keeps the screenshots and the `.ipa` as artifacts for 14 days.

- **Frameworks.** Xcode does not know which Apple frameworks the Rust code uses: list each one in `tauri.ios.conf.json`, or the app closes on the device when it needs it.
- **OneDrive sign-in** uses the same registration as Android and computers. It lists the bundle ID `hr.money.assistant` under *iOS / macOS*, with the redirect `msauth.hr.money.assistant://auth`.
- **Google Drive sign-in** needs an iOS client (see *Google Drive setup*).

## Development

Requirements: Node 24, pnpm, Rust (rustup), MSVC Build Tools and WebView2. The `.mny` import also needs Java; `tools/jdk` and `tools/lib` are used in development. For Android see *Build for Android*.

```powershell
pnpm install
pnpm app                        # desktop app (Tauri dev, own identifier hr.money.app.dev)
pnpm --filter money dev         # UI only, in the browser, on data/money.db through the Vite server
pnpm --filter money dev:test    # the same on data/money-test.db, for experiments
pnpm demo:db                    # a demo database with made-up data, data/demo.db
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

### Structure

| Folder | Contents |
|---|---|
| `apps/money` | the Tauri app: React UI in `src`, Rust shell in `src-tauri` |
| `packages/core` | domain logic: amounts in cents, dates, balances, recurring items, budget, HUB3 |
| `packages/db` | SQLite schema, migrations and queries behind a small `Db` interface (Tauri plugin or `node:sqlite`) |
| `packages/import-mny` | Microsoft Money import and its verification against the original file |
| `tools/mny-export` | `.mny` export to raw tables (Java, Jackcess) |
| `docs/` | the user guides, the screenshots, and notes on the data format the import reads (in Croatian) |

### How it works

- **Amounts** are integer cents and dates are ISO text. Writes are atomic: a split, a transfer or a new payee is saved in one SQLite transaction (`db_batch` in `src-tauri/src/batch.rs`).
- **Migrations.** When a database opens, the app first copies it next to itself (`<name>.backup-<time>.db`) and then applies the new schema migrations. Each migration runs in a single transaction.
- **Encryption.** SQLite is built as SQLCipher with LibTomCrypt from a small local copy of `libsqlite3-sys` (`src-tauri/vendor`), so no OpenSSL or Perl is needed. A database without a password stays an ordinary SQLite file. Sync files and saved bills are sealed with XChaCha20-Poly1305 (`src-tauri/src/crypt.rs`); the key for the sync folder is made from the password with Argon2id.
- **Sync.** Triggers record every changed row, and each device writes its changes as files into its own subfolder, so no two devices write the same file. The other devices apply a row when it is newer than theirs (`packages/db/src/sync.ts`).
- **Money import.** A Java exporter (Jackcess) reads the `.mny` file. The Rust command `mny_export` loads its output into a temporary SQLite database of raw tables. The conversion and verification are the same TypeScript code as `pnpm run import-mny`. The installer bundles a small jlink Java runtime (about 43 MB) as the `mny-export` resource.
- **Translation.** UI strings are written in Croatian inside `t()` (`apps/money/src/i18n`), and English lives in the dictionaries `i18n/en/*.ts`. The test `apps/money/test/i18n.test.ts` reports every string that has no translation.

### Register keyboard

| Key | Action |
|---|---|
| last row | new transaction |
| Enter / double-click | open the selected transaction in a window |
| *Edit in the row* button | edit it in the row; Enter saves |
| Esc | cancel |
| ↑ / ↓ | move the selection |
| Del | delete, after confirmation; deleting a transfer removes both sides |
| + / − in a date | one day forward or back |
| `[Account]` in the category | transfer to that account |
| ▾ in an amount field / Alt+↓ | calculator keypad |
| calendar icon in a date field / Alt+↓ | calendar: arrow keys move by day or week, PgUp/PgDn by month |

## Gmail setup

Reading bills from Gmail needs a Google Cloud project that represents the app. Sync through Google Drive uses a separate one (see *Google Drive setup*). **One person creates it once**: whoever builds the app. Everyone else signs in to their own Gmail with the same client. It is free.

1. **Project.** In the [Google Cloud Console](https://console.cloud.google.com/projectcreate), create a project, for example "Money Assistant mail invoices".
2. **Gmail API.** Enable the [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com).
3. **Consent screen** ([Google Auth Platform](https://console.cloud.google.com/auth/overview)):
   - **Branding:** set the app name to "Money Assistant mail invoices" and add your e-mail address. For publishing you also need these pages from the repository (`xxx` is the GitHub account it is on):
     - home page: `https://github.com/xxx/MoneyAssistant`;
     - privacy policy: `https://github.com/xxx/MoneyAssistant/blob/main/PRIVACY.md`;
     - terms: `https://github.com/xxx/MoneyAssistant/blob/main/TERMS.md`;
     - authorized domain: `github.com`.

     If Google does not accept `github.com`, turn on GitHub Pages (*Settings → Pages*, branch `main`, folder `/docs`). The website is then at `https://xxx.github.io/MoneyAssistant/`, with `privacy.html` and `terms.html`. After you change `PRIVACY.md` or `TERMS.md`, run `pnpm site` to copy them there, and the authorized domain becomes `xxx.github.io`.
   - **Audience:** External.
   - **Data access:** add the scope `https://www.googleapis.com/auth/gmail.readonly`.
4. **Client.** Under [Clients](https://console.cloud.google.com/auth/clients), create a **Desktop app** client and download its JSON. Save it as `apps/money/src-tauri/google-client.json`; `build.rs` builds it into the app. The file is git-ignored and must never be committed. Without it, the Client ID and secret can be entered in Settings.
5. **Publish.** Under Audience, click **Publish app** so the status is **In production**. In Testing, the sign-in expires every 7 days. Verification is not needed for personal use with up to 100 users. Instead, Google shows "Google hasn't verified this app" once at sign-in, and you continue with *Advanced → Go to Money Assistant mail invoices (unsafe)*.

Labels, filters and connecting the app are the same for everyone: see [Bills from Gmail](docs/bills-from-gmail.md).

You can revoke access in the app (*Disconnect…* in the menu of the account) or in your [Google account](https://myaccount.google.com/connections).

## Outlook.com setup

Reading bills from Outlook.com needs an app registration in Microsoft Entra. The one used by this app is in `src-tauri/src/microsoft.rs`; its id is not secret. If you publish your own version of the app, make your own. It is free.

It must not be the one for OneDrive (see *Build for Android*). Microsoft's sign-in is good for everything the user has allowed that registration, so with a common one the sync could read mail too.

1. **Registration.** In the [Entra admin center](https://entra.microsoft.com) open *App registrations → New registration*. Set a name that users will see, for example "Money Assistant mail", and choose **Personal accounts only**.
2. **Redirect address.** Under *Authentication* add the platform **Mobile and desktop applications** with the address `http://localhost`, without a port.
3. **Permissions.** Under *API permissions* add the delegated Microsoft Graph permissions `Mail.Read`, `offline_access`, `openid` and `profile`. Admin consent is not needed.
4. **Pages.** Under *Branding & properties* add the addresses of the home page, the terms and the privacy policy, as for Gmail.
5. **Id.** Put the *Application (client) ID* in `OUTLOOK` in `src-tauri/src/microsoft.rs`. No secret is needed.

How to use it: [Bills from Outlook.com](docs/bills-from-outlook.md).

## Google Drive setup

Sync through Google Drive needs its own Google Cloud project. It must not be the Gmail one: disconnecting Gmail withdraws the user's consent for the whole project, which would also sign every device out of sync. Again, whoever builds the app creates it once.

1. **Project.** [Create a project](https://console.cloud.google.com/projectcreate), for example "Money Assistant sync", and enable the [Google Drive API](https://console.cloud.google.com/apis/library/drive.googleapis.com) in it.
2. **Consent screen**, as for Gmail: external, with the scope `https://www.googleapis.com/auth/drive.file`. It covers only files the app made and is not a sensitive scope. Click **Publish app**, otherwise the sign-in expires every 7 days.
3. **Desktop client.** Create a **Desktop app** client and save its JSON as `apps/money/src-tauri/google-drive-client.json` (git-ignored, never commit it). `build.rs` builds it into the app. Without the file, the app for computers does not offer Google Drive.
4. **Android clients.** Create one **Android** client for each signing key, with the package `hr.money.app` and the key's SHA-1 (`keytool -list -v -keystore <file>`): one for the release key and one for the debug key of each developer. They need no file.
5. **iOS client.** Create an **iOS** client with the bundle ID `hr.money.assistant`. It has no secret: put its id, without `.apps.googleusercontent.com`, in `ios_client!` in `apps/money/src-tauri/src/google.rs`. While that is empty, the app for iPhone and iPad does not offer Google Drive.

All these clients must be in the same project, because Google shows an app's files only to clients of the project that made them.

## License

[MIT](LICENSE) © 2026 Danko Crnković.

The app includes third-party components under their own licenses (MIT, Apache 2.0, BSD, ISC, MPL 2.0 and others), listed with their license texts in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). The file is installed with the app; `pnpm notices` regenerates it after dependencies change, and the installer build does so automatically.

Money Assistant is an independent project, not affiliated with or endorsed by Microsoft. Microsoft Money is a trademark of Microsoft Corporation. Personal financial data (`*.mny`, `data/`) is git-ignored and is not part of this repository.
