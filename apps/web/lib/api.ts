/** The only file that talks to the API. */

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:8080';
const EVENT_PATH = '/events/00000000-0000-4000-8000-000000000001';

export interface EventInfo {
  id: string;
  name: string;
  startsAt: string;
  timezone: string;
  sections: string[];
}
export interface Seat {
  seatId: string;
  section: string;
  row: number;
  number: number;
  status: 'free' | 'held' | 'booked' | 'mine';
}
export interface ActiveHold {
  holdId: string;
  seatIds: string[];
  expiresAt: string;
  fromWaitlist: boolean;
}
export interface Booking {
  bookingId: string;
  seatIds: string[];
}
export interface WaitlistEntry {
  entryId: string;
  section: string;
  count: number;
  status: 'waiting' | 'offered' | 'cancelled';
  position: number | null;
  cancelReason: 'user' | 'sold_out' | null;
}
export interface Me {
  serverTime: string;
  activeHold: ActiveHold | null;
  bookings: Booking[];
  waitlist: WaitlistEntry[];
}

/** An error answer from the API, or code NETWORK when no answer arrived at all. */
export class ApiFailure extends Error {
  constructor(
    readonly code: string,
    readonly unavailable: string[] = [],
    readonly retryAfterSeconds = 0,
  ) {
    super(code);
  }
}

/** Headers carry bytes, not text. Sending the UTF-8 bytes lets names like "ناصر" through. */
const headerText = (text: string) => String.fromCharCode(...new TextEncoder().encode(text));

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function send<T>(user: string, method: string, path: string, body?: unknown, key?: string): Promise<T> {
  const headers: Record<string, string> = { 'X-User-Id': headerText(user) };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (key) headers['Idempotency-Key'] = key;

  let res: Response;
  let json;
  try {
    res = await fetch(API_URL + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const text = await res.text();
    json = text ? JSON.parse(text) : undefined;
  } catch {
    throw new ApiFailure('NETWORK');
  }
  if (!res.ok) {
    throw new ApiFailure(json?.error?.code ?? 'INTERNAL_ERROR', json?.error?.unavailable, Number(res.headers.get('Retry-After') ?? 0));
  }
  return json as T;
}

/**
 * Hold and confirm: one Idempotency-Key per click. If no answer arrives we cannot know whether
 * the request was processed, so we send it again with the SAME key. The API then repeats its
 * first answer instead of doing the work twice.
 */
async function sendOnce<T>(user: string, path: string, body?: unknown): Promise<T> {
  const key = crypto.randomUUID();
  for (let attempt = 1; ; attempt++) {
    try {
      return await send<T>(user, 'POST', path, body, key);
    } catch (err) {
      const noAnswer = err instanceof ApiFailure && (err.code === 'NETWORK' || err.code === 'INTERNAL_ERROR');
      if (!noAnswer || attempt === 3) throw err;
      await sleep(400 * attempt);
    }
  }
}

export const api = {
  event: (user: string) => send<EventInfo>(user, 'GET', EVENT_PATH),
  seats: (user: string) => send<Seat[]>(user, 'GET', `${EVENT_PATH}/seats`),
  me: (user: string) => send<Me>(user, 'GET', '/me'),
  hold: (user: string, seatIds: string[]) =>
    sendOnce<{ holdId: string; seatIds: string[]; expiresAt: string }>(user, `${EVENT_PATH}/holds`, { seatIds }),
  confirm: (user: string, holdId: string) => sendOnce<Booking>(user, `/holds/${holdId}/confirm`),
  cancel: (user: string, holdId: string) => send<void>(user, 'DELETE', `/holds/${holdId}`),
  joinWaitlist: (user: string, section: string, count: number) =>
    send<WaitlistEntry>(user, 'POST', `${EVENT_PATH}/waitlist`, { section, count }),
  leaveWaitlist: (user: string, entryId: string) => send<void>(user, 'DELETE', `/waitlist/${entryId}`),
};
