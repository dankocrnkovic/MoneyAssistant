import { getSetting, setSetting, type Db } from "@money/db";

/**
 * Which AI model reads the receipts and how much it thinks first. The providers list the models a
 * key may use (ai_models in src-tauri/src/ai.rs). Anthropic also says what each can do, OpenAI
 * only names them, so what is known about its models is below. Neither gives prices.
 *
 * The choice is kept in the database, one setting per provider, so it syncs to the user's other
 * devices. Whether photos are sent at all, and to whom, stays with each device (settings.ts).
 */
export const EFFORTS = ["none", "low", "medium", "high"] as const;
export type AiEffort = (typeof EFFORTS)[number];

export interface AiModel {
  id: string;
  name: string;
  /** Models of one line replace each other (Haiku 5.5, Haiku 6…); only the newest is offered. */
  line: string;
  /** Orders the models of a line: the larger is newer. */
  age: number;
  /** The provider will turn it off: shown only to who already uses it. */
  retiring: boolean;
  /** Date it stops working, when known. */
  ends: string | null;
  /** How much it can think, of the levels the app offers. */
  efforts: AiEffort[];
}

/** What the user chose; null: the app's recommendation, also when a later version changes it. */
export interface AiChoice {
  model: string | null;
  effort: AiEffort | null;
}

/** What is asked for. */
export interface AiUse {
  model: string;
  effort: AiEffort;
}

export const NO_CHOICE: AiChoice = { model: null, effort: null };

// ---------- what this version knows ----------

const RECOMMENDED: Record<string, AiUse> = {
  openai: { model: "gpt-6-luna", effort: "none" },
  anthropic: { model: "claude-haiku-5-5", effort: "low" },
};

const ALL: AiEffort[] = [...EFFORTS];
/** The model always thinks. */
const THINKS: AiEffort[] = ["low", "medium", "high"];

/** The day the prices and the models below were read from the providers' pages. */
export const PRICES_FROM = "2026-12-29";

interface KnownModel {
  id: string;
  name: string;
  line: string;
  efforts: AiEffort[];
  /** USD for a million tokens in and out. */
  price: [number, number];
}

const KNOWN: Record<string, KnownModel[]> = {
  openai: [
    { id: "gpt-6-luna", name: "GPT-6 Luna", line: "luna", efforts: ALL, price: [0.1, 0.5] },
    { id: "gpt-6.1-terra", name: "GPT-6.1 Terra", line: "terra", efforts: ALL, price: [1, 5] },
    { id: "gpt-6.2-sol", name: "GPT-6.2 Sol", line: "sol", efforts: THINKS, price: [2, 10] },
    { id: "gpt-6.3-astra", name: "GPT-6.3 Astra", line: "astra", efforts: THINKS, price: [8, 40] },
  ],
  anthropic: [
    { id: "claude-haiku-5-5", name: "Claude Haiku 5.5", line: "haiku", efforts: ALL, price: [0.1, 0.5] },
    { id: "claude-sonnet-5-6", name: "Claude Sonnet 5.6", line: "sonnet", efforts: THINKS, price: [2, 10] },
    { id: "claude-opus-5-6", name: "Claude Opus 5.6", line: "opus", efforts: THINKS, price: [4, 20] },
    { id: "claude-fable-5-2", name: "Claude Fable 5.2", line: "fable", efforts: THINKS, price: [8, 40] },
  ],
};

const known = (provider: string, id: string) => KNOWN[provider]?.find((m) => m.id === id);

/** The models offered before the provider's list was read. */
export const builtInModels = (provider: string): AiModel[] =>
  (KNOWN[provider] ?? []).map(({ id, name, line, efforts }) => ({ id, name, line, efforts, age: 0, retiring: false, ends: null }));

// ---------- the providers' lists ----------

type Json = Record<string, unknown>;
const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const at = (v: unknown, ...path: string[]): unknown => path.reduce<unknown>((o, k) => (isObject(o) ? o[k] : undefined), v);
const day = (v: unknown) => (typeof v === "string" ? /^\d{4}-\d{2}-\d{2}/.exec(v)?.[0] ?? null : null);
/** As ai.rs takes them. */
const ID = /^[a-z0-9.-]{1,80}$/;

