# Bills from Outlook.com

If you receive bills at an address like `@outlook.com`, `@hotmail.com` or `@live.com`, Money Assistant can find them, read the amount and the due date, and show the payment barcode ready to scan. You don't have to type anything in.

Install guides: [Windows](install-windows.md) · [macOS](install-macos.md) · [Android](install-android.md) · [iPhone and iPad](install-ios.md). See also: [Bills from Gmail](bills-from-gmail.md) · [Sync between devices](sync.md)

*The screenshot shows made-up data.*

## How it works

1. In Outlook.com, your bills go into a **folder**, for example *Bills*. A rule can move them there by itself.
2. The app looks at mails in the folders you choose and saves their PDF attachments on your computer. PDFs that turn out not to be bills are deleted right after they are read.
3. From there on everything is the same as for Gmail: the bill shows on the *Bills* screen, you [link it to a recurring item](bills-from-gmail.md#link-a-bill-to-a-recurring-item) once, and [pay it](bills-from-gmail.md#pay-a-bill) by scanning the barcode.

You can connect Gmail and Outlook.com at the same time, up to five accounts of each.

**What the app can do in your mail:** only read. It cannot send, change or delete anything. Microsoft's permission covers all your mail, but the app looks only at mails with attachments in the folders you choose. Reading happens on your computer, and the bills are not sent to anyone. If sync is on, they are also copied to your own cloud. Details are in the [privacy policy](../PRIVACY.md#outlookcom-optional).

Outlook.com is connected on a **computer**. On a phone you see the same bills through [sync](sync.md).

**Work and school accounts do not work**, only personal Microsoft accounts.

## Set it up

### 1. Make a folder and a rule in Outlook.com

Do this at [outlook.live.com](https://outlook.live.com) on a computer.

1. In the list of folders on the left, create a new folder, for example *Bills*.
2. Right-click a mail with a bill and choose *Rules → Create rule*.
3. Choose the folder *Bills* and confirm. From now on mails from that sender go there.
4. Move the older bills from the same sender to the folder too, so the app can learn from them.
5. Repeat this for each company that sends you bills.

You can also choose *Inbox* in the app and skip the rules. The app then looks at every mail with an attachment there.

### 2. Connect Outlook.com

1. In Money Assistant open *Settings → Bills from mail*, click **Add mailbox** and choose *Outlook.com*. Read what the app may do and click **Continue in the browser**.
2. Choose your Microsoft account. It can be a different one than for sync through OneDrive.
3. Microsoft shows what *Money Assistant mail invoices* asks for: to read your mail. It may also say that the app is *unverified*, because its developer has not gone through Microsoft's verification. If you trust the app, accept.
4. When the page says that Outlook.com is connected, close it and go back to the app. You have 5 minutes for the sign-in. If you closed the page, click *Cancel* in the app and start again.

To connect another account, do the same again. Each has its own folders.

### 3. Choose the folders

![Bills from mail in Settings, with Outlook.com connected](screenshots/guides/outlook-settings.png)

1. In the block of your account open **+ Add folder** and choose your folder. You can add more than one.
2. Click **Check now**. The first check goes back 6 months.

From then on the app checks each time it opens. To check in between, click *Check now* on the *Bills* screen.

## If something does not work

| What you see | What to do |
|---|---|
| **No new bills, but you have some** | Check that the mail is in one of the folders you chose, not in a folder inside it, and that the bill is a PDF attachment. Bills behind a link in the mail are not found: download the PDF and add it with *Add bill…*. |
| **You moved older mails to the folder later** | In Settings open the **⋯** menu next to *Check now* and choose *Scan the last 6 months again*. Bills already saved are not added twice. |
| **There are more mails; run the check again** | One check reads up to 200 mails with PDFs from each mailbox. Click *Check now* again; the app goes on from where it stopped, also the next time it opens. |
| **Outlook.com has no folders: …** | The folder was deleted. Remove it in Settings and add another. A renamed folder keeps working. |
| **This Microsoft account has no Outlook.com mail** | The account was opened with another address, for example a Gmail one. Its mail is not at Microsoft: connect [Gmail](bills-from-gmail.md) instead. |
| **The Outlook.com sign-in has expired or was revoked** | Click *Reconnect* next to the account in Settings. |

## Disconnect

In *Settings → Bills from mail* open the **⋯** menu of the account and choose *Disconnect…*. This removes the sign-in from the computer. Bills you already have stay. To withdraw the permission at Microsoft too, remove *Money Assistant mail invoices* in your [Microsoft account](https://account.live.com/consent/Manage).
