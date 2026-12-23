import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { EN } from "../src/i18n/en/index.ts";
import { hrPlural, setLang, tError, tn, tx } from "../src/i18n/index.ts";

const root = resolve(import.meta.dirname, "../../..");
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(f) ? [p] : [];
  });
const STR = String.raw`"((?:[^"\\]|\\.)*)"`;
const unescape = (s: string) => JSON.parse(`"${s}"`) as string;

describe("English translations", () => {
  setLang("en");

  it("cover every t() and tn() text in the app", () => {
    const missing: string[] = [];
    for (const f of files(resolve(root, "apps/money/src")).filter((f) => !f.includes(`${"i18n"}`))) {
      const src = readFileSync(f, "utf-8");
      for (const m of src.matchAll(new RegExp(String.raw`\bt\(\s*${STR}`, "g"))) {
        const key = unescape(m[1]);
        if (!(key in EN)) missing.push(`${relative(root, f)}: ${key}`);
      }
      for (const m of src.matchAll(new RegExp(String.raw`\btc\(\s*${STR},\s*${STR}`, "g"))) {
        const key = `${unescape(m[1])}::${unescape(m[2])}`;
        if (!(key in EN) && !(unescape(m[2]) in EN)) missing.push(`${relative(root, f)}: ${key}`);
      }
      for (const m of src.matchAll(new RegExp(String.raw`\btn\([^,]+,\s*${STR},\s*${STR},\s*${STR}`, "g"))) {
        const [one, many] = [m[1], m[3]].map(unescape);
        if (!(one in EN)) missing.push(`${relative(root, f)}: ${one}`);
        if (!(many in EN) && !(`${many}#pl` in EN)) missing.push(`${relative(root, f)}: ${many}#pl`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("cover the messages and labels of the database layer", () => {
    const missing: string[] = [];
    for (const f of files(resolve(root, "packages/db/src"))) {
      const src = readFileSync(f, "utf-8");
      const texts = [
        ...[...src.matchAll(new RegExp(String.raw`(?:new Error|errors\.push)\(\s*${STR}`, "g"))].map((m) => unescape(m[1])),
        ...[...src.matchAll(/(?:new Error|errors\.push)\(\s*`([^`]*)`/g)].map((m) => m[1].replace(/\$\{[^}]+\}/g, "X")),
      ];
      for (const text of texts) {
        // A message may hold several sentences (errors are joined with a space).
        if (tError(new Error(text)) === text) missing.push(`${relative(root, f)}: ${text}`);
      }
    }
    expect(missing).toEqual([]);
  });

  it("translate database labels with patterns", () => {
    expect(tx("Portfelj: Kupnja · Nvidia")).toBe("Portfolio: Buy · Nvidia");
    expect(tx("Bills (izravno)")).toBe("Bills (direct)");
    expect(tx("prosjek 6 mj.")).toBe("6-month average");
    expect(tx("Bills : Electricity")).toBe("Bills : Electricity");
    expect(tError("OneDrive nije dostupan: timeout")).toBe("OneDrive is not reachable: timeout");
    expect(tError("Prijava u Google nije uspjela: 10: ")).toBe("Google sign-in failed: 10: ");
  });

  it("keep placeholders", () => {
    const bad = Object.entries(EN).filter(([hr, en]) => {
      const names = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
      return names(hr) !== names(en);
    });
    expect(bad).toEqual([]);
  });

  it("uses Croatian plural forms", () => {
    expect([1, 2, 5, 11, 21, 22, 25].map(hrPlural)).toEqual(["one", "few", "many", "many", "one", "few", "many"]);
    setLang("hr");
    expect(tn(3, "stavka", "stavke", "stavki")).toBe("3 stavke");
    setLang("en");
  });
});
