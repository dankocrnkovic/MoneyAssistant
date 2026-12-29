import { useEffect, useId, useState } from "react";
import { editLabel, findLabels, gmailDisconnect, gmailLabels, loadGmailLabels, saveGmailLabels, wholeLabels } from "../gmail.ts";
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
    gmailLabels(account.id).then((l) => {
      if (!live) return;
      setGmail(l);
      const chosen = loadGmailLabels(account);
      const whole = wholeLabels(chosen, l);
      if (whole.join("\n") !== chosen.join("\n")) save(whole);
    }, (e) => live && setError(e));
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
    const found = findLabels(editing.text, gmail ?? []);
    if (found.length > 1) return setInvalid(several(found));
    const next = editLabel(labels, found[0] ?? editing.text, editing.index ?? undefined);
    if (!Array.isArray(next)) return setInvalid(t(next.error));
    save(next);
    stop();
  };
  const several = (found: string[]) => t("U Gmailu je više takvih oznaka: {labels}. Upiši puni naziv.", { labels: found.join(", ") });
  /** Why bills cannot be read under a chosen label. */
  const problem = (label: string) => {
    if (!gmail || gmail.some((g) => g.toLowerCase() === label.toLowerCase())) return false;
    const found = findLabels(label, gmail);
    return found.length > 1 ? several(found) : t("Ove oznake nema u Gmailu.");
  };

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
        <MailChip key={label} name={label} unknown={problem(label)}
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
