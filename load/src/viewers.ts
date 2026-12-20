/**
 * 1,000 open pages: each asks for the seat map and /me every 1.5 seconds, like the web page.
 * Answers the question "can everyone just watch at the same time?". Changes no data.
 *
 *   npm run load:viewers            VIEWERS=2000 SECONDS=20 npm run load:viewers
 */
import { randomUUID } from 'node:crypto';

const API_URL = process.env.API_URL ?? 'http://localhost:8080';
const EVENT = '/events/00000000-0000-4000-8000-000000000001';
const VIEWERS = Number(process.env.VIEWERS ?? 1000);
const SECONDS = Number(process.env.SECONDS ?? 20);
const POLL_MS = 1500;

const latencies: number[] = []; // one page refresh = both requests
let failed = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = Date.now() + SECONDS * 1000;

async function get(user: string, path: string): Promise<void> {
  const res = await fetch(API_URL + path, { headers: { 'X-User-Id': user } });
  await res.arrayBuffer();
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

async function viewer(): Promise<void> {
  const user = `viewer-${randomUUID().slice(0, 8)}`;
  await sleep(Math.random() * POLL_MS); // pages are not opened in step
  while (Date.now() < until) {
    const started = performance.now();
    try {
      await Promise.all([get(user, `${EVENT}/seats`), get(user, '/me')]);
      latencies.push(performance.now() - started);
    } catch {
      failed++;
    }
    await sleep(POLL_MS);
  }
}

console.log(`${VIEWERS} open pages for ${SECONDS} s ...`);
await Promise.all(Array.from({ length: VIEWERS }, viewer));
latencies.sort((a, b) => a - b);
const at = (p: number) => `${(latencies[Math.ceil(latencies.length * p) - 1] ?? NaN).toFixed(0)} ms`;
console.log(`
Requests per second   ${Math.round((latencies.length * 2) / SECONDS)}
Failed refreshes      ${failed}
Page refresh          median ${at(0.5)}, p95 ${at(0.95)}, slowest ${at(1)}
A change is visible after at most about ${((POLL_MS + (latencies[Math.ceil(latencies.length * 0.95) - 1] ?? NaN)) / 1000).toFixed(1)} s (p95)`);
