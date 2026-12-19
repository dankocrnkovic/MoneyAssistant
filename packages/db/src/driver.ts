/** Value that can be bound to a SQL parameter. */
export type SqlValue = string | number | null;

export interface Statement {
  sql: string;
  params?: readonly SqlValue[];
}

/**
 * Minimal async SQLite interface, implemented by the Tauri SQL plugin in the app and by
 * node:sqlite in tools and tests. SQL uses positional "?" placeholders.
 */
export interface Db {
  select<T>(sql: string, params?: readonly SqlValue[]): Promise<T[]>;
  execute(sql: string, params?: readonly SqlValue[]): Promise<void>;
  /** Runs all statements in one transaction: all succeed or none are applied. */
  batch(statements: readonly Statement[]): Promise<void>;
}
