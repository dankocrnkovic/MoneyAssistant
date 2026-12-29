import { Fragment, useCallback, useEffect, useState } from "react";
import { todayIso } from "@money/core";
import {
  countBillsToHandle, enterAutoEntries, listAccounts, listCategoryTree, migrate, portfolioValue, repairCategoryRoots, seedNewDatabase, startBillsSeen,
  type AccountSummary, type Db, type RecurringDraft,
} from "@money/db";
import { Amount, formatDate } from "./format.tsx";
import { mobileDbPath, dbLabel, DbLockedError, openDb, unlockDb, pickDbFile, pickNewDbFile, storeDbPath, storedDbPath, inTauri, onMobile } from "./db.ts";
import { Settings } from "./views/Settings.tsx";
import { AccountDialog } from "./components/AccountDialog.tsx";
import { AccountSettingsDialog } from "./components/AccountSettingsDialog.tsx";
import { ClosingDialog, useClosing } from "./components/ClosingDialog.tsx";
import { DeleteAccountDialog } from "./components/DeleteAccountDialog.tsx";
import { Icon } from "./components/Icon.tsx";
import { MnyImport } from "./components/MnyImport.tsx";
import { FileViewerHost } from "./components/FileViewer.tsx";
import { AskPassword, PasswordForm } from "./components/PasswordDialogs.tsx";
import { convertBills } from "./files.ts";
import { loadSettings, rememberDb } from "./settings.ts";
import {
  availableClouds, cancelCloudSignIn, CLOUDS, cloudSignIn, databaseFromCloud, onSyncStatus, startAutoSync, syncFolder, type Cloud,
} from "./sync.ts";
import { starterCategories } from "./starter.ts";
import { scanOnStartup } from "./bills/scan.ts";
import { Bills } from "./views/Bills.tsx";
import { getLang, LANGUAGES, setLang, t, tError } from "./i18n/index.ts";
import { Sidebar, type View } from "./Sidebar.tsx";
import { AccountsList, BottomNav, MoreMenu } from "./BottomNav.tsx";
import { useNarrow } from "./narrow.ts";
import { onHistoryView, pushView, startViews } from "./navHistory.ts";
import { Register } from "./views/Register.tsx";
import { Upcoming } from "./views/Upcoming.tsx";
import { Budget } from "./views/Budget.tsx";
import { CashFlow } from "./views/CashFlow.tsx";
import { Home } from "./views/Home.tsx";
import { Portfolio } from "./views/Portfolio.tsx";
import { refreshPricesIfStale } from "./quotes.ts";
import { UpdateToast } from "./components/UpdateToast.tsx";
import { checkForUpdateOnce, type AvailableUpdate } from "./updates.ts";
import { Categories } from "./views/Categories.tsx";
import { Analytics } from "./views/Analytics.tsx";
import { Payees } from "./views/Payees.tsx";

/** Migration runs once per database per app session (effects may run twice in dev). */
const migrations = new Map<string, Promise<number>>();
function migrateOnce(path: string, db: Db, backupPath: string): Promise<number> {
  let p = migrations.get(path);
  if (!p) migrations.set(path, (p = migrate(db, { backupPath })));
  return p;
}

/** Price refresh runs once per database per app session, in the background. */
const priceRuns = new Map<string, Promise<unknown>>();
function refreshPricesOnce(path: string, db: Db, done: () => void) {
  if (priceRuns.has(path)) return;
  priceRuns.set(path, refreshPricesIfStale(db).then((r) => r && done(), (e) => console.warn("Prices not refreshed", e)));
}

/** Bills from mail: looked for once per database per app session, in the background. */
const billScans = new Map<string, Promise<unknown>>();
function scanBillsOnce(path: string, db: Db, done: (found: number, linked: number) => void) {
  if (billScans.has(path)) return;
  billScans.set(path, scanOnStartup(db, path).then(
    (bills) => bills && done(bills.length, bills.filter((b) => b.status === "linked").length),
    (e) => console.warn("Mail scan failed", e),
  ));
}

/** Auto-entry runs once per database per app session (effects may run twice in dev). */
const autoEntryRuns = new Map<string, Promise<RecurringDraft[]>>();
function autoEnterOnce(path: string, db: Db): Promise<RecurringDraft[]> {
  let p = autoEntryRuns.get(path);
  if (!p) autoEntryRuns.set(path, (p = enterAutoEntries(db, todayIso())));
  return p;
}

