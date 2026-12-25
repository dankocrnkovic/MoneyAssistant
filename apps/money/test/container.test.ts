import { describe, expect, it } from "vitest";
import { inThisContainer } from "../src/container.ts";

const OLD = "/var/mobile/Containers/Data/Application/11111111-2222-3333-4444-555555555555";
const NOW = "/var/mobile/Containers/Data/Application/AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE";
const DIR = "/Library/Application Support/hr.money.assistant";

describe("inThisContainer", () => {
  it("moves the open database to the app's folder of today", () => {
    expect(inThisContainer(`${OLD}${DIR}/money.db`, NOW + DIR)).toBe(`${NOW}${DIR}/money.db`);
  });
  it("moves every path in a settings object, and nothing else", () => {
    const sync = JSON.stringify({ [`${OLD}${DIR}/money.db`]: { dir: "onedrive:" }, [`${OLD}${DIR}/b/b.db`]: { dir: "gdrive:" } });
    expect(JSON.parse(inThisContainer(sync, NOW + DIR))).toEqual({
      [`${NOW}${DIR}/money.db`]: { dir: "onedrive:" }, [`${NOW}${DIR}/b/b.db`]: { dir: "gdrive:" },
    });
  });
  it("leaves paths alone outside iOS", () => {
    expect(inThisContainer("C:\\Users\\a\\money.db", "C:\\Users\\a\\AppData")).toBe("C:\\Users\\a\\money.db");
    expect(inThisContainer(`${OLD}${DIR}/money.db`, "/data/user/0/hr.money.app")).toBe(`${OLD}${DIR}/money.db`);
  });
});
