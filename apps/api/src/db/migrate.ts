import { Migrator, type Migration, type MigrationProvider } from 'kysely';
import { createDb } from './database';
import * as m0001 from './migrations/0001_initial_schema';
import * as m0002 from './migrations/0002_idempotency_response_as_json';

/**
 * Migrations are listed here explicitly instead of read from a folder at runtime.
 * Same result, but nothing depends on file paths inside the Docker image, and a
 * missing import is a compile error instead of a silently skipped migration.
 *
 * Kysely records applied migrations in the kysely_migration table and takes a
 * lock while migrating, so running this twice (or twice at once) is safe.
 */
const migrations: Record<string, Migration> = {
  '0001_initial_schema': m0001,
  '0002_idempotency_response_as_json': m0002,
};

const provider: MigrationProvider = { getMigrations: async () => migrations };

async function main(): Promise<void> {
  const db = createDb();
  const migrator = new Migrator({ db, provider });
  const { error, results } = await migrator.migrateToLatest();

  for (const r of results ?? []) {
    console.log(`[migrate] ${r.migrationName}: ${r.status}`);
  }
  if (!results?.length && !error) console.log('[migrate] already up to date');

  await db.destroy();
  if (error) {
    console.error('[migrate] failed', error);
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[migrate] failed', err);
  process.exit(1);
});
