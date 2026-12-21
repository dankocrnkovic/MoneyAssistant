import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Db, SqlValue } from "@money/db";
import { importMoney, type ImportStats } from "@money/import-mny";
import { verifyImport, type VerifyResult } from "@money/import-mny/verify";
import { openDb } from "../db.ts";
import { Amount } from "../format.tsx";
import { t, tError } from "../i18n/index.ts";

type Step = "idle" | "pick" | "export" | "convert" | "verify" | "done" | "error";

/** Read-only Db over the temporary raw tables made by the Rust command mny_export. */
function rawDb(path: string): Db {
  const refuse = () => Promise.reject(new Error("read-only"));
  return {
    select: <T,>(sql: string, params: readonly SqlValue[] = []) => invoke<T[]>("raw_select", { path, sql, params: [...params] }),
    execute: refuse,
    batch: refuse,
  };
}

async function pickMny(): Promise<string | null> {
  const { open } = await import("@tauri-apps/plugin-dialog");
  const r = await open({ multiple: false, directory: false, filters: [{ name: "Microsoft Money", extensions: ["mny"] }] });
  return typeof r === "string" ? r : null;
}

async function pickTarget(mnyPath: string): Promise<string | null> {
  const { save } = await import("@tauri-apps/plugin-dialog");
  const r = await save({
    defaultPath: mnyPath.replace(/\.mny$/i, ".db"),
    filters: [{ name: t("Money Assistant baza"), extensions: ["db"] }],
  });
  return r ?? null;
}

/**
 * Imports a Microsoft Money file into a new database: pick the .mny, pick where the new
 * database goes, then export (Java), convert and verify against Money's own figures.
 */
