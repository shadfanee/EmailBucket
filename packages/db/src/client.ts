import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate as pgMigrate } from 'drizzle-orm/node-postgres/migrator';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync } from 'node:fs';
import * as schema from './schema.js';

export type Schema = typeof schema;
/** Driver-agnostic database type (node-postgres in production, PGlite in tests). */
export type Database = PgDatabase<PgQueryResultHKT, Schema>;

export interface DbHandle {
  db: Database;
  close(): Promise<void>;
}

export function createDb(databaseUrl: string): DbHandle {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 10 });
  const db = drizzle(pool, { schema }) as unknown as Database;
  return { db, close: () => pool.end() };
}

/**
 * Locates the migrations folder. In the bundled Docker build it sits next to
 * the bundle (MIGRATIONS_DIR); in development it is packages/db/migrations.
 */
export function migrationsFolder(): string {
  if (process.env.MIGRATIONS_DIR) return process.env.MIGRATIONS_DIR;
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, '../migrations'),
    join(here, 'migrations'),
    join(here, '../../../packages/db/migrations'),
  ];
  const found = candidates.find((c) => existsSync(join(c, 'meta', '_journal.json')));
  if (!found) throw new Error('Could not find database migrations folder; set MIGRATIONS_DIR');
  return found;
}

const MIGRATION_LOCK_ID = 727_001;

/** Runs pending migrations under an advisory lock so the server and MCP can both start safely. */
export async function runMigrations(databaseUrl: string): Promise<void> {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [MIGRATION_LOCK_ID]);
    const db = drizzle(client, { schema });
    await pgMigrate(db, { migrationsFolder: migrationsFolder() });
    await client.query('SELECT pg_advisory_unlock($1)', [MIGRATION_LOCK_ID]);
  } finally {
    client.release();
    await pool.end();
  }
}

/** Waits until Postgres accepts connections (useful in docker compose). */
export async function waitForDatabase(databaseUrl: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    const pool = new pg.Pool({ connectionString: databaseUrl, max: 1 });
    try {
      await drizzle(pool).execute(sql`select 1`);
      await pool.end();
      return;
    } catch (err) {
      lastError = err;
      await pool.end().catch(() => undefined);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  throw new Error(
    `Database not reachable: ${lastError instanceof Error ? lastError.message : String(lastError)}`,
  );
}