/** A Claude model that reads photos and answers in the asked form, as the list describes it. */
function anthropicModel(m: Json, id: string): AiModel | null {
  const can = (...path: string[]) => at(m.capabilities, ...path, "supported") === true;
  if (!can("image_input") || !can("structured_outputs") || !can("effort", "low")) return null;
  // Mythos is only for organizations Anthropic has checked. A model without a line has no place among the others.
  if (typeof m.line !== "string" || m.line === "mythos") return null;
  if (m.lifecycle !== "active" && m.lifecycle !== "deprecated") return null;
  const retiring = m.lifecycle === "deprecated";
  return {
    id, name: typeof m.display_name === "string" && m.display_name ? m.display_name : id, line: m.line,
    age: Date.parse(String(m.created_at)) || 0, retiring, ends: retiring ? day(m.retires_at) : null,
    efforts: EFFORTS.filter((e) => (e === "none" ? can("thinking", "types", "disabled") : can("effort", e))),
  };
}

/** Text models for special work, or with parts of the API the app does not use. */
const NOT_FOR_RECEIPTS = ["cyber", "codex", "pro", "chat", "search", "audio", "realtime", "live", "image", "transcribe", "translate", "tts"];
/** The lines whose models can answer without thinking; the others refuse that. */
const LIGHT_LINES = ["luna", "terra"];

/**
 * An OpenAI model by its name: "gpt-<version>-<line>", from version 6 on, where all of them read
 * photos. A model made after this version of the app is taken like the others of its line.
 */
function openAiModel(m: Json, id: string, today: string): AiModel | null {
  const [, major, minor, line] = /^gpt-(\d+)(?:\.(\d+))?-([a-z]+)$/.exec(id) ?? [];
  if (!major || Number(major) < 6 || NOT_FOR_RECEIPTS.includes(line)) return null;
  const ends = day(m.shutdown_date);
  if (ends && ends <= today) return null;
  return {
    id, name: `GPT-${major}${minor ? `.${minor}` : ""} ${line[0].toUpperCase()}${line.slice(1)}`, line,
    age: Number(major) * 1000 + Number(minor ?? 0), retiring: ends !== null, ends,
    efforts: known("openai", id)?.efforts ?? (LIGHT_LINES.includes(line) ? ALL : THINKS),
  };
}

/** The models from a provider's list that can read a receipt. */
export function usableModels(provider: string, list: unknown, today: string): AiModel[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((m: unknown) => {
    if (!isObject(m) || typeof m.id !== "string" || !ID.test(m.id)) return [];
    const model = provider === "anthropic" ? anthropicModel(m, m.id) : provider === "openai" ? openAiModel(m, m.id, today) : null;
    return model ? [model] : [];
  });
}

/** The models to choose from, from the cheapest line: the newest of each, and the chosen one also when it is older. */
export function offeredModels(provider: string, models: readonly AiModel[], chosen: string | null): AiModel[] {
  const newest = new Map<string, AiModel>();
  for (const m of models) {
    const other = newest.get(m.line);
    if (!m.retiring && (!other || m.age > other.age)) newest.set(m.line, m);
  }
  const order = (KNOWN[provider] ?? []).map((k) => k.line);
  const place = (m: AiModel) => (order.includes(m.line) ? order.indexOf(m.line) : order.length);
  return models.filter((m) => newest.get(m.line) === m || m.id === chosen)
    .sort((a, b) => place(a) - place(b) || a.line.localeCompare(b.line) || b.age - a.age);
}

// ---------- the choice ----------

/** What the app uses when the user chose nothing; for a model the user chose, the least thinking that is safe to ask for. */
export function recommendedEffort(provider: string, model: string): AiEffort {
  const r = RECOMMENDED[provider];
  return r?.model === model ? r.effort : "low";
}

export const recommendedModel = (provider: string): string => RECOMMENDED[provider]?.model ?? "";

