import { useState } from "react";
import type { AccountSummary } from "@money/db";
import { Amount } from "./format.tsx";
import { Icon, type IconName } from "./components/Icon.tsx";
import { t } from "./i18n/index.ts";
import type { View } from "./Sidebar.tsx";

/*
 * Navigation on a phone-sized screen (docs/07-android.md, phase 1): a bar at the bottom with the
 * main destinations takes the sidebar's place. "Računi" opens the list of accounts, "Više…" the
 * remaining screens.
 */

/** Screens reached through "Više…" (the bar marks it while one of them is shown). */
const MORE: View["kind"][] = ["bills", "budget", "cashflow", "categories", "payees", "settings", "more"];

export function BottomNav({ view, billsToHandle = 0, onSelect }: {
  view: View; billsToHandle?: number; onSelect: (v: View) => void;
}) {
  const tabs: { label: string; icon: IconName; to: View; active: boolean; count?: number }[] = [
    { label: t("Početna"), icon: "home", to: { kind: "home" }, active: view.kind === "home" },
    {
      label: t("Računi"), icon: "account", to: { kind: "accounts" },
      active: view.kind === "accounts" || view.kind === "account" || view.kind === "portfolio",
    },
    { label: t("Nadolazeće"), icon: "upcoming", to: { kind: "upcoming" }, active: view.kind === "upcoming" },
    { label: t("Analiza"), icon: "analytics", to: { kind: "analytics", nonce: Date.now() }, active: view.kind === "analytics" },
    { label: t("Više"), icon: "menu", to: { kind: "more" }, active: MORE.includes(view.kind), count: billsToHandle },
  ];
  return (
    <nav className="bottom-nav" aria-label={t("Glavni izbornik")}>
      {tabs.map((tab) => (
        <button key={tab.to.kind} className={"bottom-tab" + (tab.active ? " active" : "")} onClick={() => onSelect(tab.to)}
          aria-current={tab.active ? "page" : undefined}>
          <span className="bottom-icon">
            <Icon name={tab.icon} size={22} />
            {tab.count ? <span className="nav-count">{tab.count}</span> : null}
          </span>
          <span className="bottom-label">{tab.label}</span>
        </button>
      ))}
    </nav>
  );
}

/** "Računi" on a phone: the accounts with their balances, the portfolio, closed accounts. */
export function AccountsList({ accounts, portfolioValue, onSelect, onAddAccount, onDeleteAccount }: {
  accounts: AccountSummary[];
  portfolioValue: number | null;
  onSelect: (v: View) => void;
  onAddAccount: () => void;
  onDeleteAccount: (account: AccountSummary) => void;
}) {
  const [showClosed, setShowClosed] = useState(false);
  const open = accounts.filter((a) => !a.closed);
  const closed = accounts.filter((a) => a.closed);
  const total = open.reduce((s, a) => s + a.balance, 0) + (portfolioValue ?? 0);
  const row = (a: AccountSummary) => (
    <button key={a.id} className="menu-row" onClick={() => onSelect({ kind: "account", id: a.id })}>
      <Icon name="account" />
      <span className="menu-name">
        <span className="ellipsis">{a.name}</span>
        <span className="muted menu-sub">{a.type === "investment" ? t("ulaganja") : t("tekući")} · {a.currency}</span>
      </span>
      <Amount cents={a.balance} currency={a.currency} sensitive />
    </button>
  );
  return (
    <section className="view">
      <header className="view-header">
        <div>
          <h1>{t("Računi")}</h1>
          <div className="sub">{t("Otvoreni računi: {n}", { n: open.length })}</div>
        </div>
        <div className="balance-box">
          <span className="label">{t("Ukupno")}</span>
          <Amount cents={total} currency="EUR" sensitive />
        </div>
      </header>
      <div className="scroll">
        <div className="card menu-card">
          {open.map(row)}
          <button className="menu-row" onClick={() => onSelect({ kind: "portfolio" })}>
            <Icon name="portfolio" />
            <span className="menu-name">
              <span className="ellipsis">{t("Portfelj")}</span>
              <span className="muted menu-sub">{t("dionice, štednja")}</span>
            </span>
            {portfolioValue != null && <Amount cents={portfolioValue} sensitive />}
          </button>
        </div>
        <button className="btn menu-add" onClick={onAddAccount}><Icon name="plus" size={16} /> {t("Novi račun")}</button>
        {closed.length > 0 && (
          <div className="card menu-card">
            <button className="menu-row menu-toggle" onClick={() => setShowClosed((s) => !s)} aria-expanded={showClosed}>
              <Icon name="archive" />
              <span className="menu-name">{t("Zatvoreni računi ({n})", { n: closed.length })}</span>
              <span className="muted">{showClosed ? "▾" : "▸"}</span>
            </button>
            {showClosed && closed.map((a) => (
              <div key={a.id} className="menu-closed">
                {row(a)}
                <button className="menu-del" onClick={() => onDeleteAccount(a)}
                  title={t("Obriši račun {name}", { name: a.name })} aria-label={t("Obriši račun {name}", { name: a.name })}>
                  <Icon name="trash" size={18} />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

/** "Više…" on a phone: every screen that has no place on the bottom bar. */
export function MoreMenu({ billsToHandle = 0, dbPath, onSelect }: {
  billsToHandle?: number; dbPath: string; onSelect: (v: View) => void;
}) {
  const items: { label: string; icon: IconName; to: View; count?: number }[] = [
    { label: t("Pristigli računi"), icon: "bills", to: { kind: "bills" }, count: billsToHandle },
    { label: t("Budžet"), icon: "budget", to: { kind: "budget" } },
    { label: t("Tijek novca"), icon: "cashflow", to: { kind: "cashflow" } },
    { label: t("Kategorije"), icon: "categories", to: { kind: "categories" } },
    { label: t("Primatelji"), icon: "payees", to: { kind: "payees" } },
    { label: t("Portfelj"), icon: "portfolio", to: { kind: "portfolio" } },
    { label: t("Postavke"), icon: "settings", to: { kind: "settings" } },
  ];
  return (
    <section className="view">
      <header className="view-header">
        <h1>{t("Više")}</h1>
      </header>
      <div className="scroll">
        <div className="card menu-card">
          {items.map((i) => (
            <button key={i.to.kind} className="menu-row" onClick={() => onSelect(i.to)}>
              <Icon name={i.icon} />
              <span className="menu-name">{i.label}</span>
              {i.count ? <span className="nav-count">{i.count}</span> : <span className="muted">›</span>}
            </button>
          ))}
        </div>
        <div className="muted small-note menu-db" title={dbPath}>{dbPath.split(/[\\/]/).pop()}</div>
      </div>
    </section>
  );
}
