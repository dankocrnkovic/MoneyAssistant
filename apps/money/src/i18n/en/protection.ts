/** Password protection and saved bill files. */
export const protection: Record<string, string> = {
  "Sinkronizacija je zaustavljena": "Sync has stopped",
  "Lozinka je promijenjena na drugom uređaju.": "The password was changed on another device.",
  "Nastavi u Postavkama": "Continue in Settings",
  "Baza {path} zaštićena je lozinkom. Upiši je jednom; na ovom uređaju se dalje otvara sama.":
    "The database {path} is protected by a password. Enter it once; on this device it then opens by itself.",
  "Otvori bazu": "Open database",
  "Otvaram…": "Opening…",
  "Ili odaberi drugu bazu:": "Or choose another database:",
  "Lozinka baze": "Database password",
  "Preuzmi bazu": "Download database",
  "Baza u ovoj mapi zaštićena je lozinkom. Upiši lozinku postavljenu na drugom uređaju.":
    "The database in this folder is protected by a password. Enter the password set on the other device.",
  "Upiši lozinku postavljenu na drugom uređaju.": "Enter the password set on the other device.",
  "Ova vrsta slike ne može se spremiti uz transakciju. Spremi je kao JPG pa je ponovno otvori.":
    "This kind of picture cannot be kept with the transaction. Save it as JPG and open it again.",
  "Transakcija je spremljena, ali fotografija nije: {error}": "The transaction was saved, but its photo was not: {error}",
  "Fotografija računa ili uplatnice popunit će obrazac i ostati uz transakciju.": "A photo of a receipt or payment slip fills in the form and stays with the transaction.",
  "Otvaram račun…": "Opening the bill…",
  "Ukloni fotografiju": "Remove photo",
  "Otvori u drugom programu": "Open in another program",
  "Fotografija će se maknuti s ove transakcije na svim uređajima. Transakcija ostaje.":
    "The photo will be removed from this transaction on all devices. The transaction stays.",
  "Ova datoteka nije na ovom uređaju. Uređaj koji je ima poslat će je kad se sinkronizira.":
    "This file is not on this device. The device that has it will send it when it syncs.",
  "Prikaži lozinku": "Show password",
  "Lozinka": "Password",
  "Provjeravam…": "Checking…",
  "Promjena lozinke": "Change password",
  "Zaštita lozinkom": "Password protection",
  "Baza, nove sigurnosne kopije, računi i datoteke za sinkronizaciju bit će šifrirani jednom lozinkom. Na ovom uređaju aplikacija se i dalje otvara bez upisa lozinke, a kopija baze drugdje bez nje se ne može otvoriti.":
    "The database, new backups, bills and sync files will be encrypted with one password. On this device the app still opens without typing it, and a copy of the database cannot be opened elsewhere without it.",
  "Sadašnja lozinka": "Current password",
  "Nova lozinka": "New password",
  "Ponovi novu lozinku": "Repeat new password",
  "Predloži lozinku": "Suggest a password",
  "Najmanje {n} znakova. Nekoliko nasumičnih riječi lakše se pamti od znakova.":
    "At least {n} characters. A few random words are easier to remember than symbols.",
  "Lozinke nisu jednake.": "The passwords are not the same.",
  "Prvo ažuriraj aplikaciju na: {devices}. Starija verzija ne zna čitati zaštićenu mapu pa će se tamo sinkronizacija zaustaviti.":
    "First update the app on: {devices}. An older version cannot read a protected folder, so sync will stop there.",
  "Ostali povezani uređaji jednom će tražiti ovu lozinku.": "Your other connected devices will ask for this password once.",
  "OneDrive neko vrijeme čuva obrisane čitljive datoteke: poslije isprazni koš na onedrive.com.":
    "OneDrive keeps deleted readable files for a while: empty the recycle bin at onedrive.com afterwards.",
  "Ako je uključena sinkronizacija, PDF-ovi računa kopiraju se i u tvoju mapu za sinkronizaciju.":
    "If sync is on, bill PDFs are also copied to your sync folder.",
  "Dosadašnje kopije ostaju bez lozinke: u mapi {dir} i uz bazu (datoteke s „backup” u nazivu). Obriši ih sam ako ih ne želiš.":
    "Existing copies stay without a password: in the folder {dir} and next to the database (files with \"backup\" in their name). Delete them yourself if you do not want them.",
  "Dosadašnje kopije baze ostaju bez lozinke. Obriši ih sam ako ih ne želiš.":
    "Existing copies of the database stay without a password. Delete them yourself if you do not want them.",
  "Ponovno šifriraj i sve spremljene račune": "Also encrypt all saved bills again",
  "Potrebno je samo ako je netko drugi saznao staru lozinku i ima kopiju baze. Računi se tada ponovno šalju u mapu za sinkronizaciju. Starije sigurnosne kopije i dalje se otvaraju starom lozinkom.":
    "Needed only if someone else learned the old password and has a copy of the database. The bills are then sent to the sync folder again. Older backups still open with the old password.",
  "Lozinka je spremljena na sigurno mjesto. Izgubljena se ne može vratiti, a bez nje nema otvaranja na novom uređaju ni iz kopije.":
    "The password is stored in a safe place. A lost one cannot be recovered, and without it nothing opens on a new device or from a backup.",
  "Šifriram…": "Encrypting…",
  "Promijeni lozinku": "Change password",
  "Postavi lozinku": "Set password",
  "Uklanjanje lozinke": "Remove password",
  "Ukloni lozinku": "Remove password",
  "Uklanjam zaštitu…": "Removing protection…",
  "Baza, nove kopije i spremljeni računi opet će biti čitljivi svakome tko dođe do datoteka.":
    "The database, new backups and saved bills will again be readable by anyone who gets hold of the files.",
  "Isto vrijedi i za mapu za sinkronizaciju. Ostali uređaji pitat će želiš li lozinku ukloniti i na njima.":
    "The same goes for the sync folder. Your other devices will ask whether to remove the password there too.",
  "Uključena: baza je šifrirana": "On: the database is encrypted",
  "Isključena: bazu može otvoriti svatko tko dođe do datoteke": "Off: anyone who gets hold of the file can open the database",
  "Promijeni lozinku…": "Change password…",
  "Postavi lozinku…": "Set password…",
  "Ukloni lozinku…": "Remove password…",
  "Šifrirane su i nove sigurnosne kopije, spremljeni računi i datoteke za sinkronizaciju. Na ovom uređaju ključ čuva operacijski sustav, pa se lozinka upisuje samo na novom uređaju i pri promjeni ili uklanjanju.":
    "New backups, saved bills and sync files are encrypted too. On this device the operating system keeps the key, so the password is typed only on a new device and when it is changed or removed.",
  "Uz lozinku se kopija baze ne može otvoriti na drugom uređaju. Ovdje se aplikacija i dalje otvara bez upisa lozinke.":
    "With a password, a copy of the database cannot be opened on another device. Here the app still opens without typing it.",
  "Zaustavljeno": "Stopped",
  "Šaljem i preuzimam datoteke računa…": "Sending and fetching bill files…",
  "Nije preneseno datoteka: {n}. Pokušat će se ponovno.": "Files not transferred: {n}. They will be tried again.",
  "Na drugim uređajima čeka slanje datoteka: {n}": "Files waiting on other devices to be sent: {n}",
  "Sve datoteke računa su u mapi": "All bill files are in the folder",
  "Na drugom uređaju postavljena je nova lozinka. Upiši je ovdje da se sinkronizacija nastavi; njome će se zaštititi i baza na ovom uređaju.":
    "A new password was set on another device. Enter it here to continue syncing; it will also protect the database on this device.",
  "Upiši lozinku…": "Enter password…",
  "Na drugom uređaju uklonjena je lozinka i mapa više nije šifrirana. Ako to nije tvoja promjena, zadrži lozinku.":
    "The password was removed on another device and the folder is no longer encrypted. If that was not your doing, keep the password.",
  "Zadrži lozinku": "Keep password",
  "Ukloni i ovdje": "Remove here too",
  "Mapa za sinkronizaciju više nije označena kao šifrirana, a nijedan uređaj s lozinkom nije potvrdio da ju je uklonio. To se događa kad je lozinka uklonjena na uređaju s verzijom aplikacije do 0.9.0, ili kad je netko mijenjao mapu. Ništa nije ni primljeno ni poslano.":
    "The sync folder is no longer marked as encrypted, and no device with the password has confirmed removing it. This happens when the password was removed on a device with version 0.9.0 or older, or when someone changed the folder. Nothing was received or sent.",
  "Ako lozinku nisi uklonio ti, zadrži je: mapa se opet označava kao šifrirana, a čitljive datoteke u njoj se ne čitaju.":
    "If you did not remove the password, keep it: the folder is marked as encrypted again, and readable files in it are not read.",
  "Baza, nove kopije i spremljeni računi na ovom uređaju opet će biti čitljivi, a u mapu za sinkronizaciju ići će nešifrirani. Za potvrdu upiši lozinku.":
    "The database, new backups and saved bills on this device will be readable again, and they will go to the sync folder unencrypted. Enter the password to confirm.",
  "Zadržavanje lozinke": "Keep password",
  "Mapa će opet biti šifrirana, novim ključem iz iste lozinke. Ostali uređaji jednom će tražiti lozinku. Za potvrdu je upiši.":
    "The folder will be encrypted again, with a new key made from the same password. The other devices will ask for the password once. Enter it to confirm.",
  "Mapa više nije označena kao šifrirana, a lozinka nije potvrđeno uklonjena.": "The folder is no longer marked as encrypted, and the removal of the password is not confirmed.",
  "Tim putem idu i spremljeni računi (PDF-ovi i fotografije), pa se otvaraju na svim uređajima.":
    "Saved bills (PDFs and photos) travel the same way, so they open on all devices.",
  "Potvrdi": "Confirm",
  "Ako baza ima lozinku, imaju je i kopije. Spremljeni računi (mapa bills uz bazu) nisu u kopiji.":
    "If the database has a password, so do the backups. Saved bills (the bills folder next to the database) are not in the backup.",
  "Ključ je obrisan. S ostalih uređaja briše se kad se sinkroniziraju. Da više nigdje ne vrijedi, opozovi ga i kod pružatelja.":
    "The key was deleted. It is deleted from your other devices when they sync. To make it invalid everywhere, revoke it at the provider too.",
  "Ključ se, šifriran, sinkronizira na tvoje ostale uređaje; na svakom posebno uključuješ slanje fotografija.":
    "The key syncs, encrypted, to your other devices; you turn on sending photos on each of them separately.",
  "Ključ ostaje na ovom uređaju. Na ostale se sinkronizira samo kad je baza zaštićena lozinkom.":
    "The key stays on this device. It syncs to the others only when the database is protected by a password.",
  "API ključ briše se sa svih tvojih sinkroniziranih uređaja, a AI obrada računa se isključuje.":
    "The API key is deleted from all your synced devices, and AI receipt reading is turned off.",
  // Errors from @money/db and src-tauri (vault.rs, crypt.rs, files.rs)
  "Datoteka group.json u mapi za sinkronizaciju ne može se pročitati.": "The file group.json in the sync folder cannot be read.",
  "Mapa za sinkronizaciju još nije cijela preuzeta. Pokušaj ponovno za koju minutu.":
    "The sync folder has not been downloaded completely yet. Try again in a few minutes.",
  "Snimka baze ne odgovara zaštiti mape za sinkronizaciju.": "The snapshot of the database does not match the protection of the sync folder.",
  "Mapa za sinkronizaciju zaštićena je lozinkom postavljenom na drugom uređaju.": "The sync folder is protected by a password set on another device.",
  "Na drugom uređaju uklonjena je lozinka.": "The password was removed on another device.",
  "Mapa za sinkronizaciju više nije označena kao zaštićena, a nema potvrde da je lozinka uklonjena.":
    "The sync folder is no longer marked as protected, and there is no proof that the password was removed.",
  "Nema potvrde da je lozinka uklonjena na drugom uređaju.": "There is no proof that the password was removed on another device.",
  "Prvo dovrši promjenu lozinke na ovom uređaju.": "First finish the change of password on this device.",
  "Baza je zaštićena lozinkom.": "The database is protected by a password.",
  "Baza je zaključana.": "The database is locked.",
  "Baza nije otvorena.": "The database is not open.",
  "Lozinka nije točna.": "The password is not correct.",
  "Lozinka mora imati barem 12 znakova.": "The password must have at least 12 characters.",
  "Bazu koristi drugi program. Zatvori ga i pokušaj ponovno.": "Another program is using the database. Close it and try again.",
  "Baza je oštećena: {result}": "The database is damaged: {result}",
  "Kopija baze ne odgovara izvorniku.": "The copy of the database does not match the original.",
  "Nova datoteka baze ne može se otvoriti, vraćena je prijašnja.": "The new database file cannot be opened; the previous one was put back.",
  "Datoteka već postoji.": "The file already exists.",
  "Neispravan ključ sinkronizacije.": "Invalid sync key.",
  "Neispravan ključ snimke.": "Invalid snapshot key.",
  "Na ovom uređaju nema ključa mape za sinkronizaciju. Upiši lozinku ponovno.": "This device does not have the key of the sync folder. Enter the password again.",
  "Šifriranje datoteke nije uspjelo.": "Encrypting the file failed.",
  "Datoteka je šifrirana drugim ključem.": "The file is encrypted with another key.",
  "Šifrirana datoteka je oštećena ili zamijenjena.": "The encrypted file is damaged or was replaced.",
  "Na mjestu ove datoteke je datoteka druge baze iz iste mape. Ukloni je ovdje i dodaj ponovno.":
    "A file of another database in the same folder is in this file's place. Remove it here and add it again.",
  "Ključ ove datoteke još nije stigao s drugog uređaja.": "The key of this file has not arrived from the other device yet.",
  "Preuzeta datoteka računa nije ispravna.": "The downloaded bill file is not valid.",
};
