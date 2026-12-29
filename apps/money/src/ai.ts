import { invoke } from "@tauri-apps/api/core";
import type { AiReceiptQuestion } from "@money/core";
import type { SyncStore } from "@money/db";
import { rememberModels, usableModels, type AiUse } from "./aiModels.ts";
import { inTauri } from "./db.ts";
import { t } from "./i18n/index.ts";
import { loadSettings, saveSettings } from "./settings.ts";

/**
 * The AI provider for receipt photos. Rust holds the API key and makes the
 * calls (src-tauri/src/ai.rs): the key goes there once, when the user saves it, and there is no
 * command to read it back. In the browser (development) a made-up provider answers (dev/fakeAi.ts).
 */
export interface AiProvider {
  id: string;
  name: string;
  hasKey: boolean;
}

export const aiAvailable = inTauri || import.meta.env.DEV;

/** Why the AI gave no answer: a kind from src-tauri/src/ai.rs, or one of this side's. */
export class AiFailure extends Error {
  constructor(readonly kind: string, readonly code: string | null = null) {
    super(kind);
  }
}

async function call<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  try {
    if (inTauri) return await invoke<T>(command, args);
    const res = await fetch("/__dev_ai", { method: "POST", headers: { "X-Money-Dev": "1" }, body: JSON.stringify({ command, ...args }) });
    const body: unknown = await res.json();
    if (!res.ok) throw body;
    return body as T;
  } catch (e) {
    const { kind, code } = (e ?? {}) as { kind?: unknown; code?: unknown };
    throw new AiFailure(typeof kind === "string" ? kind : "response", typeof code === "string" ? code : null);
  }
}

export const aiProviders = () => call<AiProvider[]>("ai_providers");
export const aiKeySave = (provider: string, key: string) => call<void>("ai_key_save", { provider, key });
export const aiKeyDelete = (provider: string) => call<void>("ai_key_delete", { provider });

/**
 * Brings the providers' keys in step with the sync folder, only while a password protects it
 * (`folderKey` is the id of its key). Rust seals and opens them; here passes only the sealed text.
 * Without a password a sealed key left there is removed, and each device keeps its own.
 */
export async function syncAiKeys(store: SyncStore, folderKey: string | null): Promise<void> {
  const DIR = "keys";
  if (!folderKey) {
    for (const f of await store.list(DIR)) if (/^ai-[a-z0-9]+$/.test(f)) await store.remove(`${DIR}/${f}`);
    return;
  }
  for (const { id } of await aiProviders()) {
    const path = `${DIR}/ai-${id}`;
    const r = await call<{ write: string | null; changed: boolean; hasKey: boolean }>(
      "ai_key_sync", { provider: id, folderKey, sealed: await store.readText(path) });
    if (r.write) await store.writeText(path, r.write);
    // Deleted on another device: receipts are read here without AI again.
    if (r.changed && !r.hasKey && id === loadSettings().aiProvider) saveSettings({ aiReceipts: false });
  }
}

/** Asks the provider a short question without the user's data; throws an AiFailure when it does not work. */
export const aiKeyCheck = (provider: string, choice: AiUse) => call<void>("ai_key_check", { provider, choice });
/** Reads the provider's list of models anew and keeps those that can read a receipt. Sends nothing but the key. */
export async function readAiModels(provider: string): Promise<void> {
  const models = usableModels(provider, await call<unknown>("ai_models", { provider }), new Date().toISOString().slice(0, 10));
  if (!models.length) throw new AiFailure("response", "models");
  rememberModels(provider, models);
}
/** The answer to a question about a photo (JPEG, base64): JSON text that follows the question's schema. */
export const aiAsk = (provider: string, choice: AiUse, question: AiReceiptQuestion, image: string) =>
  call<string>("ai_ask", { provider, choice, request: { ...question, image } });

/** A failure as a sentence for the user. */
export function aiErrorText(e: unknown): string {
  const { kind, code } = e instanceof AiFailure ? e : new AiFailure("response");
  const text = reason(kind);
  return code ? `${text} (${code})` : text;
}

function reason(kind: string): string {
  switch (kind) {
    case "no_key": return t("Nema spremljenog API ključa. Upiši ga u Postavkama.");
    case "key_format": return t("Ovo ne izgleda kao API ključ. Kopiraj cijeli ključ, bez razmaka.");
    case "store": return t("Sigurno spremište sustava nije dostupno.");
    case "offline": return t("Nema veze s AI pružateljem. Provjeri internet.");
    case "timeout": return t("AI pružatelj nije odgovorio na vrijeme.");
    case "key": return t("AI pružatelj je odbio API ključ ili ključ nema pristup modelu.");
    case "quota": return t("Na računu kod AI pružatelja nema kredita ili je dosegnuto ograničenje potrošnje.");
    case "rate": return t("Previše zahtjeva u kratkom vremenu. Pokušaj ponovno za minutu.");
    case "region": return t("AI pružatelj ne radi u ovoj zemlji.");
    case "model": return t("AI model nije dostupan ovom API ključu ili ne podržava ovaj zahtjev. Odaberi drugi u Postavkama.");
    case "request": return t("AI pružatelj je odbio zahtjev. Provjeri je li ključ izrađen za jedan workspace i nije li dosegnuta tvoja granica potrošnje.");
    case "server": return t("AI pružatelj trenutačno ima smetnje. Pokušaj ponovno kasnije.");
    case "refused": return t("AI je odbio obraditi ovu fotografiju.");
    case "incomplete": return t("AI nije dovršio odgovor.");
    case "image": return t("Fotografija se ne može pripremiti za slanje.");
    case "not_receipt": return t("AI na fotografiji ne vidi račun.");
    default: return t("AI je vratio neispravan odgovor.");
  }
}
