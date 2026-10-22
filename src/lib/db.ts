import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import {
  drizzle,
  type BetterSQLite3Database,
} from "drizzle-orm/better-sqlite3";
import { migrate } from "drizzle-orm/better-sqlite3/migrator";
import { runDataMigrations } from "@/lib/data-migrations";
import * as schema from "@/lib/db-schema";

let db: Database.Database | null = null;
let drizzleDb: DrizzleDatabase | null = null;

type DrizzleDatabase = BetterSQLite3Database<typeof schema> & {
  $client: Database.Database;
};

export function getDb() {
  initializeDb();

  return db!;
}

export function getDrizzleDb() {
  initializeDb();

  return drizzleDb!;
}

function initializeDb() {
  if (!db || !drizzleDb) {
    const dbPath = getDbPath();
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });

    const sqlite = db ?? new Database(dbPath);
    sqlite.pragma("journal_mode = WAL");
    sqlite.pragma("foreign_keys = ON");

    const nextDrizzleDb = drizzle(sqlite, { schema });
    migrate(nextDrizzleDb, { migrationsFolder: getMigrationsPath() });
    runDataMigrations(sqlite);

    db = sqlite;
    drizzleDb = nextDrizzleDb;
  }
}

function getDbPath() {
  return (
    process.env.JOB_SEARCH_DB_PATH ??
    path.join(process.cwd(), "data", "job-search.sqlite")
  );
}

function getMigrationsPath() {
  return path.join(process.cwd(), "drizzle");
}
