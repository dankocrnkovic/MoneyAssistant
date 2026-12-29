# Install on Windows

For Windows 10 and 11, 64-bit. You don't need administrator rights.

Other guides: [macOS](install-macos.md) · [Android](install-android.md) · [iPhone and iPad](install-ios.md) · [Bills from Gmail](bills-from-gmail.md) · [Bills from Outlook.com](bills-from-outlook.md) · [Sync between devices](sync.md)

## Before you start: the app is not signed

Windows checks whether an installer is signed with a paid certificate. Money Assistant does not have one, so Windows cannot tell who made it and warns you. The warning does not mean that something bad was found.

Download the installer only from the [Releases page](https://github.com/dankocrnkovic/MoneyAssistant/releases) of this project. If a file with this name comes from anywhere else, don't open it.

## Install

1. Open the [Releases page](https://github.com/dankocrnkovic/MoneyAssistant/releases). In the newest release, under *Assets*, click `MoneyAssistant_<version>_x64-setup.exe`.
2. The browser may say that the file is not commonly downloaded. Choose to keep it. In Edge, open the *…* menu next to the download, then click *Keep* and confirm.
3. Open the downloaded file.
4. If you see the blue window **Windows protected your PC**, click **More info**, then **Run anyway**.
5. Choose English or Croatian for the installer and follow the steps.
6. Start *Money Assistant* from the Start menu.

### There is no "Run anyway"

Usually the steps above are enough. Some computers with Windows 11 also have **Smart App Control** turned on. It is a separate, stricter protection: it blocks unsigned apps that Microsoft does not know yet, and offers no button to continue.

The only way to install Money Assistant on such a computer is to turn Smart App Control off, because Windows has [no exception for a single app](https://support.microsoft.com/en-us/windows/smart-app-control-frequently-asked-questions-285ea03d-fa88-4d56-882e-6698afdb7003). **We don't recommend it:** it removes this protection for everything you download, not only for this app. If you still decide to do it:

1. Install all Windows updates first. On an older Windows 11 you can turn Smart App Control on again only by reinstalling Windows.
2. Open *Windows Security → App & browser control → Smart App Control settings* and choose **Off**.
3. Install Money Assistant as described above.

If you turn the protection on again later, it may block Money Assistant or its updates.

On a work computer the administrator may block unsigned apps. Ask them; you cannot change that yourself.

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

Keep the database in a folder of its own, for example `Documents\Money`. Saved bills go to the `bills` folder next to it.

**Turn on backups.** They are off until you choose a folder: *Settings → Backup*, tick *Back up the database when the app closes* and pick a folder, best on another disk or in your cloud. The `bills` folder is not part of these backups.

## Updates

![Updates in Settings](screenshots/guides/updates.png)

The app looks for a new version when it starts and shows a notice with what is new. Click *Update now* there, or later open *Settings → Updates*, click *Check for updates*, then *Download and install version …*. The app closes and the new version opens. Your database stays where it is.

Updates carry the project's own signature, and the app refuses any that don't match.

## Uninstall

*Windows Settings → Apps → Installed apps → Money Assistant → Uninstall*.

Your database, bills and backups stay in the folders you chose. If the uninstaller offers to delete the application data, that means the app's settings, such as the list of databases and the sync folder.

If your database has a [password](https://github.com/dankocrnkovic/MoneyAssistant#password-protection), make sure you know it before you uninstall. You may need it to open the database again.
