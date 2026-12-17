/**
 * Every error the API returns has this shape:
 *   { "error": { "code": "SEAT_UNAVAILABLE", "message": "...", ...extra } }
 *
 * Services throw AppError; ErrorFilter turns it into the HTTP response.
 */
export type ErrorCode =
  | 'INVALID_REQUEST'
  | 'EVENT_NOT_FOUND'
  | 'SEAT_UNAVAILABLE'
  | 'ACTIVE_HOLD_EXISTS'
  | 'IDEMPOTENCY_KEY_REUSED'
  | 'RATE_LIMITED'
  | 'HOLD_NOT_FOUND'
  | 'HOLD_EXPIRED'
  | 'HOLD_NOT_ACTIVE'
  | 'ALREADY_ON_WAITLIST'
  | 'WAITLIST_ENTRY_NOT_FOUND'
  | 'WAITLIST_ENTRY_NOT_WAITING'
  | 'NOT_FOUND'
  | 'INTERNAL_ERROR';

export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
    readonly extra: Record<string, unknown> = {},
    readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }

  toBody() {
    return { error: { code: this.code, message: this.message, ...this.extra } };
  }
}

/** Postgres error code 23505 = unique violation. `constraint` names which rule fired. */
export function isUniqueViolation(err: unknown, constraint: string): boolean {
  const e = err as { code?: string; constraint?: string };
  return e?.code === '23505' && e?.constraint === constraint;
}

/** "B-4-7 and B-4-8", "A-1-1, A-1-2 and A-1-3" */
export function listSeats(ids: string[]): string {
  if (ids.length <= 1) return ids.join('');
  return `${ids.slice(0, -1).join(', ')} and ${ids[ids.length - 1]}`;
}
