import { expect, test } from "vitest";
// @ts-expect-error a plain script without types
import { releaseNotes } from "../../../scripts/release-notes.mjs";
import { newsIn } from "../src/components/ReleaseNotes.tsx";

test("the list has what users notice, and the app reads it back", () => {
  const notes = releaseNotes([
    "Version 0.8.0", "Bills from Gmail on phones; one project", "Website: own domain", "README for users",
    "Development guide: forks", "Sync: one bill from two devices", "Sync: one bill from two devices", "",
  ]);
  expect(notes).toBe("- Bills from Gmail on phones; one project\n- Sync: one bill from two devices");
  expect(newsIn(notes)).toEqual(["Bills from Gmail on phones; one project", "Sync: one bill from two devices"]);
});

test("a version without a list shows none", () => {
  expect(releaseNotes(["Version 0.8.0", "Website: own domain"])).toBe("");
  expect(newsIn("Money Assistant 0.7.5")).toEqual([]);
  expect(newsIn(null)).toEqual([]);
});
