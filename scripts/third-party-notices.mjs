// Writes THIRD_PARTY_NOTICES.md: every third-party component that ships in the Windows app,
// with its license and the license texts found in its package.
//
//   node scripts/third-party-notices.mjs        (also run by scripts/build-installer.ps1)
//
// Sources:
//   - npm packages bundled into the web view: `pnpm licenses list --prod` for apps/money
//     (minus @types/* and @napi-rs/*, which are not part of the web build);
//   - Rust crates linked into the executable: `cargo metadata` for Windows x64, normal
//     dependencies reachable from the app (build scripts and proc-macros run only at build time);
//   - the .mny importer: Jackcess, Jackcess Encrypt, Bouncy Castle and the Java runtime,
//     with license texts in tools/mny-export/licenses.
import { execSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const tauriDir = join(root, "apps", "money", "src-tauri");
const javaLicenses = join(root, "tools", "mny-export", "licenses");
const LICENSE_FILE = /^(licen[cs]e|copying|notice|copyright|unlicense)([-._].*)?$/i;

/** Runs a fixed command line (no user input) and returns stdout. */
function run(command, cwd) {
  return execSync(command, { cwd, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });
}

const clean = (text) => text.replace(/\r\n?/g, "\n").replace(/[ \t]+$/gm, "").trim();

/** License texts in a package folder: { file, text }[]. */
function licenseTexts(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((f) => LICENSE_FILE.test(f) && statSync(join(dir, f)).isFile())
    .sort()
    .map((f) => ({ file: f, text: clean(readFileSync(join(dir, f), "utf8")) }))
    .filter((t) => t.text.length > 0);
}

/** @type {{ name: string, version: string, license: string, url: string, kind: string, texts: {file: string, text: string}[] }[]} */
const components = [];

// ---------- npm ----------
const npm = JSON.parse(run("pnpm --filter money licenses list --prod --json", root));
for (const [license, pkgs] of Object.entries(npm)) {
  for (const p of pkgs) {
    if (/^@(types|napi-rs)\//.test(p.name)) continue;
    components.push({
      name: p.name,
      version: [p.versions].flat().join(", "),
      license,
      url: p.homepage || `https://www.npmjs.com/package/${p.name}`,
      kind: "npm",
      texts: licenseTexts(p.paths?.[0] ?? ""),
    });
  }
}

// ---------- Rust ----------
const meta = JSON.parse(run("cargo metadata --format-version 1 --filter-platform x86_64-pc-windows-msvc", tauriDir));
const packages = new Map(meta.packages.map((p) => [p.id, p]));
const nodes = new Map(meta.resolve.nodes.map((n) => [n.id, n]));
const reachable = new Set();
const stack = [meta.resolve.root];
while (stack.length) {
  for (const dep of nodes.get(stack.pop()).deps) {
    if (!dep.dep_kinds.some((k) => k.kind === null) || reachable.has(dep.pkg)) continue;
    reachable.add(dep.pkg);
    stack.push(dep.pkg);
  }
}
for (const id of reachable) {
  const p = packages.get(id);
  const vendored = /[\\/]vendor[\\/]/.test(p.manifest_path);
  if (!p.source && !vendored) continue; // our own crates
  if (p.targets.every((t) => t.kind.includes("proc-macro"))) continue;
  components.push({
    name: p.name,
    version: p.version,
    license: (p.license ?? "see package").replace(/\s*\/\s*/g, " OR "),
    url: p.repository || `https://crates.io/crates/${p.name}`,
    kind: "Rust",
    texts: licenseTexts(dirname(p.manifest_path)),
    authors: p.authors,
  });
}

// ---------- C libraries built into the program ----------
// The local copy of libsqlite3-sys (src-tauri/vendor) compiles them from the package sqlcipher-src.
const sqlcipher = meta.packages.find((p) => p.name === "sqlcipher-src");
const cText = (file) => [{ file, text: clean(readFileSync(join(dirname(sqlcipher.manifest_path), "sqlcipher", file), "utf8")) }];
components.push(
  { name: "SQLCipher", version: "4.20.0 (SQLite 3.54.1)", license: "BSD-3-Clause", url: "https://www.zetetic.net/sqlcipher/", kind: "Rust", texts: cText("LICENSE-sqlcipher") },
  { name: "LibTomCrypt", version: "1.18.2", license: "Public domain OR WTFPL", url: "https://www.libtom.net/LibTomCrypt/", kind: "Rust", texts: cText("LICENSE-libtomcrypt") },
);

// ---------- Java (.mny importer) ----------
const apache = { file: "Apache-2.0.txt", text: clean(readFileSync(join(javaLicenses, "Apache-2.0.txt"), "utf8")) };
components.push(
  { name: "Jackcess", version: "5.0.4", license: "Apache-2.0", url: "https://jackcess.sourceforge.io", kind: "Java", texts: [apache] },
  { name: "Jackcess Encrypt", version: "5.0.2", license: "Apache-2.0", url: "https://jackcessencrypt.sourceforge.io", kind: "Java", texts: [apache] },
  {
    name: "Bouncy Castle (bcprov-jdk18on)", version: "1.86", license: "MIT", url: "https://www.bouncycastle.org", kind: "Java",
    texts: [{ file: "LICENSE.md", text: clean(readFileSync(join(javaLicenses, "bouncycastle-LICENSE.md"), "utf8")) }],
  },
  {
    name: "Amazon Corretto (OpenJDK) runtime", version: "21", license: "GPL-2.0 WITH Classpath-exception-2.0",
    url: "https://aws.amazon.com/corretto/", kind: "Java",
    texts: [{
      file: "note",
      text: "A runtime image made with jlink is installed in the mny-export\\runtime folder. Its license (GPL-2.0 with the Classpath Exception) and the notices of the components it contains are in mny-export\\runtime\\legal. Source code: https://github.com/corretto/corretto-21",
    }],
  },
);

// Packages without a license file: the license text of another package with the same single
// license, marked as such, plus the authors from the package metadata.
const textBySpdx = new Map();
for (const c of components) {
  if (c.texts.length === 1 && /^[A-Za-z0-9.-]+$/.test(c.license) && !textBySpdx.has(c.license)) textBySpdx.set(c.license, c.texts[0]);
}
for (const c of components) {
  if (c.texts.length) continue;
  const id = c.license.split(/ OR /)[0].replace(/[()]/g, "").trim();
  const t = textBySpdx.get(id);
  const authors = c.authors?.length ? `Copyright: ${c.authors.join(", ")}\n\n` : "";
  c.texts = t
    ? [{ file: `${id} (standard text)`, text: `${authors}The package has no license file; it is licensed under ${c.license}. Standard license text, as included by another package:\n\n${t.text}` }]
    : [{ file: "note", text: `${authors}Licensed under ${c.license}. See ${c.url}.` }];
}

// The Apache License 2.0 appears once in full; packages that ship their own copy refer to it,
// and keep only what they add (a copyright line, a filled-in appendix).
const APACHE_START = /^[\s\S]*?Apache License\s+Version 2\.0, January 2004/;
const APACHE_END = /END OF TERMS AND CONDITIONS/;
const STANDARD_APPENDIX = /APPENDIX:\s+How\s+to\s+apply\s+the\s+Apache\s+License[\s\S]*?limitations\s+under\s+the\s+License\.?/i;
for (const c of components) {
  c.texts = c.texts.map((t) => {
    if (t === apache || !APACHE_START.test(t.text) || !APACHE_END.test(t.text)) return t;
    const before = t.text.slice(0, t.text.search(/Apache License\s+Version 2\.0/)).trim();
    let after = t.text.slice(t.text.search(APACHE_END) + "END OF TERMS AND CONDITIONS".length).trim();
    if (/\[yyyy\]|\{yyyy\}/.test(after)) after = after.replace(STANDARD_APPENDIX, "").trim();
    const extra = [before, after].filter(Boolean).join("\n\n");
    return extra ? [apache, { file: t.file, text: `Apache License 2.0 (Text 1). Additional notice in this package:\n\n${extra}` }] : apache;
  }).flat();
}

// ---------- write ----------
components.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
const texts = []; // unique texts, numbered; the same text with other line breaks counts once
const textIndex = new Map();
const keyOf = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
textIndex.set(keyOf(apache.text), 0); // Text 1: the Apache License 2.0
texts.push({ text: apache.text, file: apache.file, users: [] });
for (const c of components) {
  c.refs = c.texts.map((t) => {
    const key = keyOf(t.text);
    if (!textIndex.has(key)) {
      textIndex.set(key, texts.length);
      texts.push({ text: t.text, file: t.file, users: [] });
    }
    const i = textIndex.get(key);
    if (!texts[i].users.includes(`${c.name} ${c.version}`)) texts[i].users.push(`${c.name} ${c.version}`);
    return i + 1;
  });
}

const counts = { npm: 0, Rust: 0, Java: 0 };
for (const c of components) counts[c.kind]++;
const out = [];
out.push("# Third-party notices", "");
out.push("Money Assistant is licensed under the [MIT License](LICENSE). It includes the third-party components listed below, each under its own license.");
out.push("");
out.push(`This file is generated by \`scripts/third-party-notices.mjs\` from the components that ship in the Windows app: ${counts.npm} npm packages in the user interface, ${counts.Rust} Rust crates in the program and ${counts.Java} components of the Microsoft Money importer. Development tools are not listed.`);
out.push("");
out.push("Some crates are under the Mozilla Public License 2.0; they are used unmodified, and their source code is available from crates.io at the versions listed.");
out.push("");
for (const kind of ["npm", "Rust", "Java"]) {
  out.push(`## ${kind === "npm" ? "User interface (npm)" : kind === "Rust" ? "Program (Rust crates)" : "Microsoft Money importer (Java)"}`, "");
  out.push("| Component | Version | License | Text |", "|---|---|---|---|");
  for (const c of components.filter((x) => x.kind === kind)) {
    out.push(`| [${c.name}](${c.url}) | ${c.version} | ${c.license} | ${c.refs.map((r) => `[${r}](#text-${r})`).join(", ")} |`);
  }
  out.push("");
}
out.push("## License texts", "");
texts.forEach((t, i) => {
  out.push(`### Text ${i + 1}`, "", `<a id="text-${i + 1}"></a>Used by: ${t.users.join(", ")}`, "", "```text", t.text.replace(/```/g, "'''"), "```", "");
});
writeFileSync(join(root, "THIRD_PARTY_NOTICES.md"), out.join("\n"), "utf8");
console.log(`THIRD_PARTY_NOTICES.md: ${components.length} components (${counts.npm} npm, ${counts.Rust} Rust, ${counts.Java} Java), ${texts.length} license texts`);
