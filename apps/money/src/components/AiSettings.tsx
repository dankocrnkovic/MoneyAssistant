import { useEffect, useState } from "react";
import { formatDate } from "@money/core";
import type { Db } from "@money/db";
import { t, tError } from "../i18n/index.ts";
import { aiAvailable, aiErrorText, aiKeyCheck, aiKeyDelete, aiKeySave, aiProviders, readAiModels, type AiProvider } from "../ai.ts";
import {
  effortsOf, knownModels, loadChoice, modelName, modelsAreOld, NO_CHOICE, offeredModels, PRICES_FROM, receiptCost, recommendedEffort, recommendedModel, resolveChoice,
  saveChoice, type AiChoice, type AiEffort,
} from "../aiModels.ts";
import { loadSettings, saveSettings } from "../settings.ts";
import { protectionOf } from "../db.ts";
import { onSyncStatus, syncFolder } from "../sync.ts";
import { Modal, ConfirmDialog } from "./Modal.tsx";

const costFmt = new Intl.NumberFormat("hr-HR", { maximumSignificantDigits: 1 });

function effortName(effort: AiEffort): string {
  switch (effort) {
    case "none": return t("Bez");
    case "low": return t("Niska");
    case "medium": return t("Srednja");
    case "high": return t("Visoka");
  }
}

/** Where the key comes from and what it needs. */
const keyHelp = (provider: string) => (provider === "anthropic"
  ? t("Trebaš vlastiti API ključ s kreditom (platform.claude.com/keys/api-keys), izrađen za jedan workspace; obradu plaćaš pružatelju. Pretplata Claude Pro ne uključuje API, a Max, Ultra i Team imaju mjesečni kredit za API koji prvo treba zatražiti.")
  : t("Trebaš vlastiti API ključ s kreditom (platform.openai.com/api-keys); obradu plaćaš pružatelju. ChatGPT pretplata ne uključuje API."));

/** What the provider does with the data, by its own terms. */
const dataUse = (provider: string) => (provider === "anthropic"
  ? t("Prema uvjetima za API, Anthropic podatke ne koristi za učenje modela. Može ih čuvati do 30 dana, kod modela Opus i Fable najmanje 30 dana, a kod kršenja pravila do 2 godine.")
  : t("Prema uvjetima za API, OpenAI podatke ne koristi za učenje modela, a zbog nadzora zlouporabe može ih čuvati do 30 dana."));

/**
 * Settings card for reading receipt photos with an AI provider and the user's own API key.
 * Off at first; turning it on first says what is sent and to whom.
 */
