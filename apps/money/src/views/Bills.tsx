import { useEffect, useRef, useState, type DragEvent } from "react";
import { todayIso } from "@money/core";
import {
  ignoreBill, lastMailScan, listInboxBills, listLinkedBills, listUpcoming, markBillsSeen, reconcileBills, restoreBill, unlinkBill,
  type AccountSummary, type Db, type InboxBill,
} from "@money/db";
import { t, tc, tError, textLocale } from "../i18n/index.ts";
import { Amount, formatDate } from "../format.tsx";
import { inTauri, onMobile } from "../db.ts";
import { RowActions } from "../components/RowMenu.tsx";
import { isBillImage, pickBillFiles } from "../bills/files.ts";
import { viewFile } from "../components/FileViewer.tsx";
import { aboutRun, importBillBlobs, importBillPaths, importBillPicked, mailReady as isMailReady, scanAllMail, type ImportSummary } from "../bills/scan.ts";
import { EnterBillDialog, LinkBillDialog } from "../components/BillDialogs.tsx";
import "./Bills.css";

interface Props {
  db: Db;
  dbPath: string;
  version: number;
  accounts: AccountSummary[];
  onChanged: () => void;
  /** Opens Settings (mail is set up there). */
  onOpenSettings?: () => void;
}

type Filter = "open" | "paid" | "ignored" | "all";

/**
 * "Pristigli računi": bills read from mail. Link a bill to its
 * recurring item once (later bills of that issuer then link themselves), enter it with the
 * payment barcode, or ignore it. Bills already paid in the register are marked paid.
 */