/** How much a model can think. One this device knows nothing about, chosen on another, can surely do the common levels. */
export const effortsOf = (provider: string, model: string, models: readonly AiModel[]): AiEffort[] =>
  models.find((m) => m.id === model)?.efforts ?? known(provider, model)?.efforts ?? THINKS;

/** The model and effort to ask for. An effort the model does not have gives way to the recommended one. */
export function resolveChoice(provider: string, choice: AiChoice, models: readonly AiModel[]): AiUse {
  const model = choice.model ?? recommendedModel(provider);
  return { model, effort: choice.effort && effortsOf(provider, model, models).includes(choice.effort) ? choice.effort : recommendedEffort(provider, model) };
}

/** The model's name for the user; its id when nothing better is known. */
export const modelName = (provider: string, id: string, models: readonly AiModel[]): string =>
  models.find((m) => m.id === id)?.name ?? known(provider, id)?.name ?? id;

const settingKey = (provider: string) => `ai.choice.${provider}`;

export function parseChoice(value: string | null): AiChoice {
  try {
    const v: unknown = JSON.parse(value ?? "null");
    const [model, effort] = [at(v, "model"), at(v, "effort")];
    return {
      model: typeof model === "string" && ID.test(model) ? model : null,
      effort: EFFORTS.find((e) => e === effort) ?? null,
    };
  } catch {
    return NO_CHOICE;
  }
}

export const loadChoice = async (db: Db, provider: string) => parseChoice(await getSetting(db, settingKey(provider)));
export const saveChoice = (db: Db, provider: string, choice: AiChoice) => setSetting(db, settingKey(provider), JSON.stringify(choice));

/** What to ask for now: the shared choice with what this device knows about the models. */
export const currentUse = async (db: Db, provider: string) => resolveChoice(provider, await loadChoice(db, provider), knownModels(provider));

// ---------- the price of a receipt ----------

/**
 * Tokens of one receipt, an estimate: a photo of 1536 × 2048 with 150 categories, 300 payees and
 * about 20 items. The same text makes more tokens at Anthropic.
 */
const TOKENS: Record<string, { input: number; answer: number }> = {
  openai: { input: 9_200, answer: 700 },
  anthropic: { input: 11_100, answer: 900 },
};
const THINKING: Record<AiEffort, number> = { none: 0, low: 500, medium: 1_500, high: 4_000 };

/** About how much a receipt costs, in USD; null for a model whose price this version does not know. */
export function receiptCost(provider: string, use: AiUse): number | null {
  const price = known(provider, use.model)?.price;
  const tokens = TOKENS[provider];
  if (!price || !tokens) return null;
  return (tokens.input * price[0] + (tokens.answer + THINKING[use.effort]) * price[1]) / 1e6;
}

// ---------- the list as last read ----------

const CACHE_KEY = "money.aiModels";
const DAY_MS = 24 * 3600 * 1000;

type Cache = Record<string, { at: number; models: AiModel[] }>;

function loadCache(): Cache {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(CACHE_KEY) ?? "{}");
    return isObject(v) ? (v as Cache) : {};
  } catch {
    return {};
  }
}

/** The usable models this device last read from the provider, else those this version knows. */
export function knownModels(provider: string): AiModel[] {
  const models = loadCache()[provider]?.models;
  return Array.isArray(models) && models.length ? models : builtInModels(provider);
}

/** When the provider's list was last read here, or null. */
export const modelsReadAt = (provider: string): number | null => loadCache()[provider]?.at ?? null;
export function modelsAreOld(provider: string): boolean {
  const read = modelsReadAt(provider);
  return read === null || Math.abs(Date.now() - read) > DAY_MS;
}

/** Keeps the provider's list. An empty one is not kept: then its form changed, not the models. */
export function rememberModels(provider: string, models: AiModel[]): void {
  if (!models.length) return;
  localStorage.setItem(CACHE_KEY, JSON.stringify({ ...loadCache(), [provider]: { at: Date.now(), models } }));
}
