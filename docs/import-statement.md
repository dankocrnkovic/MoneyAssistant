# Import a bank statement

If you pay mostly by card, you don't have to type in every payment. Download the statement of your account from your bank, and Money Assistant enters what is missing. It skips what you have entered already and remembers which payee and category you choose.

The app reads the statements of **Revolut**, **Zagrebačka banka** (ZABA) and **Privredna banka Zagreb** (PBZ). You don't choose the bank: the app tells it from the file. See also: [Bills from Gmail](bills-from-gmail.md) · [Sync between devices](sync.md)

**What happens to the file:** it is read on your device. It is not copied or sent anywhere, and the app does not connect to your bank. Details are in the [privacy policy](privacy.md#bank-statements).

## 1. Download the statement

- **Revolut:** in the app open the account, choose *Statement*, then the type **Excel** and the period, and save the file. It ends in `.csv`.
- **Zagrebačka banka:** in the online bank open the transactions of the account, choose the period and export them to Excel. The file ends in `.xls`.
- **PBZ:** the same, export the transactions of the account to Excel. The file ends in `.xls`. It has no balance, and it does not say who sent you money, so the app asks about more of the rows.

The names may differ a little between versions.

- Take it straight from the bank. If you open it in Excel and save it, dates can change so that the app can no longer read them.
- Periods may overlap. What was imported before is recognized.

## 2. Open it in the app

1. Open the account the statement belongs to.
2. On a computer or tablet click **Import statement…** above the list. On a phone tap **+**, then **Import statement…**.
3. Click **Choose a file…**.

If sync is on, the app first fetches what you entered on your other devices.

## 3. Check the items

Nothing is entered until you confirm. The items are in groups:

| Group | What is in it |
|---|---|
| **To check** | The app needs your answer. |
| **New** | Payments that will be entered, with the suggested payee and category. |
| **Entered already** | Payments found in the account. They are not entered again. |
| **Spare change** | Purchases rounded up into savings. |
| **Skipped** | What you chose not to import before, and imported transactions you deleted since. |

**To check** asks one of these:

- *You have: …* A similar transaction is in the account, but the amount or the date differs. Choose **It's the same**, or **New item**. With another amount you can also take the one from the statement, for example when a tip was added.
- *Upcoming: …* The payment looks like a recurring item. **Enter the upcoming item** enters it and moves the item to its next date. A bill linked to it is marked paid.
- A transfer. Choose which of your accounts the money came from or went to, or a payee if it was someone else.

**New** items can be changed right in the list. On a phone, tap an item. You can split one into categories, or leave it out with *Don't import* in its **⋯** menu. On a computer, tick several to change them together.

An item you don't decide on is not entered. You can import the same file again later and go on.

### What the app remembers

With **Remember** ticked, the same payee, category and split are suggested for that shop next time, and right away for the others on this statement. If you change what is remembered, it counts for that one item, unless you tick **Always like this from now on**. *Forget what is remembered* is in the **⋯** menu.

### Spare change

Choose the account your savings are in. The app enters one transfer a month, not one for every purchase. Your choice is remembered.

## 4. Compare the balance

At the top is the balance on the statement next to what the account will have after the import. If they differ, *What the difference is made of* lists the reasons, for example items you left out or payments the bank has not booked yet.

The check needs the balance in the file. If it is not there, the app says so.

If the account has no transactions, the app offers to set its opening balance from the statement.

## 5. Enter

Click **Enter … items**. If something is wrong, click **Undo the import**. You can also do it later: open *Import statement…* again and choose **Undo…** under *Earlier imports*. Transactions that were there before the import stay. If you changed some of the imported ones since, the app asks whether to keep them.

In the register, the bank's own description shows when you open an imported transaction.
