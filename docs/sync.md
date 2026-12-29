# Sync between devices

You can use the same data on several computers, a phone and a tablet. Changes travel through your own **OneDrive** or **Google Drive**.

Install guides: [Windows](install-windows.md) · [macOS](install-macos.md) · [Android](install-android.md) · [iPhone and iPad](install-ios.md). See also: [Bills from Gmail](bills-from-gmail.md) · [Bills from Outlook.com](bills-from-outlook.md)

## How it works

- Each device has its own copy of the database, so the app also works without internet.
- When you change something, the device puts the change into a folder in your cloud. The others pick it up from there.
- Saved bills and receipt photos travel the same way. A computer downloads all of them, a phone only the ones you open.
- There is no server of ours in between, and the developer cannot see your data.

A change is sent a few seconds after you make it. The other devices notice it within about a minute, if the app is open there and has internet. If it is closed, they get it the next time you open it.

## OneDrive or Google Drive?

Both work the same way in the app. Choose the one you already use.

| | OneDrive | Google Drive |
|---|---|---|
| Account | personal Microsoft account (not a work or school one) | Google account |
| Folder | `Apps/Money Assistant` | `Money Assistant` |
| Permission you give | Only the app's own folder. It cannot see the rest of your OneDrive. | Only files that the app made. It cannot see the rest of your Drive. |
| Program on the computer | not needed | not needed |
| Android phone | works | works, needs Google Play services |
| iPhone and iPad | works | works |

Three rules:

1. All devices must use **the same cloud and the same account**.
2. A device uses only one cloud at a time.
3. Don't add, move, rename or delete files in that folder yourself.

## Turn it on

### 1. On the computer that has your data

![Choosing a cloud](screenshots/guides/sync-start.png)

