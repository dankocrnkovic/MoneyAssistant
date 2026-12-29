# Install on a Mac

For Macs with Apple silicon (M1 or later) and macOS 13 or later. It does not work on Macs with an Intel processor. To check yours, open the Apple menu in the top left corner and click *About This Mac*: next to *Chip* it should say *Apple M…*.

Other guides: [Windows](install-windows.md) · [Android](install-android.md) · [iPhone and iPad](install-ios.md) · [Bills from Gmail](bills-from-gmail.md) · [Bills from Outlook.com](bills-from-outlook.md) · [Sync between devices](sync.md)

## Before you start: Apple has not checked the app

Apple checks apps only from developers who pay for its developer program. Money Assistant is not in it, so macOS blocks the first start and says it cannot check the app. The message does not mean that something bad was found. You allow the app once, in *System Settings*.

Download the app only from the [Releases page](https://github.com/dankocrnkovic/MoneyAssistant/releases) of this project. If a file with this name comes from anywhere else, don't open it.

## Install

1. Open the [Releases page](https://github.com/dankocrnkovic/MoneyAssistant/releases). In the newest release, under *Assets*, click `MoneyAssistant_<version>_aarch64.dmg`. If that release has no `.dmg`, the Mac version is not ready yet: take the newest older release that has one, and the app will update itself later.
2. Open the downloaded `.dmg` file.
3. Drag *Money Assistant* onto the *Applications* folder.
4. Close the window and eject the disk *Money Assistant*. Always start the app from *Applications*, not from the `.dmg`, otherwise it cannot update itself.

## Allow the first start

1. Open *Money Assistant* from *Applications*. macOS says that it cannot check the app. Click **Done**, not *Move to Trash*.
2. Open the Apple menu in the top left corner, then **System Settings → Privacy & Security**.
3. Scroll down to *Security*. Next to the message about Money Assistant, click **Open Anyway**.
4. If macOS asks again, confirm that you want to open the app, and enter your Mac password.

You do this only once. From then on the app opens as any other.

**There is no "Open Anyway" button?** It is shown for about an hour after you try to open the app. Try to open the app again, then go back to *Privacy & Security*.

**The old way no longer works.** Many instructions say to hold Control, click the app and choose *Open*. Since macOS 15 that does not get past this message.

**macOS says that the app is damaged?** First delete it and download it again from the Releases page.

Apple describes these steps in [Safely open apps on your Mac](https://support.apple.com/en-us/102445).

<details>
<summary>For those who prefer Terminal</summary>

Instead of the steps above, this command removes the "downloaded from the internet" mark from this one app:

```sh
xattr -dr com.apple.quarantine "/Applications/Money Assistant.app"
```

</details>

## First start

![The start screen on a computer](screenshots/guides/start-computer.png)

Choose where your data is:

| Choice | When |
|---|---|
| **Open an existing database** | You already have a `.db` file or a backup. |
| **New empty database** | You are starting from scratch. The app asks where to save the file. |
| **Database from another device through…** | You already use the app on another device with [sync](sync.md) turned on. |
| **Import from Microsoft Money** | You have a `.mny` file. It is only read, never changed. |

You can change the language at the bottom of this screen, and later in *Settings*.

Keep the database in a folder of its own, for example `Documents/Money`. Saved bills go to the `bills` folder next to it.

**Turn on backups.** They are off until you choose a folder: *Settings → Backup*, tick *Back up the database when the app closes* and pick a folder, best on another disk or in your cloud. The `bills` folder is not part of these backups.

## Updates

![Updates in Settings](screenshots/guides/updates.png)

The app looks for a new version when it starts and shows a notice with what is new. Click *Update now* there, or later open *Settings → Updates*, click *Check for updates*, then *Download and install version …*. The app starts again in the new version. Your database stays where it is.

After an update macOS may ask for the password of the *login* keychain, because Money Assistant wants to use the key `hr.money.app` there. That is where the app keeps its sign-ins and the key of a protected database. The app is not signed with an Apple certificate, so each new version is a new app to macOS.

- Enter the password you log in to the Mac with (not your Apple Account password) and click *Always Allow*.
- **The same question comes back:** in version 0.7.0 and older, and in the first update from them, macOS asks once for each saved key. Click *Always Allow* each time, not *Allow*.
- **The window shakes and stays open:** the password was not accepted. Check Caps Lock and the keyboard layout (Y and Z may be swapped). If you ever changed the password of your Mac, the keychain may still have the old one: try that, then [update the keychain password](https://support.apple.com/guide/keychain-access/if-you-need-to-update-your-keychain-password-kyca2429/mac).

## Good to know

Text from photos of bills and receipts is read by macOS itself, which does not know Croatian. Amounts and dates read well, but š and đ often come out as s and d.

## Uninstall

Drag *Money Assistant* from *Applications* to the Trash. Your database, bills and backups stay in the folders you chose.

If your database has a [password](https://github.com/dankocrnkovic/MoneyAssistant#password-protection), make sure you know it before you uninstall. You may need it to open the database again.
