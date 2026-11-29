import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/**
 * Real in-memory SQLite implementation of Cloudflare's D1Database interface
 * backed by Node 22's built-in `node:sqlite`. Executes `migrations/0001_init.sql`
 * directly so all constraints, foreign keys, and SQL queries are tested for real.
 */
class SqliteD1PreparedStatement {
  private readonly db: DatabaseSync;
  private readonly sql: string;
  private readonly params: unknown[];

  constructor(db: DatabaseSync, sql: string, params: unknown[] = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }

  bind(...values: unknown[]): SqliteD1PreparedStatement {
    return new SqliteD1PreparedStatement(this.db, this.sql, values);
  }

  private normalizedParams(): Array<string | number | null | Uint8Array> {
    return this.params.map((p) => {
      if (p === undefined || p === null) return null;
      if (typeof p === 'boolean') return p ? 1 : 0;
      if (typeof p === 'number' || typeof p === 'string' || p instanceof Uint8Array) {
        return p;
      }
      return String(p);
    });
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const stmt = this.db.prepare(this.sql);
    const row = stmt.get(...this.normalizedParams()) as Record<string, unknown> | undefined;
    if (!row) return null;
    const plain = { ...row };
    if (colName) {
      return (plain[colName] as T) ?? null;
    }
    return plain as T;
  }

  async all<T = Record<string, unknown>>(): Promise<{
    results: T[];
    success: boolean;
    meta: { changes: number; duration: number };
  }> {
    const stmt = this.db.prepare(this.sql);
    const rows = stmt.all(...this.normalizedParams()) as Array<Record<string, unknown>>;
    return {
      results: rows.map((r) => ({ ...r })) as T[],
      success: true,
      meta: { changes: 0, duration: 0 },
    };
  }

  async run(): Promise<{
    success: boolean;
    meta: { changes: number; last_row_id: number; duration: number };
  }> {
    const stmt = this.db.prepare(this.sql);
    const res = stmt.run(...this.normalizedParams());
    return {
      success: true,
      meta: {
        changes: Number(res.changes ?? 0),
        last_row_id: Number(res.lastInsertRowid ?? 0),
        duration: 0,
      },
    };
  }

  async raw<T = unknown[]>(): Promise<T[]> {
    const all = await this.all<Record<string, unknown>>();
    return all.results.map((r) => Object.values(r)) as T[];
  }
}

export function createTestD1(): { db: D1Database; rawDb: DatabaseSync } {
  const rawDb = new DatabaseSync(':memory:');
  const migrationsDir = resolve(process.cwd(), 'migrations');
  const migrationFiles = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  for (const file of migrationFiles) {
    const migrationSql = readFileSync(resolve(migrationsDir, file), 'utf8');
    rawDb.exec(migrationSql);
  }

  const d1 = {
    prepare(sql: string) {
      return new SqliteD1PreparedStatement(rawDb, sql);
    },
    async batch(statements: SqliteD1PreparedStatement[]) {
      const results = [];
      for (const s of statements) {
        results.push(await s.run());
      }
      return results;
    },
    async exec(sql: string) {
      rawDb.exec(sql);
      return { count: 1, duration: 0 };
    },
  };

  return { db: d1 as unknown as D1Database, rawDb };
}
