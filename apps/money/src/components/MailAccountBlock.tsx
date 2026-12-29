import { useState, type ReactNode } from "react";
import { onMobile } from "../db.ts";
import { t, tError } from "../i18n/index.ts";
import type { MailAccount } from "../mail.ts";
import { Icon } from "./Icon.tsx";
import { ConfirmDialog } from "./Modal.tsx";
import { RowMenu } from "./RowMenu.tsx";

/** While a sign-in is going on: on a phone its page is over the app, where it can also be closed. */
export const signingIn = () => (onMobile ? t("Prijavljujem…") : t("Dovrši prijavu u pregledniku…"));

/** What the settings card (MailSettings.tsx) gives each account's block. */
export interface AccountProps {
  account: MailAccount;
  /** This account's sign-in waits for the browser. */
  waiting: boolean;
  /** Some sign-in is going on: another one has to wait. */
  busy: boolean;
  onReconnect: () => void;
  onCancel: () => void;
  onDisconnected: () => void;
  /** Its labels or folders have changed. */
  onChange: () => void;
}

/**
 * One connected account in the settings card for bills from mail: the address, a menu with what is
 * seldom needed, and as `children` the labels or folders with bills.
 */
export function MailAccountBlock({
  account, waiting, busy, onReconnect, onCancel, onDisconnected, provider, error, onRetry, disconnect, disconnectNote, children,
}: Omit<AccountProps, "onChange"> & {
  provider: string;
  /** The mailbox could not be read. */
  error: unknown;
  onRetry: () => void;
  disconnect: (id: string) => Promise<void>;
  disconnectNote: ReactNode;
  children: ReactNode;
}) {
  const [confirming, setConfirming] = useState(false);
  const [failed, setFailed] = useState<unknown>(null);
  // The errors of an expired sign-in say so (src-tauri/src/gmail.rs, microsoft.rs).
  const expired = String(error).includes("Ponovno poveži");

  const run = async () => {
    setConfirming(false);
    setFailed(null);
    try {
      await disconnect(account.id);
      onDisconnected();
    } catch (e) {
      setFailed(e);
    }
  };

  return (
    <div className="mail-block">
      <div className="mail-block-head">
        <Icon name="bills" />
        <div className="mail-block-name">
          <div>{provider}</div>
          <div className="muted" title={account.email ?? undefined}>{waiting ? signingIn() : account.email ?? "?"}</div>
        </div>
        {waiting ? !onMobile && <button className="btn" onClick={onCancel}>{t("Odustani")}</button> : (
          <RowMenu items={[
            { label: t("Ponovno poveži"), onClick: onReconnect, disabled: busy },
            { label: t("Odspoji…"), onClick: () => setConfirming(true), disabled: busy, danger: true, separator: true },
          ]} />
        )}
      </div>
      {!!failed && <div className="form-error">{tError(failed)}</div>}
      {!!error && !waiting && (
        <div className="mail-block-error">
          <span className="form-error">{tError(error)}</span>
          <button className="btn" disabled={busy} onClick={expired ? onReconnect : onRetry}>
            {expired ? t("Ponovno poveži") : t("Pokušaj ponovno")}
          </button>
        </div>
      )}
      <div className="mail-choice">{children}</div>
      {confirming && (
        <ConfirmDialog
          title={t("Odspoji {email}", { email: account.email ?? provider })}
          message={disconnectNote}
          confirmLabel={t("Odspoji")}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void run()}
        />
      )}
    </div>
  );
}

/** A chosen label or folder. `onEdit`: its name can be changed. */
export function MailChip({ name, unknown, onEdit, onRemove }: { name: string; unknown?: string | false; onEdit?: () => void; onRemove: () => void }) {
  return (
    <span className={"mail-chip" + (unknown ? " unknown" : "")} title={unknown || undefined}>
      {onEdit
        ? <button className="mail-chip-name" title={unknown || t("Uredi")} onClick={onEdit}>{name}</button>
        : <span className="mail-chip-name">{name}</span>}
      <button className="mail-chip-remove" title={t("Ukloni")} aria-label={`${t("Ukloni")}: ${name}`} onClick={onRemove}>×</button>
    </span>
  );
}
