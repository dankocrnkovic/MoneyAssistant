# Security

Money Assistant keeps personal finances, so reports of security problems are welcome.

## Reporting a problem

Please **do not open a public issue** for a security problem: it would tell everyone before a fix exists.

Report it privately on GitHub: open the [Security tab](https://github.com/dankocrnkovic/MoneyAssistant/security) of this repository and click **Report a vulnerability**. Only the maintainer sees the report.

It helps to include:

- the version of the app (*Settings → About*) and the system it runs on;
- what you did, what happened, and what an attacker would need to do the same;
- a file or steps that show it, with made-up data.

This is a one-person project done in spare time. Expect an answer within about a week. There is no bug bounty.

When a report is confirmed, the fix goes into a new version first, and the problem is described publicly after that version is out.

## Which versions get fixes

Only the latest released version. The app updates itself on Windows, macOS and Android; on iPhone and iPad you install the new version by hand.

## What is already known

These are known and accepted, so they need no report:

- The ids of the app's registrations with Google and Microsoft are in the code. They are not secrets.
- The secret of Google's client for computers can be read from the released app. Google does not treat the secret of an installed app as one.
- The Windows and macOS apps are not signed with a paid certificate, so the system warns when you install them. Updates are signed with the project's own key, and the app installs only updates that match it.
- Without a password, anyone who can open your cloud folder or the files on your device can read your data. *Settings → Password protection* encrypts them.

How the app handles your data is in the [privacy policy](PRIVACY.md).
