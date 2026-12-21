/**
 * Converts the raw Microsoft Money dump (data/money_raw.sqlite, produced by tools/mny-export)
 * into the app schema. Field semantics are documented in docs/02 and docs/03.
 */
import { nextDue, toCents, type Frequency } from "@money/core";
import { convertInvestmentAccounts, migrate, type Db, type SqlValue, type Statement } from "@money/db";

const randomUUID = (): string => globalThis.crypto.randomUUID();

type Row = Record<string, unknown>;

const GRFTT_SPLIT_PARENT = 0x20;
const GRFTT_SPLIT_LINE = 0x40;

const ACCOUNT_TYPE: Record<number, string> = {
  0: "bank", 1: "credit", 2: "cash", 3: "asset", 4: "loan", 5: "investment", 6: "loan",
};
const FREQUENCY: Record<number, Frequency> = { 0: "once", 1: "daily", 2: "weekly", 3: "monthly", 5: "yearly" };
const BUDGET_GROUP_KIND: Record<number, string> = {
  0: "income", 1: "expense", 4: "debt", 5: "transfer_in", 6: "transfer_out",
};

export interface ImportStats {
  holdings: number;
  accounts: number;
  categories: number;
  payees: number;
  transactions: number;
  splitLines: number;
  transfers: number;
  recurring: number;
  recurringActive: number;
  budgets: number;
  budgetItems: number;
  securities: number;
  /** Recurring items whose Money schedule the importer does not know; imported as finished. */
  unknownSchedules: UnknownSchedule[];
}

export interface UnknownSchedule {
  /** Payee, or the account when the item has no payee. */
  name: string;
  /** Amount in cents. */
  amount: number;
  /** Money's BILL.frq code. */
  code: number;
}

function guid(sguid: unknown): string {
  return typeof sguid === "string" ? sguid.replace(/[{}]/g, "").toLowerCase() : randomUUID();
}

function day(v: unknown): string | null {
  if (typeof v !== "string" || v.startsWith("+")) return null; // "+10000-..." = no date
  return v.slice(0, 10);
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.trim() !== "" ? v : null;
}

function num(v: unknown): number {
  return typeof v === "number" ? v : 0;
}

/**
 * Converts the raw Money tables (as exported by tools/mny-export) into the app's schema.
 * `target` should be a new, empty database; everything is written in one transaction.
 * Works on any Db (Node's SQLite in the CLI, the Tauri SQL plugin in the app).
 */
