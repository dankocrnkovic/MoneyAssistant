import { useEffect, useState } from "react";
import { formatMoney } from "@money/core";
import type { AccountSummary } from "@money/db";
import { Amount } from "./format.tsx";
import { Icon, type IconName } from "./components/Icon.tsx";
import { t } from "./i18n/index.ts";
import { usePrivateMode } from "./privacy.ts";

export type View =
  | { kind: "home" }
  | { kind: "account"; id: string }
  /** The same screen from the menu item "Transakcije": the default account, or the one picked there. */
  | { kind: "transactions"; id?: string }
  | { kind: "upcoming" }
  | { kind: "bills" }
  | { kind: "cashflow" }
  | { kind: "portfolio" }
  | { kind: "budget" }
  | { kind: "categories" }
  | { kind: "payees" }
  | { kind: "settings" }
  /** Phone-sized screen only (BottomNav.tsx): the list of accounts and the remaining screens. */
  | { kind: "accounts" }
  | { kind: "more" }
  | { kind: "analytics"; categoryId?: string; payee?: { id: string; name: string }; nonce?: number };

interface Props {
  accounts: AccountSummary[];
  /** Current value of the portfolio, shown on its menu item. */
  portfolioValue?: number | null;
  /** Bills from mail not linked or not seen yet, shown on "Pristigli računi" (0 = nothing shown). */
  billsToHandle?: number;
  view: View;
  onSelect: (v: View) => void;
  dbPath: string;
  /** Opens the dialog for a new account. */
  onAddAccount?: () => void;
  /** Opens the settings of an account (name, type, default, closing). */
  onAccountSettings: (account: AccountSummary) => void;
  /** Asks to delete a closed account. */
  onDeleteAccount?: (account: AccountSummary) => void;
}

type NavKind = Exclude<View["kind"], "account" | "portfolio" | "settings" | "accounts" | "more">;
/** Menu items, labels translated when drawn. */
const nav = (): { kind: NavKind; label: string; icon: IconName }[] => [
  { kind: "home", label: t("Početna"), icon: "home" },
  { kind: "transactions", label: t("Transakcije"), icon: "transactions" },
  { kind: "upcoming", label: t("Nadolazeće"), icon: "upcoming" },
  { kind: "bills", label: t("Pristigli računi"), icon: "bills" },
  { kind: "cashflow", label: t("Tijek novca"), icon: "cashflow" },
  { kind: "budget", label: t("Budžet"), icon: "budget" },
  { kind: "analytics", label: t("Analiza"), icon: "analytics" },
  { kind: "categories", label: t("Kategorije"), icon: "categories" },
  { kind: "payees", label: t("Primatelji"), icon: "payees" },
];

const PREF_KEY = "money.sidebar";
/** Below this window width the menu shows icons only, unless it is opened by hand. */
const NARROW = "(max-width: 1100px)";

/**
 * The menu is full width or icons only. "auto" follows the window width; clicking the toggle
 * pins the choice until the window crosses the breakpoint again.
 */
