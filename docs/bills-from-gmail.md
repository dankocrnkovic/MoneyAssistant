# Bills from Gmail

If you receive bills by e-mail as PDFs, Money Assistant can find them, read the amount and the due date, and show the payment barcode ready to scan. You don't have to type anything in.

Install guides: [Windows](install-windows.md) · [macOS](install-macos.md) · [Android](install-android.md) · [iPhone and iPad](install-ios.md). See also: [Bills from Outlook.com](bills-from-outlook.md) · [Sync between devices](sync.md)

![The Bills screen](screenshots/guides/bills.png)

*The screenshots show made-up data.*

## How it works

1. In Gmail, your bills get a **label**, for example *Bills*. You choose which mails get it.
2. The app looks at mails with that label and saves their PDF attachments on your device. PDFs that turn out not to be bills are deleted right after they are read.
3. From each PDF it reads the Croatian payment barcode (HUB3), or the text if there is no barcode, and the due date.
4. The bill shows on the *Bills* screen. You link it to a recurring item once, and later bills from the same sender link themselves.
5. When you pay, you scan the barcode with your banking app and save the transaction with one click.

**What the app can do in your Gmail:** only read. It cannot send, change or delete anything. Google's permission covers all your mail, but the app looks only for mails with your labels that have a PDF. Reading happens on your device, and the bills are not sent to anyone. If sync is on, they are also copied to your own cloud. Details are in the [privacy policy](privacy.md#gmail-optional).

You can connect Gmail on a computer, on Android and on an iPhone or iPad. With [sync](sync.md), one device is enough: the others get the same bills. If you connect it on more than one, each bill still shows once.

## Set it up

### 1. Make a label in Gmail

Do this at [mail.google.com](https://mail.google.com) on a computer, because the Gmail app on a phone cannot make filters.

1. In the menu on the left, next to *Labels*, click **+** and type a name, for example *Bills*.
2. Open a mail with a bill, click the **⋮** menu above it and choose *Filter messages like these*. The sender's address is already filled in.
3. Click *Create filter*, tick **Apply the label** and choose *Bills*.
4. Also tick *Also apply filter to matching conversations*, so that older bills get the label too.
5. Click *Create filter*. Repeat this for each company that sends you bills.

### 2. Connect Gmail

1. In Money Assistant open *Settings → Bills from mail*, click **Add mailbox** and choose *Gmail*. On a phone or tablet click **Add Gmail**. The app says what it will read. Click **Continue in the browser**, or **Continue** on a phone or tablet.
2. Choose your Google account.
3. Google may say **Google hasn't verified this app**. This is because the app has not gone through Google's review. If you trust the app, click *Advanced*, then *Go to Money Assistant … (unsafe)*.
4. Allow the app to view your mail. If there is a box next to this permission, tick it.
5. On a computer, when the page says that Gmail is connected, close it and go back to the app. You have 5 minutes for the sign-in. If you closed the page, click *Cancel* in the app and start again. On a phone or tablet the page closes by itself.

To connect another Gmail account, do the same again. You can have up to five, each with its own labels. Accounts and labels are set on each device separately.

### 3. Tell the app which label to read

![Bills from mail in Settings, with Gmail connected](screenshots/guides/gmail-settings.png)

1. In the block of your account click **+ Add label**, type the name of your label and click **Add**. You can add more than one, and rename one by clicking its name. For a label under another one, the last part of its name is enough; the app adds the rest, for example *Home/Bills*.
2. Click **Check now**. The first check goes back 6 months.

From then on the app checks each time it opens. It does not check while it is closed. To check in between, click *Check now* on the *Bills* screen.

## Link a bill to a recurring item

A new bill says *waiting to be linked*. A recurring item is something you pay regularly, for example electricity every month. You add these on the *Upcoming* screen.

![Linking a bill to a recurring item](screenshots/guides/bill-link.png)

1. Next to the bill click **Link…**.
2. Choose the item. The most likely ones are at the top.
3. Click **Link**.

If you have no such item yet, click **+ New item…** in the same window. The form opens with the issuer, the amount and the due date from the bill. Check the category and how often it repeats, then click **Save and link**.

You do this once for each sender. The app remembers it and links the next bills by itself.

A bill that asks for payment to **another account** than the earlier bills of that item is never linked by itself, even when the sender and the payment reference look right, because anyone can copy those. It waits to be linked, and when you link it the app shows both accounts. Check the new account with the issuer before you pay; once you link the bill, later bills to that account link themselves.

If it is not a bill you want to follow, open the **⋯** menu and choose *Ignore*. To bring it back, click *Restore* under *Ignored*, or add its PDF again.

## Pay a bill

![Paying a bill, with the barcode](screenshots/guides/bill-pay.png)

1. Next to a bill that says *to pay*, click **Enter**.
2. Open your banking app on the phone and scan the barcode on the screen. Click the barcode to make it larger. If you pay in internet banking, copy the details with the **Copy** buttons.
3. Pay in your banking app. Money Assistant itself does not pay anything.
4. Back in the app, check the date and click **Enter transaction**.

The PDF stays with the transaction, so you can open it years later. If you have already entered the payment yourself, the app usually finds it and marks the bill as paid.

The number next to *Bills* in the menu counts bills that are not linked yet and those you have not seen.

## Bills that don't come to Gmail

On the *Bills* screen click **Add bill…** and pick a PDF or a photo of a paper bill (JPG, PNG or WebP). On a computer you can also drag files onto the screen. They are read in the same way. Use this for bills from other mailboxes too: save the PDF and add it. Only Outlook.com can be [connected like Gmail](bills-from-outlook.md).

## If something does not work

| What you see | What to do |
|---|---|
| **No new bills, but you have some** | Check in Gmail that the mail has the label and that the bill is a PDF attachment. Bills behind a link in the mail are not found: download the PDF and add it with *Add bill…*. |
| **You added a filter later** | A label you add in the app is read 6 months back by itself. For older mails that a new filter has put under a label you already use, open Settings and the **⋯** menu next to *Check now* and choose *Scan the last 6 months again*. Bills already saved are not added twice. |
| **There are more mails; run the check again** | One check reads up to 200 mails with PDFs from each mailbox. Click *Check now* again; the app goes on from where it stopped, also the next time it opens. |
| **Gmail has no labels: …** | The label was renamed or deleted in Gmail. Correct its name in Settings. In version 0.8.0 and older, a label under another one needs its whole name, for example *Home/Bills*. |
| **A bill is marked *text*** | It has no barcode, so the details come from its text. Check them before you pay. |
| **The Gmail sign-in has expired or was revoked** | Click *Reconnect* next to the account in Settings. |
| **Google does not let you sign in at all** | An app without Google's review may have only 100 users. Save the PDFs from your mail and add them with *Add bill…*. If you build the app yourself, you can use [your own Google project](https://github.com/dankocrnkovic/MoneyAssistant/blob/main/docs/development.md#google-setup). |

## Disconnect

In *Settings → Bills from mail* open the **⋯** menu of the account and choose *Disconnect…*. This removes the sign-in from this device only. Bills you already have stay.

To withdraw the permission on all devices, remove the app in your [Google account](https://myaccount.google.com/connections). That also stops [sync](sync.md) through Google Drive, if you use it with that account, until you sign in again.
