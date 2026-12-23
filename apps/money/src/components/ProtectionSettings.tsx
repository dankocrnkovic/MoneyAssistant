import { useEffect, useState } from "react";
import type { Db } from "@money/db";
import { protectionOf } from "../db.ts";
import { onSyncStatus } from "../sync.ts";
import { t } from "../i18n/index.ts";
import { RemovePasswordDialog, SetPasswordDialog } from "./PasswordDialogs.tsx";

/** Settings card: the password of the database, its backups, bills and sync (docs/09-zastita-lozinkom.md). */
export function ProtectionSettings({ db, dbPath }: { db: Db; dbPath: string }) {
  const [dialog, setDialog] = useState<"set" | "remove" | null>(null);
  const [on, setOn] = useState(() => protectionOf(dbPath) !== null);
  const refresh = () => setOn(protectionOf(dbPath) !== null);
  // Also changed from the sync card, when another device set or removed it.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => onSyncStatus(refresh), [dbPath]);
  const done = () => {
    setDialog(null);
    refresh();
  };
  return (
    <div className="card">
      <h2>{t("Zaštita lozinkom")}</h2>
      <div className="settings-row">
        <span className="settings-label">{t("Stanje")}</span>
        <span>{on ? t("Uključena: baza je šifrirana") : t("Isključena: bazu može otvoriti svatko tko dođe do datoteke")}</span>
      </div>
      <div className="settings-row">
        <span className="settings-label" />
        <div className="form-inline">
          <button className={"btn" + (on ? "" : " primary")} onClick={() => setDialog("set")}>{on ? t("Promijeni lozinku…") : t("Postavi lozinku…")}</button>
          {on && <button className="btn" onClick={() => setDialog("remove")}>{t("Ukloni lozinku…")}</button>}
        </div>
      </div>
      <p className="muted small-note">
        {on
          ? t("Šifrirane su i nove sigurnosne kopije, spremljeni računi i datoteke za sinkronizaciju. Na ovom uređaju ključ čuva operacijski sustav, pa se lozinka upisuje samo na novom uređaju i pri promjeni ili uklanjanju.")
          : t("Uz lozinku se kopija baze ne može otvoriti na drugom uređaju. Ovdje se aplikacija i dalje otvara bez upisa lozinke.")}
      </p>
      {dialog === "set" && <SetPasswordDialog db={db} dbPath={dbPath} onDone={done} onClose={() => setDialog(null)} />}
      {dialog === "remove" && <RemovePasswordDialog db={db} dbPath={dbPath} onDone={done} onClose={() => setDialog(null)} />}
    </div>
  );
}
