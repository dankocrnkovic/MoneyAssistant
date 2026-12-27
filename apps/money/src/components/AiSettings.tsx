import { useEffect, useState } from "react";
import { t } from "../i18n/index.ts";
import { aiAvailable, aiErrorText, aiKeyCheck, aiKeyDelete, aiKeySave, aiProviders, type AiProvider } from "../ai.ts";
import { loadSettings, saveSettings } from "../settings.ts";
import { protectionOf } from "../db.ts";
import { onSyncStatus, syncFolder } from "../sync.ts";
import { Modal, ConfirmDialog } from "./Modal.tsx";

/**
 * Settings card for reading receipt photos with an AI provider and the user's own API key
 *. Off at first; turning it on first says what is sent and to whom.
 */
export function AiSettings({ dbPath, onKeyChanged }: { dbPath: string; onKeyChanged: () => void }) {
  const [settings, setSettings] = useState(loadSettings);
  const [providers, setProviders] = useState<AiProvider[] | null>(null);
  const [key, setKey] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState<"check" | "other" | null>(null);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [dialog, setDialog] = useState<"consent" | "delete" | null>(null);

  const load = async () => setProviders(await aiProviders());
  useEffect(() => {
    if (!aiAvailable) return;
    load().catch((e: unknown) => setMessage({ text: aiErrorText(e), ok: false }));
    // A key can come from another device, or be deleted there.
    return onSyncStatus(() => {
      setSettings(loadSettings());
      load().catch(() => undefined);
    });
  }, []);
  if (!aiAvailable) return null;
  /** The key goes to the other devices only while a password protects the sync folder. */
  const shared = syncFolder(dbPath) !== null && protectionOf(dbPath) !== null;

  const provider = providers?.find((p) => p.id === settings.aiProvider) ?? providers?.[0] ?? null;
  const update = (patch: Parameters<typeof saveSettings>[0]) => setSettings(saveSettings(patch));

  const run = async (kind: "check" | "other", action: () => Promise<string | null>) => {
    setBusy(kind);
    setMessage(null);
    try {
      const done = await action();
      if (done) setMessage({ text: done, ok: true });
    } catch (e) {
      setMessage({ text: aiErrorText(e), ok: false });
    } finally {
      setBusy(null);
    }
  };
  const check = (id: string) => run("check", async () => {
    await aiKeyCheck(id);
    return t("Ključ radi.");
  });
  const save = async (id: string) => {
    let saved = false;
    await run("other", async () => {
      await aiKeySave(id, key);
      saved = true;
      setKey("");
      setReplacing(false);
      await load();
      onKeyChanged();
      return null;
    });
    if (saved) await check(id);
  };
  const remove = (id: string) => run("other", async () => {
    setDialog(null);
    await aiKeyDelete(id);
    update({ aiReceipts: false });
    await load();
    onKeyChanged();
    return shared
      ? t("Ključ je obrisan. S ostalih uređaja briše se kad se sinkroniziraju. Da više nigdje ne vrijedi, opozovi ga i kod pružatelja.")
      : t("Ključ je obrisan s ovog uređaja. Da više nigdje ne vrijedi, opozovi ga i kod pružatelja.");
  });

  const entering = provider && (!provider.hasKey || replacing);
  return (
    <div className="card">
      <h2>{t("AI obrada računa")}</h2>
      {provider && (
        <>
          <div className="settings-row">
            <label className="settings-label" htmlFor="ai-provider">{t("Pružatelj")}</label>
            <div className="form-inline">
              <select id="ai-provider" className="cell select" value={provider.id}
                onChange={(e) => { update({ aiProvider: e.target.value, aiReceipts: false }); setMessage(null); setKey(""); setReplacing(false); }}>
                {providers?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
              <span className="muted">{t("Model: {model}", { model: provider.model })}</span>
            </div>
          </div>
          <div className="settings-row">
            {entering
              ? <label className="settings-label" htmlFor="ai-key">{t("API ključ")}</label>
              : <span className="settings-label">{t("API ključ")}</span>}
            {entering ? (
              <div className="form-inline grow">
                <input id="ai-key" className="cell path-input" type="password" value={key} autoComplete="off" spellCheck={false}
                  onChange={(e) => setKey(e.target.value)} onKeyDown={(e) => e.key === "Enter" && key.trim() && void save(provider.id)} />
                <button className="btn primary" disabled={busy !== null || !key.trim()} onClick={() => void save(provider.id)}>{t("Spremi ključ")}</button>
                {replacing && <button className="link" onClick={() => { setReplacing(false); setKey(""); }}>{t("Odustani")}</button>}
              </div>
            ) : (
              <div className="form-inline">
                <span>{t("Spremljen u sigurnom spremištu sustava")}</span>
                <button className="btn" disabled={busy !== null} onClick={() => void check(provider.id)}>
                  {busy === "check" ? t("Provjeravam…") : t("Provjeri ključ")}
                </button>
                <button className="btn" disabled={busy !== null} onClick={() => setDialog("delete")}>{t("Obriši ključ")}</button>
                <button className="link" disabled={busy !== null} onClick={() => { setReplacing(true); setMessage(null); }}>{t("Zamijeni…")}</button>
              </div>
            )}
          </div>
          <div className="settings-row">
            <span className="settings-label" />
            <label className="check settings-check">
              <input type="checkbox" checked={settings.aiReceipts && provider.hasKey} disabled={!provider.hasKey || busy !== null}
                onChange={(e) => (e.target.checked ? setDialog("consent") : update({ aiReceipts: false }))} />
              {t("Šalji fotografije računa na AI obradu")}
            </label>
          </div>
        </>
      )}
      {message && <div className={message.ok ? "muted" : "form-error"} role="status">{message.text}</div>}
      <p className="muted small-note">
        {t("Neobavezno. Kad je uključeno, AI čita stavke s fotografije računa, bira kategorije i po potrebi dijeli trošak. Kad je isključeno, račun se čita samo na ovom uređaju.")}
        {" "}
        {t("Trebaš vlastiti API ključ s kreditom (OpenAI: platform.openai.com/api-keys); obradu plaćaš pružatelju, oko 0,001 USD po računu. ChatGPT pretplata ne uključuje API. Provjera ključa šalje samo kratak probni upit.")}
        {" "}
        {shared
          ? t("Ključ se, šifriran, sinkronizira na tvoje ostale uređaje; na svakom posebno uključuješ slanje fotografija.")
          : t("Ključ ostaje na ovom uređaju. Na ostale se sinkronizira samo kad je baza zaštićena lozinkom.")}
      </p>
      {dialog === "consent" && provider && (
        <Modal title={t("Slanje računa: {name}", { name: provider.name })} onClose={() => setDialog(null)} width={520} fullScreen={false}>
          <div className="modal-body">
            <p>{t("Kad slikaš ili otvoriš račun u obrascu za novu transakciju, {name} dobiva:", { name: provider.name })}</p>
            <ul>
              <li>{t("fotografiju računa, smanjenu i bez podataka o mjestu snimanja;")}</li>
              <li>{t("nazive svih kategorija;")}</li>
              <li>{t("nazive najviše 300 primatelja kojima najčešće plaćaš, među njima i osoba.")}</li>
            </ul>
            <p>{t("Ne šalju se stanja i nazivi tvojih računa (bankovnih, kartica, gotovine) ni transakcije.")}</p>
            <p>{t("Prema uvjetima za API, OpenAI podatke ne koristi za učenje modela, a zbog nadzora zlouporabe može ih čuvati do 30 dana. Ništa se ne sprema u bazu dok ne potvrdiš obrazac.")}</p>
          </div>
          <div className="modal-actions">
            <button className="btn" onClick={() => setDialog(null)}>{t("Odustani")}</button>
            <button className="btn primary" autoFocus onClick={() => { update({ aiReceipts: true, aiProvider: provider.id }); setDialog(null); }}>{t("Uključi")}</button>
          </div>
        </Modal>
      )}
      {dialog === "delete" && provider && (
        <ConfirmDialog title={t("Obriši ključ")} confirmLabel={t("Obriši")}
          message={shared ? t("API ključ briše se sa svih tvojih sinkroniziranih uređaja, a AI obrada računa se isključuje.")
            : t("API ključ briše se s ovog uređaja, a AI obrada računa se isključuje.")}
          onCancel={() => setDialog(null)} onConfirm={() => void remove(provider.id)} />
      )}
    </div>
  );
}
