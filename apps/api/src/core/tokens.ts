/** Injection tokens: `@Inject(DB) db: Kysely<Database>`, `@Inject(REDIS) redis: Redis`. */
export const DB = Symbol('DB');
export const REDIS = Symbol('REDIS');