function useCollapsed(): [boolean, () => void] {
  const [narrow, setNarrow] = useState(() => window.matchMedia(NARROW).matches);
  const [pref, setPref] = useState<"auto" | "open" | "closed">(
    () => (localStorage.getItem(PREF_KEY) as "open" | "closed" | null) ?? "auto");
  useEffect(() => {
    const mq = window.matchMedia(NARROW);
    const onChange = () => {
      setNarrow(mq.matches);
      setPref("auto");
      localStorage.removeItem(PREF_KEY);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  const collapsed = pref === "auto" ? narrow : pref === "closed";
  const toggle = () => {
    const next = collapsed ? "open" : "closed";
    setPref(next);
    localStorage.setItem(PREF_KEY, next);
  };
  return [collapsed, toggle];
}

export function Sidebar({ accounts, portfolioValue, billsToHandle = 0, view, onSelect, dbPath, onAddAccount, onAccountSettings, onDeleteAccount }: Props) {
  const [showClosed, setShowClosed] = useState(false);
  const [collapsed, toggle] = useCollapsed();
  const open = accounts.filter((a) => !a.closed);
  const closed = accounts.filter((a) => a.closed);
  // The portfolio counts with its current value (stocks at the latest price, savings balance).
  const total = open.reduce((s, a) => s + a.balance, 0) + (portfolioValue ?? 0);
  const isActive = (v: View) =>
    v.kind === view.kind && (v.kind !== "account" || (view.kind === "account" && view.id === v.id));
  const hidden = usePrivateMode();
  const money = (c: number) => (hidden ? "•••" : formatMoney(c, "EUR"));

  const item = (a: AccountSummary) => (
    <div key={a.id} className="side-account">
      <button
        className={"nav-item account" + (isActive({ kind: "account", id: a.id }) ? " active" : "")}
        onClick={() => onSelect({ kind: "account", id: a.id })}
        title={collapsed ? `${a.name}: ${money(a.balance)}` : undefined}
      >
        <Icon name="account" />
        <span className="name">{a.name}{a.isDefault && open.length > 1 && <span className="default-mark" title={t("Zadani račun")}> ★</span>}</span>
        <Amount cents={a.balance} sensitive />
      </button>
      {!collapsed && (
        <span className="side-tools">
          {a.closed && onDeleteAccount && (
            <button className="side-tool side-del" onClick={() => onDeleteAccount(a)}
              title={t("Obriši račun {name}", { name: a.name })} aria-label={t("Obriši račun {name}", { name: a.name })}>
              <Icon name="trash" size={14} />
            </button>
          )}
          <button className="side-tool" onClick={() => onAccountSettings(a)}
            title={t("Postavke računa {name}", { name: a.name })} aria-label={t("Postavke računa {name}", { name: a.name })}>
            <Icon name="settings" size={14} />
          </button>
        </span>
      )}
    </div>
  );

  return (
    <aside className={"sidebar" + (collapsed ? " collapsed" : "")}>
      <div className="brand">
        <span className="brand-name">Money Assistant</span>
        <button className="side-toggle" onClick={toggle} title={collapsed ? t("Proširi izbornik") : t("Suzi izbornik na ikone")}
          aria-label={collapsed ? t("Proširi izbornik") : t("Suzi izbornik")} aria-expanded={!collapsed}>
          <Icon name={collapsed ? "expand" : "collapse"} />
        </button>
      </div>
      <nav>
        {nav().map((n) => (
          <button key={n.kind} className={"nav-item" + (isActive({ kind: n.kind } as View) ? " active" : "")}
            onClick={() => onSelect(n.kind === "analytics" ? { kind: "analytics", nonce: Date.now() } : ({ kind: n.kind } as View))}
            title={collapsed ? n.label : undefined}>
            <Icon name={n.icon} />
            <span className="name">{n.label}</span>
            {n.kind === "bills" && billsToHandle > 0 && <span className="nav-count" title={t("Nepovezani ili još nepregledani računi: {n}", { n: billsToHandle })}>{billsToHandle}</span>}
          </button>
        ))}
      </nav>
      <div className="section-title" title={collapsed ? t("Računi ({total})", { total: money(total) }) : undefined}>
        <span>{t("Računi")}</span>
        <span className="section-right">
          <Amount cents={total} sensitive />
          {onAddAccount && !collapsed && (
            <button className="side-add" onClick={onAddAccount} title={t("Novi račun")} aria-label={t("Novi račun")}><Icon name="plus" size={14} /></button>
          )}
        </span>
      </div>
      <nav>
        {open.map(item)}
        <button
          className={"nav-item account portfolio-item" + (isActive({ kind: "portfolio" }) ? " active" : "")}
          onClick={() => onSelect({ kind: "portfolio" })}
          title={collapsed ? t("Portfelj ({total})", { total: money(portfolioValue ?? 0) }) : t("Dionice i štednja po trenutnoj vrijednosti")}
        >
          <Icon name="portfolio" />
          <span className="name">{t("Portfelj")}</span>
          {portfolioValue != null && <Amount cents={portfolioValue} sensitive />}
        </button>
      </nav>
      {closed.length > 0 && (
        <>
          <button className="section-title toggle" onClick={() => setShowClosed((s) => !s)}
            title={collapsed ? t("Zatvoreni računi ({n})", { n: closed.length }) : undefined}>
            <span className="toggle-label">{collapsed ? <Icon name="archive" size={16} /> : <>{showClosed ? "▾" : "▸"} {t("Zatvoreni ({n})", { n: closed.length })}</>}</span>
          </button>
          {showClosed && (
            <nav>
              {closed.map(item)}
            </nav>
          )}
        </>
      )}
      <nav className="sidebar-bottom">
        <button className={"nav-item" + (isActive({ kind: "settings" }) ? " active" : "")} onClick={() => onSelect({ kind: "settings" })}
          title={collapsed ? `${t("Postavke")} · ${dbPath}` : dbPath}>
          <Icon name="settings" />
          <span className="name">{t("Postavke")}</span>
          <span className="db-name">{dbPath.split(/[\\/]/).pop()}</span>
        </button>
      </nav>
    </aside>
  );
}