/** The screen shown, kept across a remount (switching the language re-creates the app). */
let lastView: { path: string; view: View } | null = null;

export default function App() {
  const [dbPath, setDbPath] = useState<string | null>(storedDbPath);
  const [db, setDb] = useState<Db | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The database is encrypted and this device does not have its key. */
  const [locked, setLocked] = useState(false);
  /** Opens the same path again after it was unlocked. */
  const [attempt, setAttempt] = useState(0);
  const [accounts, setAccounts] = useState<AccountSummary[]>([]);
  const [view, setViewState] = useState<View>({ kind: "home" });
  const [version, setVersion] = useState(0);
  const [autoEntered, setAutoEntered] = useState<RecurringDraft[]>([]);
  const [portfolio, setPortfolio] = useState<number | null>(null);
  const [billsToHandle, setBillsToHandle] = useState(0);
  const [addingAccount, setAddingAccount] = useState(false);
  const [settingsFor, setSettingsFor] = useState<AccountSummary | null>(null);
  const [deletingAccount, setDeletingAccount] = useState<AccountSummary | null>(null);
  const [billsFound, setBillsFound] = useState<{ found: number; linked: number } | null>(null);
  const [newVersion, setNewVersion] = useState<AvailableUpdate | null>(null);
  // A phone-sized screen has a bottom navigation bar instead of the sidebar.
  const narrow = useNarrow();
  /** Opens a screen; Back returns to the one before (navHistory.ts). */
  const setView = useCallback((v: View) => {
    setViewState(v);
    pushView(v);
    if (dbPath) lastView = { path: dbPath, view: v };
  }, [dbPath]);
  // Back (or Forward) to a screen opened before.
  useEffect(() => onHistoryView((v) => {
    setViewState(v as View);
    if (dbPath) lastView = { path: dbPath, view: v as View };
  }), [dbPath]);
  useEffect(() => {
    if (db) portfolioValue(db).then((p) => setPortfolio(p.value), () => setPortfolio(null));
    if (db) countBillsToHandle(db).then(setBillsToHandle, () => setBillsToHandle(0));
  }, [db, version]);

  useEffect(() => {
    if (!dbPath) return;
    let alive = true;
    setError(null);
    setLocked(false);
    // Opening should take a moment; if it does not finish, say so instead of waiting forever.
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(t("Otvaranje baze traje predugo. Zatvori i ponovno pokreni aplikaciju."))), 30000));
    Promise.race([openDb(dbPath), timeout])
      .then(async (d) => {
        // Schema updates; an existing database is backed up next to itself first.
        const stamp = new Date().toISOString().slice(0, 19).replace(/[-:T]/g, "");
        await migrateOnce(dbPath, d, `${dbPath.replace(/\.db$/i, "")}.backup-${stamp}.db`);
        await startBillsSeen(d);
        // A brand-new file gets the category roots and a starter set of categories.
        const [{ n }] = await d.select<{ n: number }>("SELECT (SELECT count(*) FROM category) + (SELECT count(*) FROM account) AS n");
        if (n === 0) {
          const s = starterCategories();
          await seedNewDatabase(d, s.roots, s.categories);
        } else {
          await repairCategoryRoots(d).catch((e) => console.error("Main category groups not repaired", e));
        }
        // Like Money: due recurring items marked for automatic entry are entered on open.
        const entered = await autoEnterOnce(dbPath, d).catch((e) => {
          console.error("Automatic entry failed", e);
          return [] as RecurringDraft[];
        });
        if (alive && entered.length) setAutoEntered(entered);
        const accs = await listAccounts(d);
        if (!alive) return;
        rememberDb(dbPath);
        setDb(d);
        setAccounts(accs);
        // Like opening Money: today's prices for the portfolio (does not block the start).
        refreshPricesOnce(dbPath, d, () => setVersion((v) => v + 1));
        // Bill files in the form the database's password (or none) needs, if that was interrupted.
        // Then new bills in mail (desktop only, when a mailbox is connected).
        void (inTauri ? convertBills(dbPath).catch((e) => console.warn("Bill files not converted", e)) : Promise.resolve()).then(() =>
          scanBillsOnce(dbPath, d, (found, linked) => {
            setVersion((v) => v + 1);
            if (found) setBillsFound({ found, linked });
          }));
        const first: View = lastView?.path === dbPath ? lastView.view : { kind: "home" };
        setViewState(first);
        startViews(first);
        // A newer version on GitHub (Settings: check on start); installed from its notice or from Settings.
        if (inTauri && loadSettings().checkUpdates) {
          void checkForUpdateOnce().then((u) => alive && u && setNewVersion(u));
        }
      })
      .catch((e) => {
        if (!alive) return;
        if (e instanceof DbLockedError) setLocked(true);
        else setError(e instanceof Error ? e.message : String(e));
      });
    return () => {
      alive = false;
    };
  }, [dbPath, attempt]);

  // Closing the window: changes are sent and a backup is made first, shown in a dialog.
  const closing = useClosing(db, dbPath);

  /** Called after every write: reloads balances and lets views re-query. */
  const onChanged = useCallback(() => {
    if (!db) return;
    setVersion((v) => v + 1);
    listAccounts(db).then(setAccounts, (e) => setError(String(e)));
  }, [db]);

  // Balances are as of today: when the app is still open on another day, they are counted again.
  useEffect(() => {
    if (!db) return;
    let day = todayIso();
    const check = () => {
      if (document.visibilityState !== "visible" || todayIso() === day) return;
      day = todayIso();
      onChanged();
    };
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [db, onChanged]);

  // Sync with the other devices (Settings: sync folder); their changes reload the screens.
  const [syncKey, setSyncKey] = useState(0);
  useEffect(() => {
    if (!db || !dbPath || !syncFolder(dbPath)) return;
    return startAutoSync(db, dbPath, onChanged);
  }, [db, dbPath, onChanged, syncKey]);

  // Sync that waits for a password would otherwise stop without a word.
  const [passwordAsked, setPasswordAsked] = useState<"password-needed" | "password-removed" | "folder-unprotected" | null>(null);
  useEffect(() => onSyncStatus((r) =>
    setPasswordAsked(r?.code === "password-needed" || r?.code === "password-removed" || r?.code === "folder-unprotected" ? r.code : null)), []);
  const [passwordToastClosed, setPasswordToastClosed] = useState(false);

  const switchDb = useCallback((path: string) => {
    storeDbPath(path);
    lastView = null;
    setDb(null);
    setError(null);
    setDbPath(path);
  }, []);

  if (!dbPath || error || !db) {
    return (
      <Welcome dbPath={dbPath} error={error} onOpen={switchDb}
        onUnlock={locked && dbPath ? async (password) => {
          await unlockDb(dbPath, password);
          setAttempt((n) => n + 1);
        } : null} />
    );
  }

  // "Transakcije" is the default account until another one is picked there (or when that one is gone).
  const account = view.kind === "account" ? accounts.find((a) => a.id === view.id)
    : view.kind === "transactions" ? accounts.find((a) => a.id === view.id) ?? accounts.find((a) => a.isDefault)
      : undefined;
  return (
    <div className="shell">
      {!narrow && (
        <Sidebar accounts={accounts} portfolioValue={portfolio} billsToHandle={billsToHandle} onSelect={setView} dbPath={dbPath}
          // A phone-sized window made larger: "Transakcije" is not in this menu, its account is.
          view={view.kind === "transactions" && account ? { kind: "account", id: account.id } : view}
          onAddAccount={() => setAddingAccount(true)} onDeleteAccount={setDeletingAccount} />
      )}
      <main className="main">
        {view.kind === "accounts" && (
          <AccountsList accounts={accounts} portfolioValue={portfolio} onSelect={setView}
            onAddAccount={() => setAddingAccount(true)} onAccountSettings={setSettingsFor} onDeleteAccount={setDeletingAccount} />
        )}
        {view.kind === "more" && <MoreMenu billsToHandle={billsToHandle} onSelect={setView} />}
        {account && (view.kind === "account" || view.kind === "transactions") && (
          <Register db={db} account={account} accounts={accounts} version={version} onChanged={onChanged}
            onSelectAccount={(id) => setView({ kind: view.kind, id })} onAccountSettings={setSettingsFor} onOpenPortfolio={() => setView({ kind: "portfolio" })} />
        )}
        {view.kind === "transactions" && !account && (
          <section className="view">
            <header className="view-header"><h1>{t("Transakcije")}</h1></header>
            <div className="scroll">
              <p className="muted">{t("Nema otvorenog računa. Dodaj novi ili ponovno otvori zatvoreni u njegovim postavkama.")}</p>
              <div><button className="btn primary" onClick={() => setAddingAccount(true)}>{t("Novi račun")}</button></div>
            </div>
          </section>
        )}
        {view.kind === "bills" && (
          <Bills db={db} dbPath={dbPath} version={version} accounts={accounts} onChanged={onChanged}
            onOpenSettings={() => setView({ kind: "settings" })} />
        )}
        {view.kind === "upcoming" && <Upcoming db={db} version={version} accounts={accounts} onChanged={onChanged} />}
        {view.kind === "home" && <Home db={db} version={version} accounts={accounts} onNavigate={setView} onChanged={onChanged} />}
        {view.kind === "portfolio" && <Portfolio db={db} version={version} accounts={accounts} onChanged={onChanged} />}
        {view.kind === "cashflow" && <CashFlow db={db} version={version} accounts={accounts} onChanged={onChanged} />}
        {view.kind === "budget" && <Budget db={db} version={version} onChanged={onChanged} />}
        {view.kind === "settings" && (
          <Settings db={db} dbPath={dbPath} onSwitchDb={switchDb} onSyncChanged={() => setSyncKey((k) => k + 1)} />
        )}
        {view.kind === "categories" && (
          <Categories db={db} version={version} onChanged={onChanged} onAnalyze={(id) => setView({ kind: "analytics", categoryId: id, nonce: Date.now() })} />
        )}
        {view.kind === "payees" && (
          <Payees db={db} version={version} onChanged={onChanged}
            onAnalyze={(p) => setView({ kind: "analytics", payee: p, nonce: Date.now() })} />
        )}
        {view.kind === "analytics" && (view.payee
          ? <Analytics db={db} version={version} key={view.nonce} initialSelection={{ type: "payee", ...view.payee }} />
          : <AnalyticsFor db={db} version={version} categoryId={view.categoryId} key={view.nonce} />)}
      </main>
      {narrow && <BottomNav view={view} billsToHandle={billsToHandle} onSelect={setView} />}
      {settingsFor && (
        <AccountSettingsDialog key={settingsFor.id} db={db} account={settingsFor} accounts={accounts} onClose={() => setSettingsFor(null)}
          onSaved={() => { setSettingsFor(null); onChanged(); }} />
      )}
      {deletingAccount && (
        <DeleteAccountDialog db={db} account={deletingAccount} onClose={() => setDeletingAccount(null)} onDeleted={() => {
          if (view.kind === "account" && view.id === deletingAccount.id) setView(narrow ? { kind: "accounts" } : { kind: "home" });
          setDeletingAccount(null);
          onChanged();
        }} />
      )}
      {addingAccount && (
        <AccountDialog db={db} onClose={() => setAddingAccount(false)} onSaved={(id) => {
          setAddingAccount(false);
          onChanged();
          setView({ kind: "account", id });
        }} />
      )}
      {closing && <ClosingDialog steps={closing} dbPath={dbPath} />}
      <FileViewerHost db={db} dbPath={dbPath} onChanged={onChanged} />
      {passwordAsked && !passwordToastClosed && view.kind !== "settings" && (
        <div className="toast" role="status">
          <div className="toast-head">
            <b>{t("Sinkronizacija je zaustavljena")}</b>
            <button className="link" onClick={() => setPasswordToastClosed(true)}>{t("Zatvori")}</button>
          </div>
          <span className="muted">
            {passwordAsked === "folder-unprotected" ? t("Mapa više nije označena kao šifrirana, a lozinka nije potvrđeno uklonjena.") : t("Lozinka je promijenjena na drugom uređaju.")}
          </span>
          <button className="link" onClick={() => setView({ kind: "settings" })}>{t("Nastavi u Postavkama")}</button>
        </div>
      )}
      {newVersion && (
        <UpdateToast db={db} dbPath={dbPath} update={newVersion} waiting={!!billsFound || autoEntered.length > 0} onClose={() => setNewVersion(null)} />
      )}
      {billsFound && autoEntered.length === 0 && (
        <div className="toast" role="status">
          <div className="toast-head">
            <b>{t("Novi računi s maila: {n}", { n: billsFound.found })}</b>
            <button className="link" onClick={() => setBillsFound(null)}>{t("Zatvori")}</button>
          </div>
          {billsFound.linked > 0 && <span className="muted">{t("Povezano s ponavljajućim stavkama: {n}", { n: billsFound.linked })}</span>}
          <button className="link" onClick={() => { setView({ kind: "bills" }); setBillsFound(null); }}>{t("Pregledaj račune")}</button>
        </div>
      )}
      {autoEntered.length > 0 && (
        <div className="toast" role="status">
          <div className="toast-head">
            <b>{t("Automatski uneseno: {n}", { n: autoEntered.length })}</b>
            <button className="link" onClick={() => setAutoEntered([])}>{t("Zatvori")}</button>
          </div>
          <div className="toast-list">
            {autoEntered.map((d) => (
              <div key={`${d.recurringId}-${d.instance}`} className="toast-row">
                <span className="muted">{formatDate(d.dueDate)}</span>
                <span className="ellipsis">{d.input.payeeName ?? "—"}</span>
                <Amount cents={d.input.amount} />
              </div>
            ))}
          </div>
          <button className="link" onClick={() => { setView({ kind: "upcoming" }); setAutoEntered([]); }}>{t("Otvori Nadolazeće")}</button>
        </div>
      )}
    </div>
  );
}