export function AiSettings({ db, dbPath, onKeyChanged }: { db: Db; dbPath: string; onKeyChanged: () => void }) {
  const [settings, setSettings] = useState(loadSettings);
  const [providers, setProviders] = useState<AiProvider[] | null>(null);
  const [key, setKey] = useState("");
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState<"check" | "other" | null>(null);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [dialog, setDialog] = useState<"consent" | "delete" | null>(null);

  const [choice, setChoice] = useState<AiChoice>(NO_CHOICE);
  // The models live in local storage; a new number shows them again.
  const [, setModelsRead] = useState(0);

  const loadChoiceOf = async (id: string) => setChoice(await loadChoice(db, id));
  const load = async () => {
    setProviders(await aiProviders());
    await loadChoiceOf(loadSettings().aiProvider);
  };
  useEffect(() => {
    if (!aiAvailable) return;
    load().catch((e: unknown) => setMessage({ text: aiErrorText(e), ok: false }));
    // A key or the choice of a model can come from another device.
    return onSyncStatus(() => {
      setSettings(loadSettings());
      load().catch(() => undefined);
    });
  }, []);
  const provider = providers?.find((p) => p.id === settings.aiProvider) ?? providers?.[0] ?? null;
  const [listFor, hasKey] = [provider?.id, provider?.hasKey];
  // Quietly: without the list the last one read stays, or the one built in.
  const readModels = (id: string) => readAiModels(id).then(() => setModelsRead((n) => n + 1), () => undefined);
  useEffect(() => {
    if (listFor && hasKey && modelsAreOld(listFor)) void readModels(listFor);
  }, [listFor, hasKey]);
  if (!aiAvailable) return null;
  /** The key goes to the other devices only while a password protects the sync folder. */
  const shared = syncFolder(dbPath) !== null && protectionOf(dbPath) !== null;
  const models = provider ? knownModels(provider.id) : [];
  const use = provider && resolveChoice(provider.id, choice, models);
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
    await aiKeyCheck(id, resolveChoice(id, choice, knownModels(id)));
    return t("Ključ radi.");
  });
  const choose = (id: string, patch: Partial<AiChoice>) => {
    const next = { ...choice, ...patch };
    // The new model may not have the effort chosen for the last one.
    if (next.effort && resolveChoice(id, next, models).effort !== next.effort) next.effort = null;
    setMessage(null);
    setChoice(next);
    saveChoice(db, id, next).catch((e: unknown) => setMessage({ text: tError(e), ok: false }));
  };
  const refresh = (id: string) => run("other", async () => {
    await readAiModels(id);
    return t("Popis modela je osvježen.");
  });
  const save = async (id: string) => {
    let saved = false;
    const other = replacing;
    await run("other", async () => {
      await aiKeySave(id, key);
      saved = true;
      setKey("");
      setReplacing(false);
      await load();
      onKeyChanged();
      return null;
    });
    // Another key may use other models.
    if (saved && other) void readModels(id);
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
                onChange={(e) => {
                  update({ aiProvider: e.target.value, aiReceipts: false });
                  setMessage(null);
                  setKey("");
                  setReplacing(false);
                  setChoice(NO_CHOICE);
                  loadChoiceOf(e.target.value).catch((err: unknown) => setMessage({ text: tError(err), ok: false }));
                }}>
                {providers?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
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
          {use && <ModelRows provider={provider} choice={choice} busy={busy !== null} onChoose={(patch) => choose(provider.id, patch)} onRefresh={() => void refresh(provider.id)} />}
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
        {keyHelp(provider?.id ?? "openai")}
        {" "}
        {t("Provjera ključa šalje samo kratak probni upit, a popis modela samo ključ.")}
        {" "}
        {shared
          ? t("Ključ se, šifriran, sinkronizira na tvoje ostale uređaje; na svakom posebno uključuješ slanje fotografija.")
          : t("Ključ ostaje na ovom uređaju. Na ostale se sinkronizira samo kad je baza zaštićena lozinkom.")}
        {" "}
        {t("Model i razina razmišljanja spremaju se u bazu, pa vrijede na svim tvojim sinkroniziranim uređajima.")}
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
            <p>{dataUse(provider.id)} {t("Ništa se ne sprema u bazu dok ne potvrdiš obrazac.")}</p>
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

/** The model and how much it thinks, with about what a receipt costs. */
function ModelRows({ provider, choice, busy, onChoose, onRefresh }: {
  provider: AiProvider; choice: AiChoice; busy: boolean; onChoose: (patch: Partial<AiChoice>) => void; onRefresh: () => void;
}) {
  const { id } = provider;
  const models = knownModels(id);
  const use = resolveChoice(id, choice, models);
  const offered = offeredModels(id, models, choice.model);
  /** With the effort chosen now, or the recommended one where the model does not have it. */
  const cost = (model: string) => receiptCost(id, resolveChoice(id, { ...choice, model }, models));
  const label = (model: string, note: string | null) => {
    const usd = cost(model);
    return [modelName(id, model, models), usd !== null && t("oko {cost} USD", { cost: costFmt.format(usd) }), note].filter(Boolean).join(" · ");
  };
  const price = cost(use.model);
  const best = recommendedModel(id);
  const times = Math.round((price ?? 0) / (receiptCost(id, { model: best, effort: recommendedEffort(id, best) }) ?? Infinity));
  return (
    <>
      <div className="settings-row">
        <label className="settings-label" htmlFor="ai-model">{t("Model")}</label>
        <div className="form-inline">
          <select id="ai-model" className="cell select" value={choice.model ?? ""} disabled={busy} onChange={(e) => onChoose({ model: e.target.value || null })}>
            <option value="">{t("Preporučeno ({name})", { name: modelName(id, best, models) })}</option>
            {offered.map((m) => (
              <option key={m.id} value={m.id}>
                {label(m.id, m.ends ? t("dostupan do {date}", { date: formatDate(m.ends) }) : null)}
              </option>
            ))}
            {choice.model && !offered.some((m) => m.id === choice.model) && (
              <option value={choice.model}>{label(choice.model, t("nije na popisu pružatelja"))}</option>
            )}
          </select>
          {provider.hasKey && <button className="link" disabled={busy} onClick={onRefresh}>{t("Osvježi popis")}</button>}
        </div>
      </div>
      <div className="settings-row">
        <label className="settings-label" htmlFor="ai-effort">{t("Razina razmišljanja")}</label>
        <div className="form-inline">
          <select id="ai-effort" className="cell select" value={choice.effort === use.effort ? use.effort : ""} disabled={busy}
            onChange={(e) => onChoose({ effort: (e.target.value || null) as AiEffort | null })}>
            <option value="">{t("Preporučeno ({name})", { name: effortName(recommendedEffort(id, use.model)) })}</option>
            {effortsOf(id, use.model, models).map((e) => <option key={e} value={e}>{effortName(e)}</option>)}
          </select>
          <span className="muted small-note">
            {price === null ? t("Cijenu ovog modela provjeri kod pružatelja.")
              : t("Oko {cost} USD po računu, procjena prema cijenama od {date}", { cost: costFmt.format(price), date: formatDate(PRICES_FROM) })}
            {times > 1 && <> {t("To je oko {n} puta više od preporučenog.", { n: times })}</>}
            {(use.effort === "medium" || use.effort === "high") && <> {t("Odgovor se čeka dulje, a u obrascu možeš nastaviti i bez AI.")}</>}
          </span>
        </div>
      </div>
    </>
  );
}