export async function importMoney(raw: Db, target: Db): Promise<ImportStats> {
  const q = (sql: string) => raw.select<Row>(sql);
  const stmts: Statement[] = [];
  const run = (sql: string, ...p: SqlValue[]) => {
    stmts.push({ sql, params: p });
  };

  await migrate(target);
  {
    // ---------- accounts ----------
    const acct = new Map<number, string>();
    const accounts = await q(`SELECT a.*, c.szIsoCode FROM ACCT a LEFT JOIN CRNC c ON c.hcrnc = a.hcrnc`);
    for (const a of accounts) {
      const id = guid(a.sguid);
      acct.set(a.hacct as number, id);
      run(
        `INSERT INTO account (id, name, type, currency, opening_balance, closed, favorite, sort_order, notes, legacy_id)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        id, String(a.szFull), ACCOUNT_TYPE[a.at as number] ?? "other", String(a.szIsoCode ?? "EUR"),
        toCents(num(a.amtOpen)), a.fClosed ? 1 : 0, a.fFavorite ? 1 : 0, a.hacct as number,
        str(a.mComment), a.hacct as number,
      );
    }

    // ---------- categories (parents first) ----------
    const cat = new Map<number, string>();
    const cats = await q(`SELECT * FROM CAT ORDER BY nLevel, hcat`);
    const rootKind = new Map<number, string>();
    for (const c of cats) {
      const h = c.hcat as number;
      const parent = c.hcatParent as number | null;
      if (parent === null) rootKind.set(h, String(c.szFull).toUpperCase() === "INCOME" ? "income" : "expense");
      else rootKind.set(h, rootKind.get(parent)!);
      const id = guid(c.sguid);
      cat.set(h, id);
      run(
        `INSERT INTO category (id, parent_id, name, kind, hidden, legacy_id) VALUES (?,?,?,?,?,?)`,
        id, parent === null ? null : cat.get(parent)!, String(c.szFull), rootKind.get(h)!, c.fHidden ? 1 : 0, h,
      );
    }

    // ---------- payees ----------
    const pay = new Map<number, string>();
    for (const p of await q(`SELECT * FROM PAY`)) {
      const id = guid(p.sguid);
      pay.set(p.hpay as number, id);
      run(`INSERT INTO payee (id, name, hidden, legacy_id) VALUES (?,?,?,?)`,
        id, String(p.szFull), p.fHidden ? 1 : 0, p.hpay as number);
    }

    // ---------- recurring series (needed before transactions reference them) ----------
    const rec = new Map<number, string>();
    let recurringActive = 0;
    const unknownSchedules: UnknownSchedule[] = [];
    const heads = await q(`SELECT b.*, (SELECT count(*) FROM TRN t WHERE t.frq = -1 AND t.hbillHead = b.hbill
                                   AND (t.grftt & ${GRFTT_SPLIT_LINE}) = 0) AS posted
                       FROM BILL b WHERE b.hbill = b.hbillHead`);
    const templates = new Map<number, Row>((await q(`SELECT * FROM TRN WHERE frq <> -1`)).map((t) => [t.htrn as number, t]));
    const templateSplits = await q(`SELECT sp.htrnParent, sp.iSplit, c.* FROM TRN_SPLIT sp JOIN TRN c ON c.htrn = sp.htrn
                               WHERE c.frq <> -1 ORDER BY sp.htrnParent, sp.iSplit`);
    for (const h of heads) {
      // Schedule (frequency, interval, auto-enter) comes from the segment in force for the next
      // instance; total count and end date from the head row. See docs/03.
      const [seg] = await q(`SELECT * FROM BILL WHERE hbillHead = ${h.hbill} AND iinst <= ${h.iinstNextUnpaid}
                       ORDER BY iinst DESC LIMIT 1`);
      const tpl = templates.get(seg.lHtrn as number);
      if (!tpl) throw new Error(`Missing template TRN ${seg.lHtrn} for series ${h.hbill}`);
      // An unknown schedule (frq 4 is probably "twice a month", never seen in a test file) must not
      // stop the whole import: the item comes in as a finished one-off and the user is told.
      const known = FREQUENCY[seg.frq as number];
      if (!known) {
        const [named] = await q(`SELECT coalesce((SELECT szFull FROM PAY WHERE hpay = ${num(tpl.lHpay)}),
                                         (SELECT szFull FROM ACCT WHERE hacct = ${num(tpl.hacct)})) AS name`);
        unknownSchedules.push({ name: String(named?.name ?? ""), amount: toCents(num(tpl.amt)), code: num(seg.frq) });
      }
      const frequency = known ?? "once";
      let nextInstance = h.iinstNextUnpaid as number;
      if (!known) nextInstance = Math.max(nextInstance, (seg.iinst as number) + 1);
      if (frequency === "once" && (h.posted as number) > 0) nextInstance = Math.max(nextInstance, (seg.iinst as number) + 1);
      const endDate = String(h.dtMax).startsWith("2200") ? null : day(h.dtMax);
      const maxCount = (h.cInstMax as number) === -1 ? null : (h.cInstMax as number);
      const rule = {
        frequency, interval: Math.max(1, Math.round(num(seg.cFrqInst) || 1)),
        anchorDate: day(seg.dt)!, anchorInstance: seg.iinst as number, nextInstance, endDate, maxCount,
      };
      const finished = nextDue(rule) === null;
      if (!finished) recurringActive++;
      const id = guid(h.sguid);
      rec.set(h.hbill as number, id);
      run(
        `INSERT INTO recurring (id, account_id, payee_id, category_id, transfer_account_id, amount, memo, frequency,
           interval, anchor_date, anchor_instance, next_instance, end_date, max_count, auto_enter_days, finished, legacy_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        id, acct.get(tpl.hacct as number)!, pay.get(tpl.lHpay as number) ?? null,
        (num(tpl.grftt) & GRFTT_SPLIT_PARENT) ? null : cat.get(tpl.hcat as number) ?? null,
        tpl.hacctLink == null ? null : acct.get(tpl.hacctLink as number) ?? null,
        toCents(num(tpl.amt)), str(tpl.mMemo), frequency, rule.interval, rule.anchorDate, rule.anchorInstance,
        nextInstance, endDate, maxCount, (seg.cDaysAutoEnter as number) < 0 ? null : (seg.cDaysAutoEnter as number),
        finished ? 1 : 0, h.hbill as number,
      );
      for (const s of templateSplits.filter((s) => s.htrnParent === tpl.htrn)) {
        run(`INSERT INTO recurring_split (id, recurring_id, line_no, amount, category_id, payee_id, memo) VALUES (?,?,?,?,?,?,?)`,
          guid(s.sguid), id, s.iSplit as number, toCents(num(s.amt)), cat.get(s.hcat as number) ?? null,
          pay.get(s.lHpay as number) ?? null, str(s.mMemo));
      }
    }

    // ---------- transactions ----------
    const trnId = new Map<number, string>();
    const real = await q(`SELECT t.*, sp.htrnParent FROM TRN t LEFT JOIN TRN_SPLIT sp ON sp.htrn = t.htrn
                     WHERE t.frq = -1 ORDER BY t.htrn`);
    for (const t of real) trnId.set(t.htrn as number, guid(t.sguid));
    const peer = new Map<number, number>();
    for (const x of await q(`SELECT * FROM TRN_XFER`)) {
      peer.set(x.htrnFrom as number, x.htrnLink as number);
      peer.set(x.htrnLink as number, x.htrnFrom as number);
    }
    let transactions = 0, splitLines = 0, transfers = 0;
    for (const t of real) {
      const g = num(t.grftt);
      if (g & GRFTT_SPLIT_LINE) continue;
      const isSplit = (g & GRFTT_SPLIT_PARENT) !== 0;
      const peerH = peer.get(t.htrn as number);
      const isTransfer = t.hacctLink != null && peerH !== undefined;
      if (isTransfer) transfers++;
      run(
        `INSERT INTO txn (id, account_id, date, amount, payee_id, category_id, memo, number, cleared_state,
           transfer_account_id, transfer_peer_id, recurring_id, recurring_instance, seq, legacy_id)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        trnId.get(t.htrn as number)!, acct.get(t.hacct as number)!, day(t.dt)!, toCents(num(t.amt)),
        pay.get(t.lHpay as number) ?? null,
        isSplit ? null : cat.get(t.hcat as number) ?? null,
        str(t.mMemo), str(t.szId), num(t.cs),
        isTransfer ? acct.get(t.hacctLink as number)! : null,
        isTransfer ? trnId.get(peerH!) ?? null : null,
        t.hbillHead == null ? null : rec.get(t.hbillHead as number) ?? null,
        t.hbillHead == null ? null : (t.iinst as number),
        t.htrn as number, t.htrn as number,
      );
      transactions++;
    }
    const lines = await q(`SELECT sp.htrnParent, sp.iSplit, c.* FROM TRN_SPLIT sp JOIN TRN c ON c.htrn = sp.htrn
                      WHERE c.frq = -1 ORDER BY sp.htrnParent, sp.iSplit`);
    for (const s of lines) {
      run(`INSERT INTO txn_split (id, transaction_id, line_no, amount, category_id, payee_id, memo) VALUES (?,?,?,?,?,?,?)`,
        guid(s.sguid), trnId.get(s.htrnParent as number)!, s.iSplit as number, toCents(num(s.amt)),
        cat.get(s.hcat as number) ?? null, pay.get(s.lHpay as number) ?? null, str(s.mMemo));
      splitLines++;
    }

    // ---------- securities ----------
    const sec = new Map<number, string>();
    const secs = await q(`SELECT * FROM SEC`);
    for (const s of secs) {
      const id = randomUUID();
      sec.set(s.hsec as number, id);
      run(`INSERT INTO security (id, name, symbol, legacy_id) VALUES (?,?,?,?)`,
        id, String(s.szFull), str(s.szSymbol), s.hsec as number);
    }
    for (const p of await q(`SELECT hsec, substr(dt,1,10) AS d, dPrice FROM SP WHERE dPrice IS NOT NULL GROUP BY hsec, d`)) {
      run(`INSERT INTO security_price (security_id, date, price) VALUES (?,?,?)`, sec.get(p.hsec as number)!, String(p.d), num(p.dPrice));
    }
    for (const i of await q(`SELECT i.*, t.hsec, t.act FROM TRN_INV i JOIN TRN t ON t.htrn = i.htrn WHERE t.frq = -1`)) {
      run(`INSERT INTO security_trade (transaction_id, security_id, action, quantity, price) VALUES (?,?,?,?,?)`,
        trnId.get(i.htrn as number)!, sec.get(i.hsec as number)!, i.act === 2 ? "sell" : "buy", num(i.qty), num(i.dPrice));
    }

    // ---------- budgets ----------
    const bgt = new Map<number, string>();
    let budgetItems = 0;
    const budgets = await q(`SELECT * FROM BGT ORDER BY hbgt`);
    for (const b of budgets) {
      const id = guid(b.sguid);
      bgt.set(b.hbgt as number, id);
      const essential = b.bm === 1;
      run(`INSERT INTO budget (id, name, active, legacy_id) VALUES (?,?,?,?)`,
        id, essential ? "Budžet" : "Napredni budžet", essential ? 1 : 0, b.hbgt as number);
    }
    const grp = new Map<number, string>();
    for (const g of await q(`SELECT * FROM BGT_BKT ORDER BY hbgtbkt`)) {
      const id = guid(g.sguid);
      grp.set(g.hbgtbkt as number, id);
      run(`INSERT INTO budget_group (id, budget_id, name, kind, sort_order) VALUES (?,?,?,?,?)`,
        id, bgt.get(g.hbgt as number)!, String(g.szFull), BUDGET_GROUP_KIND[g.bbt as number] ?? "expense", g.hbgtbkt as number);
    }
    for (const i of await q(`SELECT * FROM BGT_ITM`)) {
      run(`INSERT INTO budget_item (id, budget_id, group_id, category_id, name, amount, frequency) VALUES (?,?,?,?,?,?,?)`,
        guid(i.sguid), bgt.get(i.hbgt as number)!, grp.get(i.hbgtbkt as number) ?? null, cat.get(i.hcat as number) ?? null,
        str(i.szFull), toCents(num(i.amtPerFrq)), i.frq === 5 ? "yearly" : "monthly");
      budgetItems++;
    }

    run(`INSERT INTO setting (key, value) VALUES ('imported_at', ?), ('import_source', 'Microsoft Money')`,
      new Date().toISOString());
    await target.batch(stmts);

    // Money keeps investments in an investment account; the app keeps them as a portfolio.
    await target.batch(await convertInvestmentAccounts(target));
    const [{ holdings }] = await target.select<{ holdings: number }>("SELECT count(*) AS holdings FROM holding");

    return {
      holdings,
      accounts: accounts.length, categories: cats.length, payees: pay.size, transactions, splitLines,
      transfers, recurring: heads.length, recurringActive, budgets: budgets.length, budgetItems,
      securities: secs.length, unknownSchedules,
    };
  }
}
