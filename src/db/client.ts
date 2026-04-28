import { Database } from "bun:sqlite";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const MIGRATION_FILES = ["0001_init.sql"] as const;

let cached: Database | null = null;

export function openDb(path: string): Database {
  if (cached) return cached;
  if (path !== ":memory:") {
    mkdirSync(dirname(path), { recursive: true });
  }
  const db = new Database(path);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA synchronous = NORMAL");
  runMigrations(db);
  cached = db;
  return db;
}

export function getDb(): Database {
  if (!cached) throw new Error("DB not initialized; call openDb() first");
  return cached;
}

/** Reset the cached singleton (test-only). */
export function resetDbForTest(): void {
  if (cached) {
    cached.close();
    cached = null;
  }
}

function runMigrations(db: Database): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name       TEXT PRIMARY KEY,
    applied_at INTEGER NOT NULL
  )`);

  const has = db.query<{ name: string }, [string]>(
    "SELECT name FROM schema_migrations WHERE name = ?",
  );
  const insert = db.prepare(
    "INSERT INTO schema_migrations(name, applied_at) VALUES (?, ?)",
  );

  for (const name of MIGRATION_FILES) {
    if (has.get(name)) continue;
    const sql = readMigration(name);
    db.transaction(() => {
      db.exec(sql);
      insert.run(name, Date.now());
    })();
  }
}

function readMigration(name: string): string {
  const url = new URL(`./migrations/${name}`, import.meta.url);
  return readFileSync(fileURLToPath(url), "utf8");
}
