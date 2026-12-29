# Install on Android

For phones with Android 7 or later and a 64-bit ARM processor, which almost every phone from recent years has. For an iPhone see [Install on iPhone and iPad](install-ios.md).

Other guides: [Windows](install-windows.md) · [macOS](install-macos.md) · [iPhone and iPad](install-ios.md) · [Bills from Gmail](bills-from-gmail.md) · [Bills from Outlook.com](bills-from-outlook.md) · [Sync between devices](sync.md)

## Before you start: the app is not in Google Play

You install it from a file (an APK) that you download from GitHub. Android allows this, but it first asks you to permit it, and it may warn you that it does not know the app. The warning does not mean that something bad was found.

Download the file only from the [Releases page](https://github.com/dankocrnkovic/MoneyAssistant/releases) of this project. If someone sends you the file in a message, don't install it.

Menu names below differ a little between phones.

## Install

1. On the phone, open the [Releases page](https://github.com/dankocrnkovic/MoneyAssistant/releases) in the browser. In the newest release, under *Assets*, tap `MoneyAssistant_<version>_android-aarch64.apk`. If the list is closed, tap *Assets* first.
2. The browser may say that the file could be harmful. Tap *Download anyway*.
3. Open the downloaded file from the notification, or from the *Files* app (*Downloads*).
4. The first time, Android says that you may not install apps from this source. Tap **Settings**, turn on **Allow from this source** and go back.
5. Tap **Install**.
6. If **Play Protect** says that it does not know the app, tap *More details*, then **Install anyway**. If it offers to scan the app first, you can let it.
7. Tap **Open**.

After installing you can take the permission back, so that the browser cannot install other apps: *Settings → Apps → Special app access → Install unknown apps*, choose the browser and turn it off.

### The installation does not start

| What you see | What to do |
|---|---|
| **A Samsung phone blocks it** | *Auto Blocker* is on. Turn it off in *Settings → Security and privacy → Auto Blocker*, install the app, and turn it on again. Later updates of the app need the same. |
| **"App not installed"** | Check that there is enough free space and that you downloaded the file with `android-aarch64` in its name. If a Money Assistant from somewhere else than this Releases page is already installed, the two cannot replace each other. Removing it deletes the database on the phone, so sync it first. |
| **No question, only a refusal** | On a work phone the administrator may forbid such apps. |

### What changes in 2027

Google is introducing a rule that apps must come from developers it has verified, also when they are not from Google Play. Since 30 September 2026 it applies to certain app stores in Brazil, Indonesia, Singapore and Thailand, and Google says it will [expand worldwide in 2027](https://developer.android.com/developer-verification). The developer of Money Assistant is not registered there yet.

Where the rule applies, you will still be able to install such apps, but with [more steps](https://support.google.com/android/answer/17588095): you turn on *Allow apps from unverified developers* in the developer options once and wait 24 hours. It must stay on for updates too. If that becomes necessary for Money Assistant, this guide will say so.

## First start

<img src="screenshots/guides/start-phone.png" alt="The start screen on a phone" width="280"> <img src="screenshots/guides/phone-home.png" alt="Home on a phone" width="280">

- **Database from the computer through OneDrive** or **Google Drive**: if you use Money Assistant on a computer. First turn on sync there, then sign in here with the same account. See [Sync between devices](sync.md).
- **New database on this device**: if you use the app only on the phone.

You can change the language at the bottom of this screen, and later in *More → Settings*.

**The database is stored inside the app.** If you uninstall the app, the database on the phone is deleted too. The phone has no backups to a folder and Android does not back this data up, so use sync if you don't want to depend on the phone alone.

## Updates

The app looks for a new version when it starts and shows a notice with what is new. Tap *Update now* there, or later open *More → Settings → Updates*, tap *Check for updates*, then *Download and install version …*. Android asks you to confirm. The first time it also asks you to allow installing from Money Assistant itself. Your database stays.

Don't uninstall the old version before an update: that would delete the database.

## What is only on a computer

Import from Microsoft Money, connecting Outlook.com and backups to a folder. Bills from Outlook.com reach the phone through sync. [Gmail](bills-from-gmail.md) can be connected on the phone too.

## Uninstall

First check that everything is synced: *More → Settings → Sync with other devices* should say *Synced* and show no changes to send. Then uninstall the app like any other. The database on the phone is deleted; the copies on your other devices and in your cloud stay.
