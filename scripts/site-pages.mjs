/**
 * The website (docs/, GitHub Pages) cannot reach files outside docs/. This copies the privacy policy
 * and the terms there:  pnpm site   (apps/money/test/site.test.ts fails when a copy is out of date)
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));

export const COPIES = [
  { from: "PRIVACY.md", to: "docs/privacy.md" },
  { from: "TERMS.md", to: "docs/terms.md" },
];

/** What the copy of a page should hold. */
export function sitePage(from) {
  const text = readFileSync(root(from), "utf8").replaceAll("\r\n", "\n");
  const title = /^# (.+)$/m.exec(text)[1];
  const body = text
    .replaceAll("](README.md)", "](./)")
    .replace(/\]\((PRIVACY|TERMS)\.md/g, (_, name) => `](${name.toLowerCase()}.md`)
    .replace(/\]\((?!https?:|mailto:|#|\.\/|privacy\.md|terms\.md)([^)]+)\)/g, "](https://github.com/dankocrnkovic/MoneyAssistant/blob/main/$1)");
  return `---\ntitle: ${title}\n---\n<!-- Made from ${from} by "pnpm site". Change that file, not this one. -->\n\n${body}`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const { from, to } of COPIES) writeFileSync(root(to), sitePage(from));
}
