/**
 * Puts the results of a test run (.github/workflows/ios.yml) on the run's page as notes, which
 * can be read without signing in to GitHub:  node scripts/ci-notes.mjs <folder>
 * JSON and Markdown files whole; of a log the lines around the errors, or its end. GitHub shows ten
 * notes of a step, so the other files share one.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2] ?? "out";
const LIMIT = 30_000;
const escape = (s) => s.replaceAll("%", "%25").replaceAll("\r", "").replaceAll("\n", "%0A");
// eslint-disable-next-line no-control-regex
const plain = (s) => s.replace(/\u001b\[[0-9;]*m/g, "");

function ofLog(text) {
  const lines = plain(text).split("\n");
  const wanted = new Set();
  lines.forEach((l, i) => {
    if (!l.includes("ERROR CORE") && /\berror\b|panicked|FAILED|test result|fatal/i.test(l)) for (let k = i - 2; k <= i + 8; k++) wanted.add(k);
  });
  const picked = lines.filter((_, i) => wanted.has(i));
  return (picked.length ? picked.slice(0, 200) : lines.slice(-25)).join("\n");
}

const others = [];
for (const name of readdirSync(dir).sort()) {
  const file = join(dir, name);
  // The short logs of the simulator script: their ends.
  if (/^(run-|.*\.err\.log$)/.test(name)) {
    const end = plain(readFileSync(file, "utf8")).trim().split("\n").slice(-6).join("\n");
    if (end) others.push(`${name}:\n${end}`);
    continue;
  }
  if (!/\.(json|md|log)$/.test(name)) {
    others.push(name.endsWith(".txt") ? `${name}: ${readFileSync(file, "utf8").trim()}` : `${name}: ${statSync(file).size} bytes`);
    continue;
  }
  const text = readFileSync(file, "utf8");
  const shown = (name.endsWith(".log") ? ofLog(text) : text).slice(0, LIMIT);
  if (shown.trim()) console.log(`::notice title=${name}::${escape(shown)}`);
}
if (others.length) console.log(`::notice title=Files::${escape(others.join("\n"))}`);
