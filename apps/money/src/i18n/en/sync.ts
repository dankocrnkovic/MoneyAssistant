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
  "OneDrive: Apps/Money Assistant": "OneDrive: Apps/Money Assistant",
  "Još nijedan.": "None yet.",
  "OneDrive": "OneDrive",
  "Odjavi se iz OneDrivea": "Sign out of OneDrive",
  "Nova baza iz OneDrivea": "New database from OneDrive",
  "Nisi prijavljen.": "Not signed in.",
  "Prijavi se u OneDrive": "Sign in to OneDrive",
  "Prijava u OneDrive je istekla. Ponovno se prijavi u Postavkama.": "The OneDrive sign-in has expired. Sign in again in Settings.",
  "Prijava je prekinuta.": "Sign-in was cancelled.",
  "Prijava u Microsoft nije uspjela: {error}": "Microsoft sign-in failed: {error}",
  "Nisi prijavljen u OneDrive.": "You are not signed in to OneDrive.",
  "Nema tokena za OneDrive.": "No OneDrive token.",
  "Prijava nije uspjela.": "Sign-in failed.",
  "OneDrive nije dostupan: {error}": "OneDrive is not reachable: {error}",
  "Datoteka u OneDriveu ne postoji.": "The file does not exist in OneDrive.",
  "Prijavljujem…": "Signing in…",
  "Dovrši prijavu u pregledniku…": "Finish signing in in the browser…",
  "Odustani od prijave": "Cancel the sign-in",
  "Ponovno se prijavi": "Sign in again",
  "Pokušaj ponovno": "Try again",
  "Ova se mapa može sinkronizirati i izravno, uz prijavu u Microsoft. Tada program OneDrive na ovom računalu više nije potreban, a promjene ne čekaju na njega.":
    "This folder can also sync directly, after you sign in to Microsoft. The OneDrive program is then no longer needed on this computer, and changes do not wait for it.",
  "Poveži izravno s OneDriveom": "Connect directly to OneDrive",
  "Provjeravam što je u OneDriveu…": "Checking what is in OneDrive…",
  "U ovom OneDriveu još nema baze. Uključi sinkronizaciju prvo na računalu, istim računom.":
    "This OneDrive has no database yet. Turn on sync on the computer first, with the same account.",
  "U ovom OneDriveu još nema baze. Uključi sinkronizaciju da se pošalje ova.": "This OneDrive has no database yet. Turn on sync to send this one.",
  "Ova je baza već u OneDriveu.": "This database is already in OneDrive.",
  "U OneDriveu je baza s drugog uređaja. Preuzmi je kao novu bazu; ova ostaje kakva jest.":
    "OneDrive has a database from another device. Download it as a new database; this one stays as it is.",
  "Uključi sinkronizaciju": "Turn on sync",
  "Napredno: bez prijave, kroz mapu na disku": "Advanced: without signing in, through a folder on disk",
  "Za mapu koju sinkronizira neki drugi program (Dropbox, Google Drive, NAS). Mobitel takvu mapu ne može koristiti. Bazu ne drži u toj mapi.":
    "For a folder that another program syncs (Dropbox, Google Drive, a NAS). The phone cannot use such a folder. Do not keep the database in it.",
  "Svaki uređaj ima svoju bazu, a kroz ovu mapu putuju samo promjene. Bazu ne drži u njoj.":
    "Each device has its own database, and only changes travel through this folder. Do not keep the database in it.",
  "Svaki uređaj ima svoju bazu, a kroz mapu Apps/Money Assistant u tvom OneDriveu putuju samo promjene. Na svakom se uređaju prijavi istim Microsoftovim računom. Podaci idu samo u tvoj OneDrive.":
    "Each device has its own database, and only changes travel through the folder Apps/Money Assistant in your OneDrive. Sign in with the same Microsoft account on every device. Data goes only to your OneDrive.",
  "U OneDriveu ovog računa nema ove baze. Prijavi se računom koji koristi program OneDrive.":
    "This account's OneDrive does not have this database. Sign in with the account that the OneDrive program uses.",
  "Program OneDrive još šalje datoteke. Pokušaj ponovno za koju minutu.": "The OneDrive program is still sending files. Try again in a few minutes.",
  "Prijavi se računom koji ova baza već koristi: {account}": "Sign in with the account this database already uses: {account}",
  "Microsoft je odbio prijavu ({code}).": "Microsoft refused the sign-in ({code}).",
  "Nema slobodnog porta za prijavu.": "There is no free port for the sign-in.",
};
