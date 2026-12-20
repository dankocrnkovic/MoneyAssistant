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
  "Još nijedan. Na drugom računalu: Nova baza iz mape…": "None yet. On another computer: New database from folder…",
  "Sukobi": "Conflicts",
  "{n} izmjena nije primijenjeno jer je ovdje postojala novija.": "{n} changes were not applied because a newer one existed here.",
  "Očisti popis": "Clear list",
  "Sinkroniziraj sada": "Sync now",
  "Isključi": "Turn off",
  "Nova baza iz mape…": "New database from folder…",
  "Uključi: odaberi mapu…": "Turn on: choose folder…",
  "Preuzimam…": "Downloading…",
  "Svaki uređaj ima svoju bazu, a kroz mapu na OneDriveu ili Google Driveu putuju samo promjene. Na svim uređajima odaberi istu mapu, npr. OneDrive\\Apps\\Money Assistant. Bazu ne drži u toj mapi. Drugo računalo počinje s Nova baza iz mape… Podaci idu samo u tvoj oblak.":
    "Each device has its own database; only changes travel through a folder in OneDrive or Google Drive. Choose the same folder on every device, e.g. OneDrive\\Apps\\Money Assistant. Do not keep the database in that folder. Another computer starts with New database from folder… Data goes only to your own cloud.",
  // sync.ts and the database layer
  "U mapi još nema snimke baze. Uključi sinkronizaciju prvo na računalu koje ima bazu.":
    "The folder has no snapshot of the database yet. Turn on sync first on the computer that has the database.",
  "U ovoj mapi sinkronizira se druga baza.": "This folder is used to sync another database.",
  "Baza nema podatke za sinkronizaciju.": "The database has no sync data.",
};
