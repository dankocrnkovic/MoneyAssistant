import { useEffect, useState } from "react";
import { t } from "../i18n/index.ts";
import { loadOutlookFolders, outlookDisconnect, outlookFolders, saveOutlookFolders, type ChosenFolder, type OutlookFolder } from "../outlook.ts";
import { MailAccountBlock, MailChip, type AccountProps } from "./MailAccountBlock.tsx";

/**
 * A connected Outlook.com account in the settings card for bills from mail: the mail folders that
 * hold bills, picked from the mailbox.
 */
export function OutlookSettings(props: AccountProps) {
  const { account, onChange } = props;
  const [folders, setFolders] = useState(() => loadOutlookFolders(account));
  /** All folders of the mailbox, once loaded. */
  const [mailbox, setMailbox] = useState<OutlookFolder[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  /** Raised to read the mailbox again. */
  const [attempt, setAttempt] = useState(0);

  /** Changes what is saved now: a scan may have marked folders as read in the meantime. */
  const change = (edit: (folders: ChosenFolder[]) => ChosenFolder[]) => {
    setFolders(saveOutlookFolders(account, edit(loadOutlookFolders(account))));
    onChange();
  };

  useEffect(() => {
    if (props.waiting) return;
    let live = true;
    setError(null);
    outlookFolders(account.id).then((all) => {
      if (!live) return;
      setMailbox(all);
      // A folder renamed in Outlook.com is the same folder.
      const name = (f: ChosenFolder) => all.find((x) => x.id === f.id)?.name ?? f.name;
      if (loadOutlookFolders(account).some((f) => name(f) !== f.name)) change((chosen) => chosen.map((f) => ({ ...f, name: name(f) })));
    }, (e) => live && setError(e));
    return () => {
      live = false;
    };
  }, [account.id, props.waiting, attempt]);

  const unknown = (f: ChosenFolder) => mailbox !== null && !mailbox.some((x) => x.id === f.id);
  const others = mailbox?.filter((x) => !folders.some((f) => f.id === x.id)) ?? [];

  return (
    <MailAccountBlock {...props} provider="Outlook.com" error={error} onRetry={() => setAttempt((n) => n + 1)} disconnect={outlookDisconnect}
      disconnectNote={t("Prijava se briše s ovog računala. Već preuzeti računi ostaju. Dopuštenje kod Microsofta možeš ukloniti na stranici account.live.com/consent/Manage.")}>
      <span className="muted">{t("Mape s računima")}</span>
      {folders.map((f) => (
        <MailChip key={f.id} name={f.name} unknown={unknown(f) && t("Ove mape više nema u Outlook.com pošti.")}
          onRemove={() => change((all) => all.filter((x) => x.id !== f.id))} />
      ))}
      {mailbox ? (
        <select className="mini mail-folder-pick" value="" disabled={!others.length} aria-label={t("+ Dodaj mapu")}
          onChange={(e) => {
            const folder = others.find((f) => f.id === e.target.value);
            if (folder) change((all) => [...all, { id: folder.id, name: folder.name }]);
          }}>
          <option value="">{t("+ Dodaj mapu")}</option>
          {others.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
        </select>
      ) : !error && <span className="muted">{t("Učitavam mape…")}</span>}
    </MailAccountBlock>
  );
}
