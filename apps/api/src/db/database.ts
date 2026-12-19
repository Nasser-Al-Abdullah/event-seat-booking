import { Kysely, PostgresDialect } from 'kysely';
import { Pool } from 'pg';
import type { Database } from './schema';

export function createDb(databaseUrl = requireEnv('DATABASE_URL'), maxConnections = 10): Kysely<Database> {
  const pool = new Pool({ connectionString: databaseUrl, max: maxConnections });
  // An idle connection can drop (e.g. Postgres restarts). The pool replaces it; without this
  // listener Node would treat the event as a crash and stop the process.
  pool.on('error', (err) => console.error(`[db] idle connection lost: ${err.message}`));
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing environment variable ${name}`);
  return value;
}
