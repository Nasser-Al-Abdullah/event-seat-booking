import { createHash } from 'node:crypto';
import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';
import { AppError } from './errors';
import { SECTIONS } from '../event';

/**
 * Header text arrives from Node as one character per byte. Names like "ناصر" are sent as UTF-8
 * bytes, so put them back together. Anything that is not valid UTF-8 is kept as it came.
 */
function decodeHeader(value: string): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(value, 'latin1'));
  } catch {
    return value;
  }
}

/** The caller's identity: the X-User-Id header (any non-empty string up to 50 characters). */
export const UserId = createParamDecorator((_: unknown, ctx: ExecutionContext): string => {
  const value = decodeHeader(ctx.switchToHttp().getRequest<Request>().header('x-user-id') ?? '');
  if (value.trim().length === 0 || value.length > 50) {
    throw new AppError(400, 'INVALID_REQUEST', 'X-User-Id header is required (1 to 50 characters)');
  }
  return value;
});

/** The optional Idempotency-Key header, or undefined when absent. */
export const IdempotencyKey = createParamDecorator((_: unknown, ctx: ExecutionContext): string | undefined => {
  const value = ctx.switchToHttp().getRequest<Request>().header('idempotency-key');
  if (value === undefined) return undefined;
  if (value.trim().length === 0 || value.length > 255) {
    throw new AppError(400, 'INVALID_REQUEST', 'Idempotency-Key must be 1 to 255 characters');
  }
  return value;
});

/**
 * Fingerprint of a request, so a reused Idempotency-Key with a different request is
 * detected (R9 -> 422). Method and path are included: the same key sent to a different
 * endpoint or for a different hold is a different request.
 */
export function requestFingerprint(req: Request): string {
  return createHash('sha256')
    .update(JSON.stringify([req.method, req.path, req.body ?? null]))
    .digest('hex');
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: string): boolean => UUID.test(v);

const SEAT_ID = /^([A-E])-([1-9]|10)-([1-9]|10)$/;

/** Body of POST /events/:id/holds: 1 to 6 distinct, existing seat ids. */
export function parseHoldBody(body: unknown): string[] {
  const seatIds = (body as { seatIds?: unknown })?.seatIds;
  if (!Array.isArray(seatIds) || !seatIds.every((s) => typeof s === 'string')) {
    throw new AppError(400, 'INVALID_REQUEST', 'seatIds must be an array of seat ids');
  }
  if (seatIds.length < 1 || seatIds.length > 6) {
    throw new AppError(400, 'INVALID_REQUEST', 'Hold between 1 and 6 seats');
  }
  const unknown = seatIds.filter((s) => !SEAT_ID.test(s));
  if (unknown.length) {
    throw new AppError(400, 'INVALID_REQUEST', `Unknown seat ids: ${unknown.join(', ')}`, { unknown });
  }
  if (new Set(seatIds).size !== seatIds.length) {
    throw new AppError(400, 'INVALID_REQUEST', 'seatIds contains duplicates');
  }
  return seatIds as string[];
}

/** Body of POST /events/:id/waitlist: a section and a count of 1 to 6. */
export function parseWaitlistBody(body: unknown): { section: string; count: number } {
  const { section, count } = (body ?? {}) as { section?: unknown; count?: unknown };
  if (typeof section !== 'string' || !(SECTIONS as readonly string[]).includes(section)) {
    throw new AppError(400, 'INVALID_REQUEST', `section must be one of ${SECTIONS.join(', ')}`);
  }
  if (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 6) {
    throw new AppError(400, 'INVALID_REQUEST', 'count must be a whole number from 1 to 6');
  }
  return { section, count };
}
