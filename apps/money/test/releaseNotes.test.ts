import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test } from "vitest";
// @ts-expect-error a plain script without types
import { APP, releaseNotes } from "../../../scripts/release-notes.mjs";
import { newsIn } from "../src/components/ReleaseNotes.tsx";

test("the list has what users notice, and the app reads it back", () => {
  const notes = releaseNotes([
    "Version 0.8.0", "Bills from Gmail on phones; one project", "Website: own domain", "README for users",
    "Development guide: forks", "Sync: one bill from two devices", "Sync: one bill from two devices", "",
  ]);
  expect(notes).toBe("- Bills from Gmail on phones; one project\n- Sync: one bill from two devices");
  expect(newsIn(notes)).toEqual(["Bills from Gmail on phones; one project", "Sync: one bill from two devices"]);
});

test("every place the list looks at for commits has files in it, the shared packages too", () => {
  const root = join(import.meta.dirname, "../../..");
  const files = (spec: string) => execFileSync("git", ["ls-files", "--", spec], { encoding: "utf8", cwd: root }).split(/\r?\n/).filter(Boolean);
  for (const spec of APP as string[]) expect(files(spec).length, spec).toBeGreaterThan(0);
  const all = (APP as string[]).flatMap(files);
  for (const file of ["packages/db/src/sync.ts", "packages/core/src/bills.ts", "apps/money/src/App.tsx", "apps/money/src-tauri/src/lib.rs"]) {
    expect(all, file).toContain(file);
  }
});

test("a version without a list shows none", () => {
  expect(releaseNotes(["Version 0.8.0", "Website: own domain"])).toBe("");
  expect(newsIn("Money Assistant 0.7.5")).toEqual([]);
  expect(newsIn(null)).toEqual([]);
});
