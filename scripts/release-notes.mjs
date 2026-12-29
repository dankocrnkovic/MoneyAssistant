/**
 * What is new in a version, for the GitHub release and for the notice in the app: the titles of the
 * commits since the last published release, newest first. Leaves out version bumps, merges and
 * commits that do not change the app (website, guides, README, tests, workflows).
 *
 *   node scripts/release-notes.mjs v0.7.4            # since v0.7.4 up to HEAD
 *   node scripts/release-notes.mjs v0.7.4 v0.7.5
 *
 * Used by .github/workflows/release.yml.
 */
import { execFileSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

// What goes into the app, as git pathspecs. One with a star is a pattern for the whole path, not
// a folder: without the star at its end it matches no file, and commits in the shared packages
// were left out. (Line comments: the pattern itself would end a block comment.)
export const APP = ["apps/money/src", "apps/money/src-tauri", "apps/money/index.html", "packages/*/src/*", "tools/mny-export"];
const NOT_NEWS = /^(Version \d|Website\b|README\b|Docs?\b|Development guide\b|Tests?\b|CI\b)/i;

/** The list, one "- title" per line; empty when there is nothing to tell. */
export function releaseNotes(titles) {
  const news = titles.map((s) => s.trim()).filter((s) => s && !NOT_NEWS.test(s));
  return [...new Set(news)].map((s) => `- ${s}`).join("\n");
}

export function titlesSince(from, to = "HEAD") {
  const out = execFileSync("git", ["log", "--no-merges", "--format=%s", `${from}..${to}`, "--", ...APP],
    { encoding: "utf8", cwd: fileURLToPath(new URL("..", import.meta.url)) });
  return out.split(/\r?\n/);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [from, to] = process.argv.slice(2);
  if (!from) throw new Error("Usage: node scripts/release-notes.mjs <last released tag> [<tag>]");
  console.log(releaseNotes(titlesSince(from, to)));
}
