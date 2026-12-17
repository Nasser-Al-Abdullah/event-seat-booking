import { hostname } from 'node:os';

/** Which process answered. Sent as the X-Instance header so tests can see both API instances working. */
export const INSTANCE_ID = process.env.INSTANCE_ID ?? hostname();