export function Bills({ db, dbPath, version, accounts, onChanged, onOpenSettings }: Props) {
  const [bills, setBills] = useState<InboxBill[] | null>(null);
  /** Linked bill id → is it for the item's next instance (can be entered now). */
  const [ready, setReady] = useState<Map<string, boolean>>(new Map());
  const [items, setItems] = useState<Map<string, string>>(new Map());
  const [last, setLast] = useState<string | null>(null);
  const [mailReady, setMailReady] = useState(false);
  const [filter, setFilter] = useState<Filter>("open");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [linking, setLinking] = useState<InboxBill | null>(null);
  const [entering, setEntering] = useState<InboxBill | null>(null);
  const [reload, setReload] = useState(0);
  const today = todayIso();
  const timeFmt = new Intl.DateTimeFormat(textLocale(), { dateStyle: "medium", timeStyle: "short" });

  useEffect(() => {
    let live = true;
    void (async () => {
      // Payments entered since the last scan mark their bills paid.
      await reconcileBills(db);
      const [all, linked, upcoming, lastScan] = await Promise.all([
        listInboxBills(db, ["new", "linked", "entered", "ignored"]), listLinkedBills(db), listUpcoming(db),
        lastMailScan(db),
      ]);
      if (!live) return;
      setBills(all);
      setReady(new Map(linked.map((l) => [l.billId, l.ready])));
      setItems(new Map(upcoming.map((i) => [i.id, i.payee ?? i.category ?? "?"])));
      setLast(lastScan);
    })().catch((e) => live && setError(tError(e)));
    return () => {
      live = false;
    };
  }, [db, version, reload]);

  useEffect(() => {
    if (!inTauri) return;
    void isMailReady().then(setMailReady);
  }, []);

  const refresh = () => {
    setReload((r) => r + 1);
    onChanged();
  };
  const act = async (action: () => Promise<unknown>) => {
    setError(null);
    try {
      await action();
      refresh();
    } catch (e) {
      setError(tError(e));
    }
  };
  // ---------- Bills added by hand (PDFs, photos): file dialog or drag and drop, several at once ----------
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const report = (s: ImportSummary) => {
    const linked = s.bills.filter((b) => b.status === "linked").length + s.linked;
    const parts: string[] = [];
    if (s.bills.length) parts.push(t("Dodano računa: {n} (povezano: {linked}).", { n: s.bills.length, linked }));
    else if (!s.restored) parts.push(t("Nije dodan nijedan račun."));
    if (s.restored) parts.push(t("Vraćeno iz zanemarenih: {n}.", { n: s.restored }));
    if (s.paid) parts.push(t("Već plaćeno: {n}.", { n: s.paid }));
    if (s.duplicates) parts.push(t("Već dodano: {n}.", { n: s.duplicates }));
    if (s.notBills) parts.push(t("Bez uplatnice: {n}.", { n: s.notBills }));
    for (const f of s.failed) parts.push(t("{file}: {error}", { file: f.file, error: tError(f.error) }));
    setNotice(parts.join(" "));
  };
  const importing = async (run: () => Promise<ImportSummary>) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      report(await run());
      refresh();
    } catch (e) {
      setError(tError(e));
    } finally {
      setBusy(false);
    }
  };
  const addFiles = async () => {
    // A phone's file dialog gives no paths, so there the web view picks and reads the files.
    if (!inTauri || onMobile) return fileInput.current?.click();
    const paths = await pickBillFiles();
    if (paths.length) await importing(() => importBillPaths(db, dbPath, paths));
  };

  // The desktop app gets dropped files as paths from Tauri (HTML drop carries no files there).
  useEffect(() => {
    if (!inTauri) return;
    let unlisten: (() => void) | undefined;
    let live = true;
    void import("@tauri-apps/api/webview").then(({ getCurrentWebview }) =>
      getCurrentWebview().onDragDropEvent((e) => {
        if (e.payload.type === "enter" || e.payload.type === "over") setDragging(true);
        else if (e.payload.type === "leave") setDragging(false);
        else if (e.payload.type === "drop") {
          setDragging(false);
          const paths = e.payload.paths;
          if (paths.length) void importing(() => importBillPaths(db, dbPath, paths));
        }
      })).then((u) => {
      if (live) unlisten = u;
      else u();
    });
    return () => {
      live = false;
      unlisten?.();
    };
    // importing only depends on db and dbPath.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [db, dbPath]);

  // In the browser (development) the HTML drop carries File objects.
  const onDragOver = (e: DragEvent) => {
    if (inTauri || !e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    setDragging(true);
  };
  const onDrop = (e: DragEvent) => {
    if (inTauri) return;
    e.preventDefault();
    setDragging(false);
    const files = [...e.dataTransfer.files];
    if (files.length) void importing(() => importBillBlobs(db, files));
  };

  const scan = async () => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const runs = await scanAllMail(db, dbPath);
      const done = runs.flatMap((r) => (r.summary ? [r.summary] : []));
      const [found, paid, failed] = [
        done.flatMap((s) => s.bills).length, done.reduce((n, s) => n + s.paid, 0), done.flatMap((s) => s.failed).length,
      ];
      if (done.length) {
        const parts = [found ? t("Novih računa: {n}.", { n: found }) : t("Nema novih računa.")];
        if (paid) parts.push(t("Već plaćeno: {n}.", { n: paid }));
        for (const r of runs) if (r.summary?.missingFolders.length) parts.push(aboutRun(runs, r, r.source.missing(r.summary.missingFolders.join(", "))));
        if (failed) parts.push(t("Nije pročitano: {n}.", { n: failed }));
        if (done.some((s) => s.truncated)) parts.push(t("Ima još mailova; pokreni provjeru ponovno."));
        setNotice(parts.join(" "));
      }
      const errors = runs.filter((r) => r.error !== undefined).map((r) => aboutRun(runs, r, tError(r.error)));
      if (errors.length) setError(errors.join(" "));
      refresh();
    } catch (e) {
      setError(tError(e));
    } finally {
      setBusy(false);
    }
  };

  const isOpen = (b: InboxBill) => b.status === "new" || b.status === "linked";
  const shown = (bills ?? []).filter((b) =>
    filter === "all" ? true : filter === "open" ? isOpen(b) : filter === "paid" ? b.status === "entered" : b.status === "ignored");
  // An open bill listed here counts as seen (the count in the menu), once the window is visible.
  const listed = shown.filter(isOpen).map((b) => b.id).join();
  useEffect(() => {
    if (!listed) return;
    const mark = () => {
      if (document.visibilityState !== "visible") return;
      markBillsSeen(db, listed.split(",")).then((fresh) => fresh && onChanged(), (e) => console.warn("Bills not marked as seen", e));
    };
    mark();
    document.addEventListener("visibilitychange", mark);
    return () => document.removeEventListener("visibilitychange", mark);
  }, [db, listed, onChanged]);
  const count = (f: Filter) => (bills ?? []).filter((b) =>
    f === "all" ? true : f === "open" ? isOpen(b) : f === "paid" ? b.status === "entered" : b.status === "ignored").length;
  const itemName = (b: InboxBill) => (b.recurringId ? items.get(b.recurringId) ?? null : null);

  const status = (b: InboxBill): { text: string; cls: string } => {
    switch (b.status) {
      case "new": return { text: t("čeka povezivanje"), cls: "muted" };
      case "linked": return ready.get(b.id)
        ? { text: t("za platiti"), cls: "bill-due" }
        : { text: t("kasnija pojava"), cls: "muted" };
      case "entered": return { text: t("plaćeno"), cls: "amt pos" };
      case "ignored": return { text: t("zanemareno"), cls: "muted" };
    }
  };
  const pdf = (b: InboxBill) => inTauri && b.filePath
    ? { label: isBillImage(b.filePath) ? t("Otvori fotografiju") : t("Otvori PDF"), onClick: () => viewFile(b.filePath!) }
    : null;

  return (
    <section className="view bills-view" onDragOver={onDragOver} onDragLeave={(e) => {
      // Leaving for a child of the screen is not leaving the screen.
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
    }} onDrop={onDrop}>
      {dragging && (
        <div className="bills-drop" aria-hidden>
          <div>{t("Ispusti račune ovdje (PDF ili fotografije)")}</div>
        </div>
      )}
      <input ref={fileInput} type="file" accept="application/pdf,.pdf,image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" multiple hidden
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (files.length) void importing(() => (inTauri ? importBillPicked(db, dbPath, files) : importBillBlobs(db, files)));
        }} />
      <header className="view-header">
        <div>
          <h1>{t("Pristigli računi")}</h1>
          <div className="sub">
            {t("Računi iz pošte, dodani PDF-ovi i fotografije")}
            {last && <> · {t("Zadnja provjera: {time}", { time: timeFmt.format(new Date(last)) })}</>}
          </div>
        </div>
        <div className="header-right">
          <button className="btn" disabled={busy} onClick={() => void addFiles()}
            title={t("Odaberi PDF račune ili fotografije papirnatih računa (JPG, PNG), ili ih povuci i ispusti na ovaj ekran.")}>
            {t("Dodaj račun…")}
          </button>
          {mailReady ? (
            <button className="btn primary" disabled={busy} onClick={() => void scan()}>
              {busy ? t("Čitam račune…") : t("Provjeri sada")}
            </button>
          ) : (
            onOpenSettings && <button className="btn" onClick={onOpenSettings}>{t("Poveži poštu…")}</button>
          )}
        </div>
      </header>
      <div className="scroll">
        {error && <div className="form-error">{error}</div>}
        {notice && <div className="banner"><span>{notice}</span></div>}
        <div className="seg bills-filter">
          {([["open", t("Otvoreni")], ["paid", t("Plaćeni")], ["ignored", t("Zanemareni")], ["all", t("Svi")]] as const).map(([f, label]) => (
            <button key={f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>
              {label} <span className="muted">{count(f)}</span>
            </button>
          ))}
        </div>

        {bills && shown.length === 0 && (
          <p className="muted bills-empty">
            {filter === "open"
              ? t("Nema računa koji čekaju. Novi računi iz pošte pojavit će se ovdje; PDF račune i fotografije računa možeš i povući na ovaj ekran.")
              : t("Nema računa.")}
          </p>
        )}
        {shown.length > 0 && (
          <div className="card">
            <div className="table">
              <div className="grid-head bills-cols">
                <span>{t("Primljeno")}</span>
                <span>{t("Izdavatelj")}</span>
                <span>{t("Stavka")}</span>
                <span>{t("Rok")}</span>
                <span className="num">{t("Iznos")}</span>
                <span>{tc("bill", "Stanje")}</span>
                <span />
              </div>
              {shown.map((b) => {
                const st = status(b);
                const overdue = isOpen(b) && !!b.dueDate && b.dueDate < today;
                const canEnter = b.status === "linked" && ready.get(b.id);
                return (
                  <div key={b.id} className="bills-cols line">
                    <span className="date">{formatDate(b.receivedAt.slice(0, 10))}</span>
                    <span className="with-badges" title={[b.sender, b.subject].filter(Boolean).join(" · ")}>
                      <span className="ellipsis">{b.payeeName ?? b.sender ?? b.subject}</span>
                      {b.extractedBy === "text" && (
                        <span className="badge" title={t("Bez barkoda; podaci su pročitani iz teksta računa.")}>{t("tekst")}</span>
                      )}
                    </span>
                    <span className="ellipsis muted">{itemName(b) ?? "—"}</span>
                    <span className={"date" + (overdue ? " overdue" : "")}>{b.dueDate ? formatDate(b.dueDate) : ""}</span>
                    <span className="num">{b.amount !== null ? <Amount cents={b.amount} signed={false} /> : "–"}</span>
                    <span className={st.cls}>{st.text}</span>
                    <RowActions
                      primary={
                        b.status === "new" ? { label: t("Poveži…"), onClick: () => setLinking(b) }
                          : b.status === "linked" ? {
                            label: t("Unesi"), onClick: () => setEntering(b), disabled: !canEnter,
                            title: canEnter ? t("Unos s barkodom za plaćanje") : t("Prvo unesi raniju pojavu ove stavke."),
                          }
                            : b.status === "ignored" ? { label: t("Vrati"), onClick: () => void act(() => restoreBill(db, b.id)) }
                              : null
                      }
                      items={[
                        pdf(b),
                        b.status === "linked" && { label: t("Poveži s drugom stavkom…"), onClick: () => setLinking(b) },
                        b.status === "linked" && { label: t("Odveži"), onClick: () => void act(() => unlinkBill(db, b.id)) },
                        isOpen(b) && { label: t("Zanemari"), onClick: () => void act(() => ignoreBill(db, b.id)), separator: true },
                      ]}
                    />
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {linking && (
        <LinkBillDialog db={db} bill={linking} accounts={accounts} onClose={() => setLinking(null)}
          onLinked={() => { setLinking(null); refresh(); }} />
      )}
      {entering && (
        <EnterBillDialog db={db} dbPath={dbPath} bill={entering} accounts={accounts} onClose={() => setEntering(null)}
          onSaved={() => { setEntering(null); refresh(); }} />
      )}
    </section>
  );
}
