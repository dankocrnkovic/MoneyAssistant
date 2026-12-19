/**
 * Labels and messages produced by the database layer (packages/db), which writes Croatian.
 * Translated on display with tx() / tError().
 */
export const db: Record<string, string> = {
  // register / cash flow labels for portfolio transactions
  "Portfelj: Kupnja · {name}": "Portfolio: Buy · {name}",
  "Portfelj: Prodaja · {name}": "Portfolio: Sell · {name}",
  "Portfelj: Dividenda · {name}": "Portfolio: Dividend · {name}",
  "Portfelj: Uplata · {name}": "Portfolio: Deposit · {name}",
  "Portfelj: Isplata · {name}": "Portfolio: Withdrawal · {name}",
  "Portfelj: Portfelj · {name}": "Portfolio: {name}",
  // cash flow estimates
  "Procjena: ostali rashodi": "Estimate: other spending",
  "Procjena: ostali prihodi": "Estimate: other income",
  "prosjek {n} mj., ostatak mjeseca": "{n}-month average, rest of month",
  "prosjek {n} mj.": "{n}-month average",
  // messages thrown by the database layer (several may be joined into one error)
  // budget
  "Odaberi kategoriju ili upiši naziv stavke.": "Choose a category or enter an item name.",
  "Neispravna učestalost.": "Invalid frequency.",
  "Odaberi kategoriju s popisa.": "Choose a category from the list.",
  "Odaberi prihodnu kategoriju.": "Choose an income category.",
  "Odaberi kategoriju rashoda.": "Choose an expense category.",
  "Grupa ne odgovara vrsti stavke.": "The group doesn't match the item type.",
  "Za ovu kategoriju već postoji stavka budžeta.": "A budget item already exists for this category.",
  "Stavka budžeta više ne postoji.": "The budget item no longer exists.",
  // categories
  "Kategorija ne postoji.": "The category doesn't exist.",
  "Naziv ne može biti prazan.": "The name can't be empty.",
  "Kategorija „{name}” već postoji na tom mjestu.": "Category “{name}” already exists there.",
  "Potkategorija ne može imati svoje potkategorije.": "A subcategory can't have subcategories of its own.",
  "Glavne grupe (prihodi/rashodi) ne mogu se preimenovati.": "The main groups (income/expenses) can't be renamed.",
  "Glavne grupe se ne mogu premještati.": "The main groups can't be moved.",
  "Kategorija ne može biti sama sebi nadređena.": "A category can't be its own parent.",
  "Odredište mora biti glavna grupa ili kategorija.": "The destination must be a main group or a category.",
  "Kategorija s potkategorijama mora ostati na prvoj razini.": "A category with subcategories must stay on the top level.",
  "Glavne grupe se ne mogu sakriti.": "The main groups can't be hidden.",
  "Glavne grupe se ne mogu obrisati.": "The main groups can't be deleted.",
  "Najprije premjesti ili obriši potkategorije.": "Move or delete the subcategories first.",
  "Kategorija se koristi: odaberi kategoriju u koju se prebacuju transakcije.":
    "The category is in use: choose a category to move the transactions to.",
  "Neispravna zamjenska kategorija.": "Invalid replacement category.",
  // payees
  "Primatelj „{name}” već postoji.": "Payee “{name}” already exists.",
  "Za spajanje obriši ovog i prebaci transakcije na postojećeg.":
    "To merge them, delete this one and move its transactions to the existing one.",
  "Primatelj ne može zamijeniti sam sebe.": "A payee can't replace itself.",
  "Zamjenski primatelj ne postoji.": "The replacement payee doesn't exist.",
  // portfolio
  "Upiši naziv.": "Enter a name.",
  "Neispravna vrsta.": "Invalid type.",
  "Neispravna kamatna stopa.": "Invalid interest rate.",
  "Stavka portfelja više ne postoji.": "The portfolio item no longer exists.",
  "Vrsta se ne može mijenjati kad stavka ima transakcije.": "The type can't be changed once the item has transactions.",
  "Stavka ima transakcije: obriši ih ili je zatvori.": "The item has transactions: delete them or close the item.",
  "Stavka portfelja ne postoji.": "The portfolio item doesn't exist.",
  "Radnja ne odgovara vrsti stavke.": "The action doesn't match the item type.",
  "Neispravna naknada.": "Invalid fee.",
  "Upiši količinu.": "Enter a quantity.",
  "Upiši cijenu.": "Enter a price.",
  "Upiši iznos.": "Enter an amount.",
  "Odaberi račun.": "Choose an account.",
  "Ne možeš prodati više nego što imaš.": "You can't sell more than you hold.",
  "Isplata je veća od stanja.": "The withdrawal is larger than the balance.",
  "Transakcija portfelja više ne postoji.": "The portfolio transaction no longer exists.",
  "Stanje se upisuje samo za štednju.": "A balance can only be entered for savings.",
  // recurring
  "Neispravan datum sljedećeg roka.": "Invalid next due date.",
  "Razmak mora biti cijeli broj od 1 do 99.": "The interval must be a whole number from 1 to 99.",
  "Neispravan datum završetka.": "Invalid end date.",
  "Završetak ne može biti prije sljedećeg roka.": "The end date can't be before the next due date.",
  "Broj preostalih pojava mora biti barem 1.": "The number of remaining occurrences must be at least 1.",
  "Dani unaprijed moraju biti od 0 do 365.": "Days in advance must be from 0 to 365.",
  "Prijenos mora biti na drugi račun.": "A transfer must go to a different account.",
  "Prijenos ne može biti split.": "A transfer can't be split.",
  "Zbroj stavki splita mora biti jednak iznosu.": "The split lines must add up to the amount.",
  "Svaka stavka splita treba kategoriju.": "Every split line needs a category.",
  "Ponavljajuća stavka više ne postoji.": "The recurring item no longer exists.",
  // transactions
  "Split transakcija nema vlastitu kategoriju.": "A split transaction has no category of its own.",
  "Zbroj stavki splita mora biti jednak iznosu transakcije.": "The split lines must add up to the transaction amount.",
  "Transakcija više ne postoji.": "The transaction no longer exists.",
  "Ova transakcija pripada portfelju; uredi je u Portfelju.": "This transaction belongs to the portfolio; edit it in Portfolio.",
  "Ponavljajuća stavka ne postoji.": "The recurring item doesn't exist.",
  "Ova pojava je već unesena ili preskočena.": "This occurrence has already been entered or skipped.",
  // accounts (setup)
  "Upiši naziv računa.": "Enter an account name.",
  "Neispravan početni saldo.": "Invalid opening balance.",
  "Račun s tim nazivom već postoji.": "An account with that name already exists.",
  // bills (inbox_bill, docs/05-pametni-racuni.md); "račun" here is a bill, not an account
  "Račun više ne postoji.": "The bill no longer exists.",
  "Račun je već unesen.": "The bill has already been entered.",
  "Ponavljajuća stavka nema više pojava za ovaj račun.": "The recurring item has no more occurrences for this bill.",
  "Račun nije povezan s ponavljajućom stavkom.": "The bill is not linked to a recurring item.",
  "Prvo unesi raniju pojavu ove stavke.": "Enter the earlier occurrence of this item first.",
  "Te pojave nema u rasporedu.": "That occurrence is not in the schedule.",
};