1. If you want a password, set it first (see [below](#protect-your-data-with-a-password)).
2. Open *Settings → Sync with other devices* and click **Sign in to OneDrive** or **Sign in to Google Drive**. Your browser opens.
3. Sign in and allow the app to use the files.
4. Go back to the app and click **Turn on sync**.

![Signed in, ready to turn on sync](screenshots/guides/sync-signed-in.png)

Leave the app open until it says *Synced*. The first time can take a few minutes if you have many saved bills.

### 2. On another computer

- **New installation:** on the first screen choose **Database from another device through OneDrive** or **Google Drive**.
- **You already have a database open:** in *Settings → Sync with other devices* sign in, then click **New database from OneDrive** or **New database from Google Drive**.

Sign in with the same account and choose where to save the new database. Give it a folder of its own. The database you had before stays as it is; the two are not joined.

### 3. On a phone or iPad

1. Install the app ([Android](install-android.md), [iPhone and iPad](install-ios.md)) and open it.
2. Choose **Database from the computer through OneDrive** or **Google Drive**.
3. Sign in with the same account.

<img src="screenshots/guides/start-phone.png" alt="The start screen on a phone" width="280">

If you already started a database on the phone, open *More → Settings → Sync with other devices* (on an iPad just *Settings*), sign in and tap **New database from…**.

If you set a password, the app asks for it once on each new device.

## Check that it works

![Sync through OneDrive](screenshots/guides/sync-onedrive.png)

*Settings → Sync with other devices* shows:

- **Folder:** the cloud and the account in use;
- **Status:** when it last synced, and how many changes are waiting to be sent;
- **Other devices:** each one with the time it was last seen. After you reinstall the app or download the database again, the same device appears once more, as a new one.

With Google Drive it looks the same:

![Sync through Google Drive](screenshots/guides/sync-gdrive.png)

*Sync now* syncs right away. You rarely need it.

**Before you put the phone away** after entering something, leave the app open for a few seconds so that it can send the change. If it does not get to, it sends it the next time you open it.

**If you change the same item on two devices**, the newer change wins. Under *Conflicts* you see how many changes were not applied.

## Protect your data with a password

Without a password, anyone who gets into your OneDrive or Google Drive can read your finances there. *Settings → Password protection → Set password…* encrypts the database and everything in the cloud folder, including the bills.

- The app still opens without typing the password on your own devices. You enter it once on each of them.
- **A lost password cannot be recovered.** Without it you cannot open the database on a new device or from a backup. Keep it in a safe place, for example in a password manager.
- If sync is already on, first update the app on all devices, then set the password. Older files without a password may stay in the recycle bin of your cloud for a while, so empty it.
- Removing the password always takes the password, also on a device that only follows a removal made on another one. A device with a password does not read unencrypted files that appear in the folder, unless a device that had the password confirmed removing it.
- Update the app on all devices before you remove the password too. A device with version 0.9.0 or older leaves no such confirmation, and your other devices then stop and ask what to do.

## Move to the other cloud

1. On every device, open the app and wait until it says *Synced* with no changes to send. What a device has not sent before the move will not come over.
2. On the computer, in *Settings → Sync with other devices*, click **Sign out**. This also turns sync off.
3. On the same computer sign in to the other cloud and click **Turn on sync**. Wait until it says *Synced*.
4. On every other device sign out, sign in to the new cloud and choose **New database from…**.
5. When everything works, you can delete the folder in the old cloud.

## Remove an old device from the list

In *Settings → Sync with other devices → Other devices* click **Remove from list** next to a device you no longer use. It disappears from the list on all your devices. What was entered on it stays. If it syncs again, it comes back to the list.

This does not take away its access. If a device is lost, remove the app in your Microsoft or Google account (see [below](#turn-it-off)). What is already saved on that device stays there.

## Turn it off

- **Turn off** stops sync on this device. You stay signed in.
- **Sign out** stops sync and forgets the account on this device.

The database stays on the device in both cases, and the other devices keep syncing. The folder in the cloud stays until you delete it.

To take the permission away completely, remove the app in your [Microsoft account](https://account.live.com/consent/Manage) or [Google account](https://myaccount.google.com/connections). This stops sync on all your devices.

## Without signing in: a folder on disk

On a computer you can use a folder that another program syncs, for example Dropbox or a NAS: *Settings → Sync with other devices → Advanced*. A phone cannot use such a folder. Don't keep the database itself in it.

If your computer already syncs `Apps/Money Assistant` through the OneDrive program, you can switch with *Connect directly to OneDrive*. The other devices don't have to change.

## OneDrive after updating from version 0.9.0 or older

Versions up to 0.9.0 asked Microsoft for access to all your files, although the app used only its own folder. Newer versions ask only for that folder, `Apps/Money Assistant`. Your data stays where it is.

1. After the update the app says that the OneDrive sign-in has expired. Click **Sign in again** and allow the new, narrower permission. Do this on each device. Nothing is lost; the changes wait on the device.
2. Devices that are not updated yet keep syncing as before, in the same folder.
3. When all your devices are updated, take the old permission away, because Microsoft remembers it: remove the app in your [Microsoft account](https://account.live.com/consent/Manage), then click **Sign in again** on each device.

## If something does not work

| What you see | What to do |
|---|---|
| **The sign-in has expired** | Click *Sign in again*. Nothing is lost; the changes wait on the device. |
| **This account has no database yet**, on a phone | Turn on sync on the computer first, or sign in with the account you used there. |
| **This account has a database from another device** | To use it, click *New database from…*. If that is not your data, you signed in with the wrong account. |
| **Sync has stopped** and the app asks for a password | The password was set or changed on another device. Enter the new one. |
| **The password was removed on another device** | If you did that, click *Remove here too*. If not, click *Keep password*. Both ask for the password. *Keep password* encrypts the folder again with a new key, so the other devices ask for the password once. |
| **The sync folder is no longer marked as encrypted, and no device with the password has confirmed removing it** | Nothing was received or sent. If you removed the password on a device with version 0.9.0 or older, click *Remove here too* and enter the password. If you did not remove it, click *Keep password*: someone with access to your cloud changed the folder, so change the password of that cloud account too. |
| **Another device has a newer version of the app** | Update the app on this device. |
| **Microsoft gave the app the folder … instead of Apps/Money Assistant** | The app stops, so that your data is not split between two folders. Nothing is lost. Please [report it](https://github.com/dankocrnkovic/MoneyAssistant/issues). Until it is solved, a computer can sync `Apps/Money Assistant` through the OneDrive program (*Advanced*). |
| **This device has not synced for a long time** | Click *New database from…*. What you entered on this device has already been sent. |
| **There is not enough space in Google Drive** | Free some space in your Google account. Mail and photos count too. |

Sync is not a backup: if you delete something, it is deleted on all devices. On a computer also turn on *Settings → Backup*.
