/** Sync between devices (Settings, components/SyncSettings.tsx, sync.ts, @money/db sync.ts). */
export const sync: Record<string, string> = {
  "Sinkronizacija s drugim uređajima": "Sync with other devices",
  "Mapa": "Folder",
  "Stanje": "Status",
  "Sinkroniziram…": "Syncing…",
  "Sinkronizirano {time}": "Synced {time}",
  "Još nije sinkronizirano": "Not synced yet",
  "promjena za slanje: {n}": "changes to send: {n}",
  "Ovaj uređaj dugo nije bio sinkroniziran i u mapi više nema svih promjena. Napravi novu bazu iz mape (gumb dolje); promjene s ovog uređaja već su poslane.":
    "This device has not synced for a long time and the folder no longer has all changes. Make a new database from the folder (button below); this device's changes have already been sent.",
  "Drugi uređaj ima noviju verziju aplikacije. Ažuriraj aplikaciju da primiš njegove promjene.":
    "Another device has a newer version of the app. Update the app to receive its changes.",
  "Drugi uređaji": "Other devices",
  "{name}, zadnje javljanje {time}": "{name}, last seen {time}",
  "Ukloni s popisa": "Remove from list",
  "Ukloni uređaj s popisa": "Remove device from list",
  "Uređaj {name} (zadnje javljanje {time}) nestat će s popisa na svim uređajima. Njegove izmjene i tvoji podaci ostaju. Ako se opet sinkronizira, vratit će se na popis.":
    "{name} (last seen {time}) will disappear from the list on all devices. Its changes and your data stay. If it syncs again, it comes back to the list.",
  "Time mu se ne oduzima pristup. Ako je uređaj izgubljen, ukloni aplikaciju u svom Microsoft ili Google računu.":
    "This does not take away its access. If the device is lost, remove the app in your Microsoft or Google account.",
  "Sukobi": "Conflicts",
  "{n} izmjena nije primijenjeno jer je ovdje postojala novija.": "{n} changes were not applied because a newer one existed here.",
  "Očisti popis": "Clear list",
  "Sinkroniziraj sada": "Sync now",
  "Isključi": "Turn off",
  "Nova baza iz mape…": "New database from folder…",
  "Uključi: odaberi mapu…": "Turn on: choose folder…",
  "Preuzimam…": "Downloading…",
  // sync.ts and the database layer
  "U mapi još nema snimke baze. Uključi sinkronizaciju prvo na računalu koje ima bazu.":
    "The folder has no snapshot of the database yet. Turn on sync first on the computer that has the database.",
  "U ovoj mapi sinkronizira se druga baza.": "This folder is used to sync another database.",
  "Baza nema podatke za sinkronizaciju.": "The database has no sync data.",
  "Još nijedan.": "None yet.",
  "Prijava u OneDrive je istekla. Ponovno se prijavi u Postavkama.": "The OneDrive sign-in has expired. Sign in again in Settings.",
  "Prijava je prekinuta.": "Sign-in was cancelled.",
  "Prijava u Microsoft nije uspjela: {error}": "Microsoft sign-in failed: {error}",
  "Nisi prijavljen u OneDrive.": "You are not signed in to OneDrive.",
  "Nema tokena za OneDrive.": "No OneDrive token.",
  "Prijava nije uspjela.": "Sign-in failed.",
  "OneDrive nije dostupan: {error}": "OneDrive is not reachable: {error}",
  "Datoteka u OneDriveu ne postoji.": "The file does not exist in OneDrive.",
  "Microsoft je aplikaciji dao mapu „{found}” umjesto „Apps/Money Assistant”.": "Microsoft gave the app the folder “{found}” instead of “Apps/Money Assistant”.",
  "Sinkronizacija kroz OneDrive je zaustavljena da se podaci ne podijele u dvije mape.":
    "Sync through OneDrive has stopped, so that the data is not split between two folders.",
  "Prijavljujem…": "Signing in…",
  "Dovrši prijavu u pregledniku…": "Finish signing in in the browser…",
  "Odustani od prijave": "Cancel the sign-in",
  "Ponovno se prijavi": "Sign in again",
  "Pokušaj ponovno": "Try again",
  "Ova se mapa može sinkronizirati i izravno, uz prijavu u Microsoft. Tada program OneDrive na ovom računalu više nije potreban, a promjene ne čekaju na njega.":
    "This folder can also sync directly, after you sign in to Microsoft. The OneDrive program is then no longer needed on this computer, and changes do not wait for it.",
  "Poveži izravno s OneDriveom": "Connect directly to OneDrive",
  "Uključi sinkronizaciju": "Turn on sync",
  "Napredno: bez prijave, kroz mapu na disku": "Advanced: without signing in, through a folder on disk",
  "Svaki uređaj ima svoju bazu, a kroz ovu mapu putuju samo promjene. Bazu ne drži u njoj.":
    "Each device has its own database, and only changes travel through this folder. Do not keep the database in it.",
  "U OneDriveu ovog računa nema ove baze. Prijavi se računom koji koristi program OneDrive.":
    "This account's OneDrive does not have this database. Sign in with the account that the OneDrive program uses.",
  "Program OneDrive još šalje datoteke. Pokušaj ponovno za koju minutu.": "The OneDrive program is still sending files. Try again in a few minutes.",
  "Prijavi se računom koji ova baza već koristi: {account}": "Sign in with the account this database already uses: {account}",
  "Microsoft je odbio prijavu ({code}).": "Microsoft refused the sign-in ({code}).",
  "Nema slobodnog porta za prijavu.": "There is no free port for the sign-in.",
  // The clouds: {cloud} is OneDrive or Google Drive
  "Prijavi se u {cloud}": "Sign in to {cloud}",
  "Odjavi se": "Sign out",
  "Koristi se samo jedan oblak. Za ovaj se prvo odjavi iz {cloud}a.": "Only one cloud is used at a time. For this one, first sign out of {cloud}.",
  "Nova baza iz {cloud}a": "New database from {cloud}",
  "Dostupan je i {cloud}, ali koristi se samo jedan oblak. Za prelazak prvo sinkroniziraj sve uređaje. Zatim se na računalu odjavi, prijavi u {cloud} i uključi sinkronizaciju. Nakon toga se na mobitelu i ostalim uređajima odjavi, prijavi u {cloud} i preuzmi novu bazu.":
    "{cloud} is available too, but only one cloud is used at a time. To move, first sync all devices. Then, on a computer, sign out, sign in to {cloud} and turn on sync. After that, on your phone and other devices, sign out, sign in to {cloud} and download a new database.",
  "Provjeravam što je na računu…": "Checking what the account has…",
  "Ova je baza već na ovom računu.": "This database is already in this account.",
  "Baza na računu zaštićena je lozinkom; tražit će se pri preuzimanju.": "The database on the account is protected by a password; you will be asked for it when you download it.",
  "Baza na računu nije zaštićena lozinkom. Ako si je zaštitio lozinkom, nemoj je preuzimati: netko je mijenjao mapu.":
    "The database on the account is not protected by a password. If you protected it with one, do not download it: someone has changed the folder.",
  "Na ovom je računu baza s drugog uređaja. Preuzmi je kao novu bazu; ova ostaje kakva jest.":
    "This account has a database from another device. Download it as a new database; this one stays as it is.",
  "Na ovom računu još nema baze. Uključi sinkronizaciju prvo na računalu, istim računom.":
    "This account has no database yet. Turn on sync on the computer first, with the same account.",
  "Na ovom računu još nema baze. Uključi sinkronizaciju da se pošalje ova.": "This account has no database yet. Turn on sync to send this one.",
  "Na ovom računu još nema baze. Ova se već sinkronizirala na drugom mjestu: ako je uključiš ovdje, na ostalim uređajima treba preuzeti novu bazu odavde.":
    "This account has no database yet. This one already synced somewhere else: if you turn it on here, the other devices must download a new database from here.",
  "Za mapu koju sinkronizira neki drugi program (npr. Dropbox ili NAS). Mobitel takvu mapu ne može koristiti. Bazu ne drži u toj mapi.":
    "For a folder that another program syncs (such as Dropbox or a NAS). The phone cannot use such a folder. Do not keep the database in it.",
  "Svaki uređaj ima svoju bazu, a kroz tvoj oblak putuju samo promjene. Na svim uređajima koristi isti oblak i isti račun. Podaci ne idu nikamo drugdje.":
    "Each device has its own database, and only changes travel through your cloud. Use the same cloud and the same account on all devices. Data goes nowhere else.",
  "Ovu mapu aplikacija koristi izravno. Umjesto mape na disku odaberi prijavu u Google Drive.":
    "The app uses this folder directly. Choose to sign in to Google Drive instead of the folder on disk.",
  "Prijava u Google Drive je istekla. Ponovno se prijavi u Postavkama.": "The Google Drive sign-in has expired. Sign in again in Settings.",
  "Nisi prijavljen u Google Drive.": "You are not signed in to Google Drive.",
  "Prijava u Google nije uspjela: {error}": "Google sign-in failed: {error}",
  "Google Drive nije dostupan: {error}": "Google Drive is not reachable: {error}",
  "Aplikacija nema dopuštenje za Google Drive. Ponovno se prijavi i dopusti pristup.":
    "The app is not allowed to use Google Drive. Sign in again and allow access.",
  "Na Google Driveu nema dovoljno mjesta.": "There is not enough space in Google Drive.",
  "Datoteka na Google Driveu ne postoji.": "The file does not exist in Google Drive.",
  "Google Drive: slanje nije uspjelo.": "Google Drive: the upload failed.",
  "Ova verzija aplikacije nema prijavu u Google Drive.": "This build of the app cannot sign in to Google Drive.",
  "Ovaj uređaj nema usluge Google Play ili ih treba ažurirati.": "This device has no Google Play services, or they need an update.",
};