/**
 * Start screen when no database is open (first start, or the remembered file cannot be opened):
 * open an existing database, create a new one, or (later) import a Microsoft Money file.
 */
function Welcome({ dbPath, error, onOpen, onUnlock }: {
  dbPath: string | null; error: string | null; onOpen: (path: string) => void;
  /** The database needs its password: tries it, and throws when it is wrong. */
  onUnlock: ((password: string) => Promise<void>) | null;
}) {
  const [askingCloud, setAskingCloud] = useState<Cloud | null>(null);
  const [pickError, setPickError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [joining, setJoining] = useState<{ cloud: Cloud; step: "sign-in" | "download" } | null>(null);
  const [clouds, setClouds] = useState<Cloud[]>([]);
  useEffect(() => {
    if (inTauri) void availableClouds().then(setClouds);
  }, []);
  const recent = loadSettings().recentDbs.filter((p) => p !== dbPath);
  const choose = async (create: boolean) => {
    setPickError(null);
    try {
      // Android: the database is money.db in the app's folder (opened again if it is already there).
      const p = onMobile ? await mobileDbPath() : create ? await pickNewDbFile() : await pickDbFile();
      if (p) onOpen(p);
    } catch (e) {
      setPickError(tError(e));
    }
  };
  // The database from another device, through a cloud.
  const joinCloud = async (cloud: Cloud) => {
    setPickError(null);
    setJoining({ cloud, step: "sign-in" });
    try {
      await cloudSignIn(cloud);
      setJoining({ cloud, step: "download" });
      const path = await databaseFromCloud(cloud);
      if (path) onOpen(path);
    } catch (e) {
      if ((e as { code?: string }).code === "password-needed") setAskingCloud(cloud);
      else setPickError(tError(e));
    } finally {
      setJoining(null);
    }
  };
  const cloudOptions = clouds.map((c) => {
    const { name, provider } = CLOUDS[c];
    const step = joining?.cloud === c ? joining.step : null;
    return (
      <Fragment key={c}>
        <button className="welcome-option" disabled={!!joining} onClick={() => void joinCloud(c)}>
          <Icon name="database" size={22} />
          <span>
            <b>
              {step === "download" ? t("Preuzimam…") : step && !onMobile ? t("Dovrši prijavu u pregledniku…")
                : onMobile ? t("Baza s računala preko {cloud}a", { cloud: name }) : t("Baza s drugog uređaja preko {cloud}a", { cloud: name })}
            </b>
            <span className="muted">{t("Prijava u {provider}, zatim kopija baze; dalje se promjene sinkroniziraju", { provider })}</span>
          </span>
        </button>
        {step === "sign-in" && !onMobile && <button className="link" onClick={() => void cancelCloudSignIn(c)}>{t("Odustani od prijave")}</button>}
      </Fragment>
    );
  });
  if (dbPath && !error && !onUnlock) {
    return <div className="welcome"><p className="muted">{t("Otvaram {path}…", { path: dbPath })}</p></div>;
  }
  return (
    <div className="welcome">
      <div className="welcome-card">
        <h1>Money Assistant</h1>
        {onUnlock && (
          <>
            <p>{t("Baza {path} zaštićena je lozinkom. Upiši je jednom; na ovom uređaju se dalje otvara sama.", { path: dbPath ?? "" })}</p>
            <PasswordForm onSubmit={onUnlock} confirmLabel={t("Otvori bazu")} busyLabel={t("Otvaram…")} />
          </>
        )}
        {onUnlock ? <p className="muted">{t("Ili odaberi drugu bazu:")}</p> : error
          ? <p className="error">{t("Baza {path} ne može se otvoriti: {error}", { path: dbPath ?? "", error: tError(error) })}</p>
          : <p className="muted">{t("Dobro došli! Za početak odaberi gdje su tvoji podaci.")}</p>}
        {inTauri && importing ? (
          <>
            <h2 className="welcome-sub">{t("Uvoz iz Microsoft Money (.mny)")}</h2>
            <MnyImport onOpen={onOpen} onCancel={() => setImporting(false)} />
          </>
        ) : onMobile ? (
          <div className="welcome-options">
            {cloudOptions}
            <button className="welcome-option" onClick={() => void choose(true)}>
              <Icon name="plus" size={22} />
              <span><b>{t("Nova baza na ovom uređaju")}</b><span className="muted">{t("U mapi aplikacije, s osnovnim kategorijama, bez veze s računalom")}</span></span>
            </button>
          </div>
        ) : inTauri ? (
          <div className="welcome-options">
            <button className="welcome-option" onClick={() => void choose(false)}>
              <Icon name="database" size={22} />
              <span><b>{t("Otvori postojeću bazu")}</b><span className="muted">{t("Datoteka .db s računa ili iz sigurnosne kopije")}</span></span>
            </button>
            <button className="welcome-option" onClick={() => void choose(true)}>
              <Icon name="plus" size={22} />
              <span><b>{t("Nova prazna baza")}</b><span className="muted">{t("Počinje s osnovnim kategorijama; račune dodaješ sam")}</span></span>
            </button>
            {cloudOptions}
            <button className="welcome-option" onClick={() => setImporting(true)}>
              <Icon name="archive" size={22} />
              <span><b>{t("Uvoz iz Microsoft Money (.mny)")}</b><span className="muted">{t("Prenosi račune, transakcije, ponavljajuće stavke, budžet i investicije u novu bazu")}</span></span>
            </button>
          </div>
        ) : (
          <p className="muted">{t("U pregledniku (razvojni način) baza se zadaje pri pokretanju razvojnog poslužitelja.")}</p>
        )}
        {recent.length > 0 && inTauri && !importing && (
          <div className="welcome-recent">
            <span className="muted">{t("Nedavno otvarane")}</span>
            {recent.map((p) => <button key={p} className="link recent-db" title={p} onClick={() => onOpen(p)}>{dbLabel(p)}</button>)}
          </div>
        )}
        {pickError && <p className="error">{pickError}</p>}
        {askingCloud && (
          <AskPassword title={t("Lozinka baze")} onClose={() => setAskingCloud(null)} confirmLabel={t("Preuzmi bazu")} busyLabel={t("Preuzimam…")}
            message={t("Baza u ovoj mapi zaštićena je lozinkom. Upiši lozinku postavljenu na drugom uređaju.")}
            onSubmit={async (p) => {
              const path = await databaseFromCloud(askingCloud, p);
              if (path) onOpen(path);
            }} />
        )}
        <div className="welcome-lang">
          {LANGUAGES.map((l) => (
            <button key={l.id} className={"link" + (getLang() === l.id ? " current" : "")} onClick={() => setLang(l.id)}>{l.label}</button>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Opens analytics, preselecting a category (with its name and level) when one is given. */
function AnalyticsFor({ db, version, categoryId }: { db: Db; version: number; categoryId?: string }) {
  const [sel, setSel] = useState<import("./views/Analytics.tsx").AnalyticsSelection | null | undefined>(categoryId ? undefined : null);
  useEffect(() => {
    if (!categoryId) return;
    listCategoryTree(db).then((tree) => {
      const n = tree.find((c) => c.id === categoryId);
      setSel(n ? { type: "category", id: n.id, name: n.name, depth: n.depth || 1 } : null);
    });
  }, [db, categoryId]);
  if (sel === undefined) return null;
  return <Analytics db={db} version={version} initialSelection={sel} />;
}
