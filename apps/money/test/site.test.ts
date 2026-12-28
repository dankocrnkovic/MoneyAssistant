import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script without types
import { COPIES, sitePage } from "../../../scripts/site-pages.mjs";

const ROOT = join(import.meta.dirname, "../../..");
const DOCS = join(ROOT, "docs");
const read = (path: string) => readFileSync(join(ROOT, path), "utf8").replaceAll("\r\n", "\n");

describe("website in docs/", () => {
  it("has the current privacy policy and terms (otherwise run: pnpm site)", () => {
    for (const { from, to } of COPIES as { from: string; to: string }[]) expect(read(to), to).toBe(sitePage(from));
  });

  it("has no links to pages it does not serve", () => {
    const excluded = /^exclude: \[(.*)\]$/m.exec(read("docs/_config.yml"))![1].split(", ");
    const pages = readdirSync(DOCS).filter((f) => /\.(md|html)$/.test(f) && !excluded.includes(f));
    expect(pages).not.toContain("development.md");
    const broken: string[] = [];
    for (const page of pages) {
      const text = read(`docs/${page}`);
      const links = [...text.matchAll(/\]\(([^)\s]+)\)|(?:href|src)="([^"{]+)"/g)].map((m) => m[1] ?? m[2]);
      for (const link of links) {
        const path = link.split("#")[0];
        if (!path || path === "./" || /^(https?|mailto):/.test(link)) continue;
        const file = path.startsWith("../") || excluded.includes(path.replace(/\.html$/, ".md")) ? null : path.replace(/\.html$/, ".md");
        if (!file || !existsSync(join(DOCS, file))) broken.push(`${page}: ${link}`);
      }
    }
    expect(broken).toEqual([]);
  });
});
