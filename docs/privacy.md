---
title: Privacy policy
---
<!-- Made from PRIVACY.md by "pnpm site". Change that file, not this one. -->

# Privacy policy

**Money Assistant** · Effective 29 December 2026

> **In short:** Money Assistant runs on your computer, phone or tablet and keeps your data there. The developer does not collect, receive or store any of your data. The app has no servers, no accounts, no analytics of its own and no advertising. A few optional features contact other services directly; they are listed below, and reading receipts with AI is off until you turn it on.

## Who we are

Money Assistant is a free, open-source personal finance app by Danko Crnković, published under the [MIT License](https://github.com/dankocrnkovic/MoneyAssistant/blob/main/LICENSE). Its source code is public at [github.com/dankocrnkovic/MoneyAssistant](https://github.com/dankocrnkovic/MoneyAssistant), so you can check everything this policy describes.

## Data stored on your device

- **Your database:** accounts, transactions, categories, payees, recurring items, budget, portfolio and bills. It is a SQLite file in a location you choose, or on Android, iPhone and iPad in the app's private folder. It is encrypted if you set a password (see below); otherwise anyone who gets a copy can read it, so keep it somewhere safe. On iPhone and iPad, the backups that the device itself makes (to iCloud or to a computer) can contain it.
- **Backups:** copies of the database are saved to a folder you choose. This happens only if you turn on backups in Settings, and the app makes a copy before upgrading a database.
- **Settings:** the open and recent databases, the backup folder, the sync folder, the addresses of the connected Gmail and Outlook.com accounts with their chosen labels and folders, and the interface language, stored in the app's local storage on your device, with a copy in `prefs.json` in the app's settings folder (on Windows `%APPDATA%\hr.money.app`).
- **Bills and receipt photos:** PDF and picture files saved in a `bills` folder next to your database.

None of this is sent to the developer. If you turn on sync, copies go to the folder you choose, as described below. To delete it, delete the database file, its `bills` folder, any backups and the app's settings folder.

## Password protection (optional)

In *Settings → Password protection* you can set one password. From then on the app encrypts:

- the database, and the backups made after that;
- the saved bills and receipt photos;
- the files it writes to the sync folder. What stays visible there is the number, size and time of the files and random identifiers of your devices.

The password itself is not stored or sent anywhere. The keys made from it are kept in the secure store of your system, so the app opens on that device without asking: Windows Credential Manager, the keychain on a Mac, iPhone or iPad, or on Android a file encrypted with a key in the Android Keystore. Anyone who can use your unlocked device can therefore still open the app. If you lose the password and every device that has the key, nobody, including the developer, can recover the data.

Copies made before you set the password are not changed or deleted by this step and stay readable. So may earlier versions and deleted files that your cloud provider keeps for a while.

*Open in another program* writes a readable temporary copy of the bill, which the app deletes when it closes or starts again.

## Gmail (optional)

If you choose to connect Gmail, Money Assistant asks Google for one permission: `https://www.googleapis.com/auth/gmail.readonly`, which allows reading mail but not sending, changing or deleting it.

The app uses that access only to find bills you receive by e-mail:

- It reads the **names of your Gmail labels**, so that you can choose the ones that hold your bills.
- In those labels only, it looks for **messages with PDF attachments**. From each one it reads the sender, the subject, the date received and the PDF attachments. It does not read other mail.
- On your device, it reads the payment details in each PDF: the payee, amount, IBAN, payment reference, due date and payment barcode. It saves the PDF next to your local database and those details in it, and links the bill to a recurring item. A PDF that turns out not to be a bill is deleted from your device right after it is read; one that cannot be read stays in the `bills` folder.

The app connects directly from your device to Google (`oauth2.googleapis.com` and `gmail.googleapis.com`). No other server is involved in reading your mail. If you turn on sync, the saved PDFs and their details are also copied to the sync folder you chose, so that you can open them on your other devices. If one check does not reach all mails, the app keeps the identifiers of those it has looked at on your device until it finishes. The sign-in token is stored in the secure store of your system (Windows Credential Manager, or the keychain on a Mac, iPhone or iPad). On Android Google Play services keep it, and the app remembers only the e-mail address. The token is never saved in the database or sent anywhere else.

Sync through Google Drive has a sign-in of its own. The one for Gmail cannot reach your files, and the one for Google Drive cannot reach your mail.

**Limited Use.** Money Assistant's use and transfer of information received from Google APIs adheres to the [Google API Services User Data Policy](https://developers.google.com/terms/api-services-user-data-policy), including the Limited Use requirements. In particular, your Gmail data:

- is used only to show your bills and their payment details to you in the app;
- is not transferred to anyone, except to your own sync folder if you turn on sync, and is never sold;
- is never used for advertising, never read by people, and never used to train AI or machine learning models.

You can disconnect Gmail at any time in the app (*Settings → Bills from mail*, *Disconnect…* in the menu of the account). This makes this device forget the sign-in; your other devices stay connected. To remove the app's access on all devices, use your [Google account](https://myaccount.google.com/connections); that also ends the access for sync through Google Drive. Bills already saved stay in your database until you delete them.

## Outlook.com (optional)

If you choose to connect Outlook.com, you sign in with your personal Microsoft account and Money Assistant asks Microsoft for the permission `Mail.Read`, which allows reading mail but not sending, changing or deleting it. It also asks to stay signed in (`offline_access`) and for the name of the account (`openid`, `profile`), to show you which one is connected.

The app uses that access only to find bills you receive by e-mail:

- It reads the **names of your mail folders**, so that you can choose the ones that hold your bills.
- In those folders only, it looks at **messages with attachments**. It reads their sender, subject, date received and the names, types and sizes of the attachments, and downloads only PDF attachments. It does not read the text of your mail, or mail in other folders.
- On your computer, it reads the payment details in each PDF and saves them and the PDF in the same way as for Gmail. A PDF that turns out not to be a bill is deleted from your computer right after it is read; one that cannot be read stays in the `bills` folder.

The app connects directly from your computer to Microsoft (`login.microsoftonline.com` and `graph.microsoft.com`). No other server is involved in reading your mail. If you turn on sync, the saved bills and their details are also copied to the sync folder you chose. If one check does not reach all mails, the app keeps the identifiers of those it has looked at on your computer until it finishes. The sign-in is kept on your computer in a file encrypted with a key in the system's secure store (Windows Credential Manager or the macOS keychain). It is never saved in the database or sent anywhere else. It is separate from the sign-in for OneDrive: neither can be used for the other.

Your Outlook.com data is used only to show your bills and their payment details to you in the app. It is not transferred to anyone, except to your own sync folder if you turn on sync. It is never sold, never used for advertising, never read by people, and never used to train AI or machine learning models.

You can disconnect Outlook.com at any time in the app (*Settings → Bills from mail*, *Disconnect…* in the menu of the account). This deletes the sign-in from your computer. To withdraw the permission at Microsoft as well, remove *Money Assistant mail invoices* in your [Microsoft account](https://account.live.com/consent/Manage). Bills already saved stay in your database until you delete them.

## Bills you add yourself (PDFs and photos)

You can add bills by hand: PDF files, or photos of paper bills (JPG, PNG, WebP). They are read entirely on your device. The payment barcode is read inside the app. The text of a photo, such as the due date, is read with text recognition that works offline: Windows OCR, Apple's Vision on a Mac, iPhone or iPad, or Google's ML Kit on Android (see *Text recognition on Android*). The file is copied into the `bills/` folder next to your database. It leaves your device only if you turn on sync, and then only to your sync folder.

## Receipt photos

When you add an expense from a photo of a receipt or payment slip, the photo is read the same way, on your device. For the text recognition the photo may be written to a temporary file that is deleted right after. When you save the expense, a smaller copy of the photo, without the data the camera adds to it (such as the place it was taken), is saved with it in the `bills/` folder. You can remove it from the expense at any time. If you do not save the expense, the photo is not kept.

This is all that happens unless you turn on AI receipt reading.

## Bank statements

You can import a bank statement (a CSV or XLS file you downloaded from your bank). The file is read entirely on your device. It is not copied, changed or sent anywhere, and the app does not connect to your bank. What you confirm is entered as ordinary transactions. The database also keeps the bank's description of each imported payment (without account numbers and the name on the card), a short code that lets the app recognize it the next time, and the payee and category you chose for such payments. If you turn on sync, these reach your other devices with the rest of the database.

## Text recognition on Android

On Android, text in photos is read with Google's ML Kit. The photo and its text are processed on the phone and are not sent to Google. ML Kit itself sends Google technical data for diagnostics and usage analytics, such as the phone's model and Android version, the app's name and version, an identifier of this installation, and how long the reading took. Google describes it in the [ML Kit data disclosure](https://developers.google.com/ml-kit/android-data-disclosure). The developer of Money Assistant receives none of it.

## AI receipt reading (optional)

This is **off by default**. It works only after you enter your own API key and turn it on in *Settings → AI receipt reading*, where the app first tells you what is sent. You choose the provider: OpenAI or Anthropic. Only the one you choose gets anything.

While it is on, each photo of a receipt or payment slip you take or open in the *New transaction* form is sent from your device directly to that provider (OpenAI at `api.openai.com`, Anthropic at `api.anthropic.com`), together with what its model needs to fill in the form:

- the **photo**, made smaller and without the data the camera adds to it (such as the place it was taken). Everything visible in the photo is sent, for example the shop, the items, and a loyalty card number or a name if they are printed on it. A payment slip or the letter above it can show your name, address and policy or customer number;
- the **names of all your categories**;
- the **names of up to 300 payees** you pay most often. These can include names of people.

Account names, balances, transactions and the rest of your database are not sent. The photo is also read on your device as described above, and nothing is saved until you confirm the form.

**What OpenAI does with it.** You use your own OpenAI account, so [OpenAI's terms and privacy policy](https://openai.com/policies/) apply between you and OpenAI. According to its [API documentation](https://developers.openai.com/api/docs/guides/your-data) (read in December 2026), data sent to the API is not used to train its models unless you choose to share it, and logs for monitoring abuse, which may contain the content, are kept for up to 30 days, or longer if the law requires it. The app asks OpenAI not to store the answer (`store: false`). OpenAI also scans images for child sexual abuse material and may keep an image it flags. 

**What Anthropic does with it.** You use your own Claude Console account, so [Anthropic's terms and privacy policy](https://www.anthropic.com/legal) apply between you and Anthropic. According to its [API documentation](https://platform.claude.com/docs/en/manage-claude/api-and-data-retention) and [privacy center](https://privacy.claude.com/en/articles/7996866) (read in December 2026), data sent to the API is not used to train its models without your express permission and is deleted within 30 days. The models Opus 5.6 and Fable 5.2 require it to be kept for at least 30 days. Content that breaks Anthropic's usage policy may be kept for up to 2 years, and the scores of its safety checks for up to 7 years.

The developer of Money Assistant receives none of this.

**Your API key** is kept in the secure store of your system: Windows Credential Manager, the keychain on a Mac, iPhone or iPad, or on Android a file encrypted with a key in the Android Keystore. Each provider has its own key. It is sent only to that provider, and it is never saved in the database, the settings or backups. It stays on that device, unless you use both sync and a password: then the app also puts it, encrypted, in your sync folder, so that your other devices get it. If you remove the password, the app removes the key from the folder. Sending photos is still turned on separately on each device. *Check key* sends one short test question without any of your data.

**The list of models** in Settings is read from the provider, at most once a day while Settings are open and when you click *Refresh the list*. Only your key is sent for it. The model and thinking effort you choose are saved in the database, so with sync your other devices use them too.

To stop, untick the option or delete the key in Settings. With sync and a password, deleting the key also deletes it from your other devices when they sync. Deleting the key there does not revoke it at the provider; do that at [platform.openai.com/api-keys](https://platform.openai.com/api-keys) or [platform.claude.com/keys/api-keys](https://platform.claude.com/keys/api-keys).

## Sync between devices (optional)

Sync is off until you turn it on. You sign in to your personal OneDrive, where the app uses the folder `Apps/Money Assistant`, or to your Google Drive, where it makes the folder `Money Assistant`. On a computer you can instead pick a folder on your disk, for example one that Dropbox syncs. The app then writes these files into it:

- the changes you make to the database;
- now and then, a full copy of the database (a snapshot), so another device can start from it;
- the saved bills (including PDFs from Gmail and Outlook.com) and receipt photos, so you can open them on your other devices;
- your API keys for AI receipt reading, only if a password protects the folder, and always encrypted;
- the name of this device and the version of the app on it, so other devices can tell where changes came from.

With OneDrive the app itself connects to Microsoft, for sign-in and for the files (Microsoft Graph). Microsoft's sign-in asks you for the permission `Files.ReadWrite.AppFolder`, which covers only the app's own folder, `Apps/Money Assistant`; the app cannot see or change anything else in your OneDrive. The sign-in stays on the device: on Android in the app's private storage, on a computer, iPhone or iPad in a file encrypted with a key in the system's secure store (Windows Credential Manager or Apple's keychain). *Sign out* in Settings removes it. You can also remove the app's access in your [Microsoft account](https://account.live.com/consent/Manage). Versions up to 0.9.0 asked for `Files.ReadWrite`, which covers all files in your OneDrive, although the app read and wrote only its own folder. If you signed in with one of them, the newer version asks you to sign in again. Microsoft keeps the wider permission you gave then until you remove the app's access in your Microsoft account and sign in once more.

With Google Drive the app itself connects to Google (`accounts.google.com`, `oauth2.googleapis.com` and `www.googleapis.com`), for sign-in and for the files. It asks for the permission `https://www.googleapis.com/auth/drive.file`, which covers only the files the app itself made; it cannot see anything else in your Drive. It also reads the e-mail address of the account, to show you which one is in use. On a computer, iPhone or iPad the sign-in is kept in the same way as for OneDrive. On Android Google Play services keep it, and the app remembers only the e-mail address. *Sign out* in Settings makes this device forget it; your other devices stay signed in. To remove the app's access on all devices, use your [Google account](https://myaccount.google.com/connections). The Limited Use statement in the Gmail section applies here too.

With a folder on disk the app only writes files to it, and the program you use uploads them to your own account. In all cases the files are kept under your cloud provider's terms, and nothing goes to the developer. The files are encrypted by the app only if you set a password (see *Password protection*); without one, anyone with access to the folder can read them. A bill or photo that you delete is removed from the folder after about 30 days. To stop syncing, turn it off in Settings and delete the folder.

## Other online services

The app connects to the internet only for the following, and only directly from your device:

- **Yahoo Finance** (`query1/query2.finance.yahoo.com`), for portfolio prices. It receives the ticker symbols of your stocks and funds, and the search text you type when adding one, but never amounts or quantities.
- **European Central Bank** (`www.ecb.europa.eu`), for daily exchange rates. Nothing about you is sent.
- **Google**, for Gmail, for sync if you sign in to Google Drive, and, on Android, technical data from ML Kit, as described above.
- **Microsoft**, only if you connect Outlook.com or sign in to OneDrive for sync, as described above.
- **OpenAI** (`api.openai.com`) or **Anthropic** (`api.anthropic.com`), only if you save an API key for AI receipt reading, as described above.
- **GitHub** (`github.com`), to check for and download new versions of the app: on start (unless you turn this off in Settings) and when you click *Check for updates*. Only the release file is requested; nothing about you or your data is sent.

Like any website, these services see your IP address and handle requests under their own privacy policies. If you don't use the portfolio, Gmail, Outlook.com, OneDrive or Google Drive sign-in, or AI receipt reading, the app makes no network requests for them, and with the update check turned off it makes none to GitHub.

## Microsoft Money import

Importing a `.mny` file happens entirely on your computer. The Money file is only read, never changed, and its data goes only into the new local database.

## Children

Money Assistant is not directed at children under 16 and does not knowingly process their data.

## Changes

If this policy changes, the new version will be published here with a new effective date. Its history is kept in the public repository.

## Contact

Questions about privacy: open an issue at [github.com/dankocrnkovic/MoneyAssistant/issues](https://github.com/dankocrnkovic/MoneyAssistant/issues).

---

[Home](./) · [Terms of use](terms.md) · © 2026 Danko Crnković
