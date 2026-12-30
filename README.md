# Money Assistant

A personal finance app for everyday use: a fast keyboard register, recurring bills, a budget and a cash flow forecast. It reads bills from Gmail and Outlook.com and paper bills from photos, shows the payment barcode ready to scan, adds an expense from a photo of a receipt and tracks an investment portfolio. You can start with an empty database or import your history from a Microsoft Money file.

Your data is a local SQLite file on your own device. If you want, one password encrypts it, and your computers and phone stay in sync through your own cloud folder. There is no server and no account with us, and nothing is sent to an AI service unless you turn that on with your own key.

For Windows, macOS, Android, iPhone and iPad. The interface is in English and Croatian.

[Privacy policy](PRIVACY.md) · [Terms of use](TERMS.md) · [MIT License](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)

[![Buy me a coffee](docs/assets/buy-me-a-coffee.svg)](https://buymeacoffee.com/dankocrnkovic)

![Home: balances, alerts, cash flow, income and expenses, budget and upcoming items](docs/screenshots/home.png)

*All screenshots show made-up data.*

## Install

Follow the guide for your device, step by step with pictures. It also takes you to the download.

| Guide | What you need |
|---|---|
| [Windows](docs/install-windows.md) | Windows 10 or 11, 64-bit |
| [macOS](docs/install-macos.md) | macOS 13 or later, Apple silicon |
| [Android](docs/install-android.md) | Android 7 or later, 64-bit ARM processor |
| [iPhone and iPad](docs/install-ios.md) | iOS or iPadOS 15 or later, and a computer every 7 days |

The app is not signed with a paid certificate and is not in an app store, so each system warns you before the first start. The guides show what to do.

## Guides

- [Bills from Gmail](docs/bills-from-gmail.md)
- [Bills from Outlook.com](docs/bills-from-outlook.md)
- [Import a bank statement](docs/import-statement.md)
- [Sync through OneDrive or Google Drive](docs/sync.md)

## Features

### Home

A dashboard for the day: total balance, alerts (overdue items, categories over budget, a balance that will drop below zero), this month's income and expenses, the end-of-month forecast, a cash flow chart with the last 3 months and the next 3, income and expenses for the last 12 months, spending by category against its 6-month average, the budget, upcoming items and recent transactions. Every card opens the screen behind it.

### Accounts and register

![Register of a checking account](docs/screenshots/register.png)

- Fast entry by keyboard (a date can be typed as digits only: `1208` is 12 August), with splits and transfers between accounts. A payee you pick fills in the category, amount and memo from its last transaction.
- Amount fields work as a calculator (`12,50+7,30`, `3*19,99`), and date fields have a calendar.
- The running balance, search by payee, category or memo, and the bill behind a payment one click away (PDF or photo).
- Every account is in the menu, one click away. On a phone, *Transactions* opens your default account, and the account name at the top switches to another one. If only one account is open, it is the default.
- The gear next to an account's name (on a phone, in the list of accounts) changes its name and type, makes it the default, and closes or reopens it. The choice of default account syncs to your other devices.
- Closed accounts stay in their own list, and can be deleted after a confirmation that says what goes with them. Transfers to other accounts stay there as ordinary transactions, so their balances do not change.

All keys are listed under [Keyboard in the register](#keyboard-in-the-register).

### Add a transaction, also from a receipt photo

![New transaction dialog with the receipt photo button](docs/screenshots/add-expense.png)

*Add transaction* on Home or in an account's register opens a short form for an expense, a deposit or a transfer to another of your accounts. Pick or drop a photo of a fiscal receipt from a café, a restaurant or a shop, or of a payment slip, and the form fills itself in:

- the amount and date come from the receipt's QR code, and the shop's name, tax number (OIB) and total from the receipt text, read on the device (Windows OCR, Vision on a Mac, iPhone and iPad, ML Kit on Android);
- from a payment slip (HUB 3A), also one below a letter, the barcode gives the payee, the amount and the description, and the date is today;
- the payee is found by the shop's tax number or name, and remembered for next time;
- the category comes from what you used for that payee before, or from the kind of shop.

On a phone, *Take a photo* opens the camera. You check the form and save. A smaller copy of the photo is kept with the expense and opens from the register; you can remove it at any time. By default the photo is not sent to any service for reading.

**With AI, if you want it.** *Settings → AI receipt reading* sends the photo to OpenAI or Anthropic (Claude), whichever you choose, with your own API key. It reads every item, picks a category for each and splits the expense when there is more than one. It also suggests a short note of what was bought. The QR code still decides the amount and the date, the split always adds up to the total, and you still confirm the form. Without a connection, credit or a valid key, the receipt is read on your device as usual and the form says why.

1. Create a key at [platform.openai.com/api-keys](https://platform.openai.com/api-keys) or [platform.claude.com/keys/api-keys](https://platform.claude.com/keys/api-keys) (for one workspace). The account needs API credit. A ChatGPT or Claude Pro subscription does not include it; Claude Max, Ultra and Team come with monthly API credit that you have to claim first.
2. In *Settings → AI receipt reading*, choose the provider, paste the key and click *Save key*. It goes to the system's secure store and is checked with a short test question. If you use sync and a password, your other devices get the key too, encrypted; otherwise it stays on this one.
3. Tick *Send receipt photos to AI* and confirm what is sent: the photo, your category names and the names of up to 300 payees. You do this on each device separately.

You can leave the model and the thinking effort on *Recommended*: a receipt then costs about 0.001 to 0.002 USD (an estimate). Or choose another model from the provider's current list; next to it is about what a receipt costs with it. The choice applies on all your synced devices. If an answer takes too long, *Go on without AI* uses the reading on your device.

### Import a bank statement

*Import statement…* in an account's register reads the statement of that account and enters what is missing. On a phone it is in *New transaction*. It reads the statements of Revolut (CSV), Zagrebačka banka (XLS) and PBZ (XLS), and tells by itself which bank a file is from.

- Payments you have entered already are recognized and skipped, and the same file can be imported again without duplicates. Where the app is not sure, it asks.
- A payment that belongs to an upcoming item is entered as that item, and a linked bill is marked paid.
- New payments get a payee and a category from what you chose before, from your history or from the kind of shop. You can change them, split them, or do it for several at once. What you choose is remembered for the next statement.
- Purchases rounded up into savings become one transfer a month to the account you pick.
- The balance on the statement is compared with the account, and a difference is explained.
- An import can be undone as a whole, also later. The file is not copied or sent anywhere.

Step by step: [Import a bank statement](docs/import-statement.md).

### Upcoming

![Upcoming recurring items, with an overdue one](docs/screenshots/upcoming.png)

Recurring bills, deposits and transfers between your accounts, with overdue items on top and the totals for this month and the next. You can enter, skip or edit them, or change a single occurrence only (date, amount, split). Items set to automatic entry are entered when the database opens.

### Bills: mail, PDFs and photos, with the payment barcode

![Paying a bill: the HUB3 barcode next to the transaction it becomes](docs/screenshots/bill-barcode.png)

- The app reads PDF bills from the Gmail labels and Outlook.com folders you choose (read-only access). You can connect both, up to five accounts of each. Paper bills work too: add a PDF or a phone photo (JPG, PNG, WebP).
- It decodes the Croatian HUB3 (PDF417) payment barcode, also from tilted photos, and reads the due date from the bill text on your device.
- Each bill is matched to its recurring item by IBAN, sender and reference pattern, and to the occurrence nearest its due date. Bills already paid in the register are marked paid.
- When you pay, the barcode is on screen next to the transaction it becomes, ready to scan with a mobile banking app, with every field one click from the clipboard.
- The PDF or photo is saved in the `bills/` folder next to the database and stays with the transaction, so you can open it years later.

The number next to *Bills* counts bills that are not linked yet, and linked ones you have not seen. A bill counts as seen once it has been listed on that screen, on any of your devices.

Gmail can be connected on any device, Outlook.com on a computer. With sync, the bills reach your other devices. How to set it up and use it: [Bills from Gmail](docs/bills-from-gmail.md), [Bills from Outlook.com](docs/bills-from-outlook.md).

### Sync between your devices

Each device works on its own copy of the database, also offline, and only the changes travel through a folder in your own cloud. There is no server in between.

- **OneDrive.** Sign in to the same personal Microsoft account on every device, computer or phone. The app uses the folder `Apps/Money Assistant` there, so there is nothing to choose, and the OneDrive program is not needed. It can reach only that folder, not the rest of your OneDrive.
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

The app for Android and iPhone has the same screens in a phone layout; an iPad shows them as on a computer. Money import, connecting Outlook.com and backups to a folder are only on computers.

## Keyboard in the register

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

## Privacy

- Your data is stored on your own device, in a SQLite file and a `bills/` folder next to it. It is not uploaded unless you turn on a feature that does so.
- **Sync** (optional) copies the database and the saved bills to your OneDrive or Google Drive, or to another folder you choose. The app can reach only its own folder in OneDrive (`Files.ReadWrite.AppFolder`) and only the files it made in Google Drive (`drive.file`). Without a password, anyone with access to that folder can read them.
- **Gmail** (optional) uses the read-only scope `gmail.readonly` and reads only the labels you name. The sign-in token stays in the system's secure store; on Android, Google Play services keep it. Bill PDFs are saved in a `bills/` folder next to your database and, if sync is on, in your sync folder.
- **Outlook.com** (optional) uses the read-only permission `Mail.Read` and looks only at mails with attachments in the folders you choose. The sign-in stays on the computer, encrypted with a key in the system's secure store. Bill PDFs are kept in the same way as those from Gmail. PDFs in mail that are not bills are deleted as soon as they are read.
- **Photos of bills and receipts** are read on your device, with the barcode reader in the app and the system's OCR. On Android the OCR is Google's ML Kit, which reads the photo on the phone but sends Google technical data about its use. Bill photos you add, and smaller copies of receipt photos, are saved in the same `bills/` folder.
- **Password** (optional): encrypts all of this, and the keys stay in the system's secure store. A lost password cannot be recovered.
- **AI receipt reading** (optional, off by default) sends receipt photos with the names of your categories and payees to OpenAI or Anthropic, with your own API key, which is kept in the system's secure store. It syncs to your other devices only if a password protects the sync folder.
- **Portfolio prices** go to Yahoo Finance and send only ticker symbols. ECB exchange rates send nothing.
- **Update checks** read the latest release from GitHub and send nothing about you; they can be turned off in Settings.

Details are in the [privacy policy](PRIVACY.md). To report a security problem, see [SECURITY.md](SECURITY.md).

## Build it yourself

How to build, release and set up the app from source is in [Development](docs/development.md).

## License

[MIT](LICENSE) © 2026 Danko Crnković.

The app includes third-party components under their own licenses (MIT, Apache 2.0, BSD, ISC, MPL 2.0 and others), listed with their license texts in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Money Assistant is an independent project, not affiliated with or endorsed by Microsoft. Microsoft Money is a trademark of Microsoft Corporation.
