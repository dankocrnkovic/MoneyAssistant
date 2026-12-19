import { DatabaseSync } from "node:sqlite";
import type { Db, SqlValue, Statement } from "./driver.ts";

/** node:sqlite implementation of Db, for tools and tests. */
export class NodeDb implements Db {
  readonly raw: DatabaseSync;

  constructor(path: string, options: { readOnly?: boolean } = {}) {
    this.raw = new DatabaseSync(path, { readOnly: options.readOnly ?? false });
    if (!options.readOnly) this.raw.exec("PRAGMA foreign_keys = ON");
  }

  async select<T>(sql: string, params: readonly SqlValue[] = []): Promise<T[]> {
    return this.raw.prepare(sql).all(...params) as T[];
  }

  async execute(sql: string, params: readonly SqlValue[] = []): Promise<void> {
    this.raw.prepare(sql).run(...params);
  }

  async batch(statements: readonly Statement[]): Promise<void> {
    this.raw.exec("BEGIN");
    try {
      for (const s of statements) this.raw.prepare(s.sql).run(...(s.params ?? []));
      this.raw.exec("COMMIT");
    } catch (e) {
      this.raw.exec("ROLLBACK");
      throw e;
    }
  }

  close(): void {
    this.raw.close();
  }
}
