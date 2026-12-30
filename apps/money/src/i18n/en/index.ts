/**
 * English dictionary: Croatian source text → English. Split by area; each file exports a
 * plain object. Keys with {placeholders} also work as patterns for tx()/tError().
 */
import { common } from "./common.ts";
import { shell } from "./shell.ts";
import { portfolio } from "./portfolio.ts";
import { overview } from "./overview.ts";
import { entry } from "./entry.ts";
import { lists } from "./lists.ts";
import { db } from "./db.ts";
import { bills } from "./bills.ts";
import { sync } from "./sync.ts";
import { ai } from "./ai.ts";
import { protection } from "./protection.ts";
import { statement } from "./statement.ts";

export const EN: Record<string, string> = {
  ...common,
  ...db,
  ...lists,
  ...entry,
  ...overview,
  ...portfolio,
  ...shell,
  ...bills,
  ...sync,
  ...ai,
  ...protection,
  ...statement,
};
