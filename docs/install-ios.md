# Install on iPhone and iPad

For an iPhone or iPad with iOS or iPadOS 15 or later. You need a **computer** and a USB cable, for the installation and then **every 7 days**.

Other guides: [Windows](install-windows.md) · [macOS](install-macos.md) · [Android](install-android.md) · [Bills from Gmail](bills-from-gmail.md) · [Bills from Outlook.com](bills-from-outlook.md) · [Sync between devices](sync.md)

## Before you start: is this for you?

The app is not in the App Store, because that needs a paid Apple Developer membership. Apple lets you put an app on your own device without it, but with limits:

- **It works for 7 days.** Then it does not open until you install it again from the computer. This takes a few minutes, and your data stays if you don't delete the app.
- You can have at most **3 apps** installed this way on one device.
- The file you download is not signed. A program on your computer signs it with **your own Apple account**.

These are [Apple's rules](https://developer.apple.com/support/compare-memberships/) for free accounts, not ours. If you don't want to connect the device to a computer every week, use the app on a computer or on Android.

**Turn on [sync](sync.md) too.** Then your data does not depend on this one device, and nothing is lost if something goes wrong here.

The app has been tried on an iPad. On an iPhone it has so far run only in Apple's simulator, so tell us if something is wrong there: *Settings → About → Report a problem or suggest a feature*.

## Install

### 1. Prepare the computer

1. **Windows only:** install [iTunes from Apple](https://www.apple.com/itunes/download/win64). Windows needs it to see the device. You don't have to sign in to it. A Mac needs nothing here.
2. Install [iloader](https://github.com/nab138/iloader/releases/latest). It is a free, open-source program that signs apps and puts them on the device. On Windows take the file that ends in `x64.msi`, on a Mac the `.dmg`.

iloader is not made by us or by Apple, and it asks you to sign in with an Apple account. You can make a separate free account just for this, which is the more careful choice. It does not have to be the account you use on the device.

### 2. Download Money Assistant

On the computer open the [Releases page](https://github.com/dankocrnkovic/MoneyAssistant/releases). In the newest release, under *Assets*, download `MoneyAssistant_<version>_ios-unsigned.ipa`. Download it only from there.

### 3. Put it on the device

1. Connect the iPhone or iPad with the cable and unlock it. If it asks whether to trust this computer, tap **Trust** and enter its passcode.
2. Open iloader, sign in with the Apple account and choose your device.
3. Choose **Import IPA**, pick the file you downloaded and wait until it finishes. Keep the device unlocked.

### 4. Allow the app on the device

You do this only the first time.

1. Open *Settings → General → VPN & Device Management*, tap your Apple account and confirm that you trust it.
2. Open *Settings → Privacy & Security → Developer Mode* and turn it on. The device restarts. This option may appear only after the app is installed.
3. Open **Money Assistant**.

### If it does not work

| What you see | What to do |
|---|---|
| **iloader does not show the device** | Unlock it and tap *Trust*. Try another cable, because some only charge. On Windows check that iTunes sees the device. |
| **iloader does not accept the Apple account** | Check that you can sign in at [account.apple.com](https://account.apple.com). A new account may first ask you to accept its terms. |
| **"Untrusted Developer"** | Do step 1 under *Allow the app on the device*. |
| **The app closes at once, or says it is no longer available** | The 7 days are probably over. Install it again, as described below. |
| **The limit of apps is reached** | Remove another app that you installed this way. |

Some guides on the internet recommend SideStore, which renews apps without a computer. It needs the app LocalDevVPN, which is no longer in the App Store, so we don't recommend that way now.

## First start

- **Database from the computer through OneDrive** or **Google Drive**: if you use Money Assistant on a computer. First turn on sync there, then sign in here with the same account. See [Sync between devices](sync.md).
- **New database on this device**: if you use the app only here.

When you sign in, the device asks whether the app may use the page of Microsoft or Google. Tap **Continue**.

An iPad shows the same screens as a computer, an iPhone the same as an Android phone.

**The database is stored inside the app.** If you delete the app, the database on the device is deleted too.

## Every 7 days, and for a new version

The app cannot renew or update itself, and it does not tell you about new versions. For both you do the same:

1. For a new version, download the new `.ipa` from the [Releases page](https://github.com/dankocrnkovic/MoneyAssistant/releases). To renew, use the file you already have.
2. Connect the device, open iloader and choose **Import IPA** again.

**Use the same Apple account, and don't delete the old app first.** The new one then goes over it and the data stays. Before you do it, check that everything is synced.

If the 7 days have passed, the data is still on the device. You only cannot open the app until you install it again.

## What is only on a computer

Import from Microsoft Money, connecting Outlook.com and backups to a folder. Bills from Outlook.com reach the device through sync. [Gmail](bills-from-gmail.md) can be connected on the device too.

## Uninstall

First check that everything is synced: *Settings → Sync with other devices* should say *Synced* and show no changes to send. Then delete the app like any other. The database on the device is deleted; the copies on your other devices and in your cloud stay.