export function MnyImport({ onOpen, onCancel }: { onOpen: (dbPath: string) => void; onCancel?: () => void }) {
  const [step, setStep] = useState<Step>("idle");
  const [mny, setMny] = useState<string | null>(null);
  const [target, setTarget] = useState<string | null>(null);
  const [needPassword, setNeedPassword] = useState(false);
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ stats: ImportStats; verify: VerifyResult } | null>(null);

  const run = async (mnyPath: string, targetPath: string, pwd: string | null) => {
    setError(null);
    setNeedPassword(false);
    let rawPath: string | null = null;
    try {
      setStep("export");
      try {
        rawPath = await invoke<string>("mny_export", { mnyPath, password: pwd });
      } catch (e) {
        const msg = String(e);
        if (msg === "MNY_PASSWORD") {
          setNeedPassword(true);
          setError(pwd ? t("Lozinka nije ispravna.") : null);
          setStep("pick");
          return;
        }
        if (msg === "MNY_TOOLS_MISSING") {
          throw new Error(t("Za uvoz treba Java i biblioteke za čitanje Money datoteka (u razvoju: tools/jdk, tools/lib i tools/mny-export/classes)."));
        }
        throw new Error(msg);
      }
      setStep("convert");
      const db = await openDb(targetPath);
      const [{ n }] = await db.select<{ n: number }>(
        "SELECT count(*) AS n FROM sqlite_master WHERE type = 'table' AND name = 'txn'");
      if (n > 0 && (await db.select<{ c: number }>("SELECT count(*) AS c FROM txn"))[0].c > 0) {
        throw new Error(t("Odabrana datoteka već sadrži podatke. Za uvoz odaberi novu datoteku."));
      }
      const raw = rawDb(rawPath);
      const stats = await importMoney(raw, db);
      setStep("verify");
      const verify = await verifyImport(raw, db);
      setResult({ stats, verify });
      setStep("done");
    } catch (e) {
      setError(tError(e));
      setStep("error");
    } finally {
      if (rawPath) await invoke("raw_close", { path: rawPath }).catch(() => undefined);
    }
  };

  const start = async () => {
    setError(null);
    const m = await pickMny();
    if (!m) return;
    const tp = await pickTarget(m);
    if (!tp) return;
    setMny(m);
    setTarget(tp);
    setPassword("");
    await run(m, tp, null);
  };

  const busy = step === "export" || step === "convert" || step === "verify";
  const steps: { id: Step; label: string }[] = [
    { id: "export", label: t("Čitam Money datoteku") },
    { id: "convert", label: t("Pretvaram u novu bazu") },
    { id: "verify", label: t("Provjeravam salda, ponavljajuće stavke i budžet") },
  ];
  const order: Step[] = ["export", "convert", "verify", "done"];

  return (
    <div className="mny-import">
      {step === "idle" && (
        <>
          <p className="muted">{t("Odaberi .mny datoteku i mjesto za novu bazu. Money datoteka se samo čita i ne mijenja se.")}</p>
          <div className="modal-actions">
            {onCancel && <button className="btn" onClick={onCancel}>{t("Odustani")}</button>}
            <button className="btn primary" onClick={() => void start()}>{t("Odaberi .mny datoteku…")}</button>
          </div>
        </>
      )}

      {step !== "idle" && mny && (
        <div className="mny-paths">
          <span className="muted">{t("Iz")}</span><code title={mny}>{mny}</code>
          <span className="muted">{t("U")}</span><code title={target ?? ""}>{target}</code>
        </div>
      )}

      {needPassword && mny && target && (
        <form className="mny-password" onSubmit={(e) => { e.preventDefault(); void run(mny, target, password); }}>
          <label htmlFor="mny-pwd">{t("Money datoteka je zaštićena lozinkom.")}</label>
          <div className="form-inline">
            <input id="mny-pwd" className="cell" type="password" autoFocus value={password} onChange={(e) => setPassword(e.target.value)} />
            <button className="btn primary" type="submit" disabled={!password}>{t("Nastavi")}</button>
          </div>
        </form>
      )}

      {(busy || step === "done") && (
        <ol className="mny-steps">
          {steps.map((s) => {
            const state = order.indexOf(step) > order.indexOf(s.id) ? "done" : step === s.id ? "active" : "todo";
            return (
              <li key={s.id} className={state}>
                <span className="mny-dot" aria-hidden="true">{state === "done" ? "✓" : state === "active" ? "…" : ""}</span>
                {s.label}
              </li>
            );
          })}
        </ol>
      )}

      {error && <p className="error">{error}</p>}

      {step === "done" && result && target && (
        <>
          <div className={"mny-result" + (result.verify.errors.length ? " warn" : "")}>
            <b>{result.verify.errors.length
              ? t("Uvoz je gotov, ali {n} od {total} provjera ne odgovara Money-u.", { n: result.verify.errors.length, total: result.verify.checks })
              : t("Uvoz je gotov. Provjera prošla: {n} usporedbi s podacima iz Money-a.", { n: result.verify.checks })}</b>
            <span className="muted">
              {t("Računi {accounts} · transakcije {transactions} · ponavljajuće stavke {recurring} · stavke portfelja {holdings}", {
                accounts: result.stats.accounts, transactions: result.stats.transactions,
                recurring: result.stats.recurringActive, holdings: result.stats.holdings,
              })}
            </span>
            {result.verify.errors.length > 0 && (
              <ul className="mny-errors">{result.verify.errors.slice(0, 8).map((e) => <li key={e}>{e}</li>)}</ul>
            )}
          </div>
          {result.stats.unknownSchedules.length > 0 && (
            <div className="mny-result warn">
              <b>{t("Neke ponavljajuće stavke imaju raspored koji uvoz još ne poznaje.")}</b>
              <span className="muted">
                {t("Uvezene su kao završene i ne pojavljuju se u Nadolazećem. Ako ih još trebaš, dodaj ih ponovno kao nove ponavljajuće stavke.")}
              </span>
              <ul className="mny-errors">
                {result.stats.unknownSchedules.map((u, i) => (
                  <li key={i}>{u.name || t("(bez primatelja)")} · <Amount cents={u.amount} /> · {t("Money kod {code}", { code: u.code })}</li>
                ))}
              </ul>
            </div>
          )}
          <div className="modal-actions">
            <button className="btn primary" autoFocus onClick={() => onOpen(target)}>{t("Otvori uvezenu bazu")}</button>
          </div>
        </>
      )}

      {step === "error" && (
        <div className="modal-actions">
          {onCancel && <button className="btn" onClick={onCancel}>{t("Zatvori")}</button>}
          <button className="btn" onClick={() => void start()}>{t("Pokušaj ponovno…")}</button>
        </div>
      )}
    </div>
  );
}
