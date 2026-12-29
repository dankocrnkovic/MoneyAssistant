import { useEffect, useId, useState } from "react";
import { editLabel, gmailDisconnect, gmailLabels, loadGmailLabels, saveGmailLabels } from "../gmail.ts";
import { t } from "../i18n/index.ts";
import { openPage } from "./AboutSettings.tsx";
import { MailAccountBlock, MailChip, type AccountProps } from "./MailAccountBlock.tsx";

/**
 * A connected Gmail account in the settings card for bills from mail: the Gmail labels whose mails
 * hold bills (added, renamed, removed). They are kept on this device, like the other settings.
 */
export function GmailSettings(props: AccountProps) {
  const { account, onChange } = props;
  const [labels, setLabels] = useState(() => loadGmailLabels(account));
  /** The user's labels in Gmail, once loaded. */
  const [gmail, setGmail] = useState<string[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  /** What is wrong with the name being entered. */
  const [invalid, setInvalid] = useState<string | null>(null);
  /** The label being renamed, or a new one (index null). */
  const [editing, setEditing] = useState<{ index: number | null; text: string } | null>(null);
  /** Raised to read the mailbox again. */
  const [attempt, setAttempt] = useState(0);
  const listId = useId();

  useEffect(() => {
    if (props.waiting) return;
    let live = true;
    setError(null);
    gmailLabels(account.id).then((l) => live && setGmail(l), (e) => live && setError(e));
    return () => {
      live = false;
    };
  }, [account.id, props.waiting, attempt]);

  const save = (next: string[]) => {
    setLabels(saveGmailLabels(account, next));
    onChange();
  };
  const stop = () => {
    setEditing(null);
    setInvalid(null);
  };
  const enter = () => {
    if (!editing) return;
    const next = editLabel(labels, editing.text, editing.index ?? undefined);
    if (!Array.isArray(next)) return setInvalid(t(next.error));
    save(next);
    stop();
  };
  const unknown = (label: string) => gmail !== null && !gmail.some((g) => g.toLowerCase() === label.toLowerCase());

  const field = editing && (
    <span className="mail-label-edit">
      <input className="cell" value={editing.text} autoFocus list={listId} placeholder={t("npr. Režije")} aria-label={t("Oznake s računima")}
        aria-invalid={!!invalid}
        onChange={(e) => {
          setEditing({ ...editing, text: e.target.value });
          setInvalid(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") enter();
          if (e.key === "Escape") stop();
        }} />
      <button className="mini primary" onClick={enter}>{editing.index === null ? t("Dodaj") : t("Spremi")}</button>
      <button className="mini" onClick={stop}>{t("Odustani")}</button>
    </span>
  );
  return (
    <MailAccountBlock {...props} provider="Gmail" error={error} onRetry={() => setAttempt((n) => n + 1)} disconnect={gmailDisconnect}
      disconnectNote={<>
        <p>{t("Prijava se briše samo s ovog uređaja. Već preuzeti računi ostaju.")}</p>
        <p>{t("Pristup za sve uređaje možeš ukloniti na svom Google računu. Time prestaje i sinkronizacija preko Google Drivea, ako je koristiš s tim računom.")}</p>
        <p><button className="link" onClick={() => void openPage("google-account").catch(setError)}>{t("Aplikacije s pristupom Google računu")} ↗</button></p>
      </>}>
      <span className="muted">{t("Oznake s računima")}</span>
      {labels.map((label, i) => editing?.index === i ? <span key={label}>{field}</span> : (
        <MailChip key={label} name={label} unknown={unknown(label) && t("Ove oznake nema u Gmailu.")}
          onEdit={() => {
            setInvalid(null);
            setEditing({ index: i, text: label });
          }}
          onRemove={() => {
            stop();
            save(labels.filter((_, n) => n !== i));
          }} />
      ))}
      {editing?.index === null ? field : (
        <button className="mini" onClick={() => {
          setInvalid(null);
          setEditing({ index: null, text: "" });
        }}>{t("+ Dodaj oznaku")}</button>
      )}
      {invalid && <div className="form-error" role="alert">{invalid}</div>}
      <datalist id={listId}>{gmail?.map((g) => <option key={g} value={g} />)}</datalist>
    </MailAccountBlock>
  );
}
