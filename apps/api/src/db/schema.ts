import type { ColumnType, Generated } from 'kysely';

/**
 * TypeScript description of the tables, so Kysely can type-check every query.
 * Must match the migrations. (Kysely never changes tables from this file.)
 *
 * ColumnType<Select, Insert, Update> describes how a column is read and written;
 * Generated<T> means "the database fills this in".
 */

type Timestamp = ColumnType<Date, Date | string | undefined, Date | string>;

export type HoldStatus = 'active' | 'confirmed' | 'expired' | 'cancelled';
export type WaitlistStatus = 'waiting' | 'offered' | 'cancelled';
export type CancelReason = 'user' | 'sold_out';

export interface EventsTable {
  id: Generated<string>;
  name: string;
  starts_at: Timestamp;
  timezone: string;
  created_at: Generated<Date>;
}

export interface HoldsTable {
  id: Generated<string>;
  event_id: string;
  user_id: string;
  seat_ids: string[];
  status: Generated<HoldStatus>;
  from_waitlist: Generated<boolean>;
  created_at: Generated<Date>;
  expires_at: Generated<Date>;
  ended_at: Timestamp | null;
}

export interface BookingsTable {
  id: Generated<string>;
  event_id: string;
  user_id: string;
  hold_id: string;
  seat_ids: string[];
  created_at: Generated<Date>;
}

export interface SeatsTable {
  event_id: string;
  seat_id: string;
  section: string;
  row_no: number;
  seat_no: number;
  hold_id: string | null;
  booking_id: string | null;
}

export interface WaitlistEntriesTable {
  id: Generated<string>;
  joined_seq: Generated<string>; // bigint arrives as a string from node-postgres
  event_id: string;
  user_id: string;
  section: string;
  seat_count: number;
  status: Generated<WaitlistStatus>;
  cancel_reason: CancelReason | null;
  offer_hold_id: string | null;
  created_at: Generated<Date>;
  ended_at: Timestamp | null;
}

export interface IdempotencyKeysTable {
  user_id: string;
  key: string;
  request_hash: string;
  // Both empty until the first request's answer is saved (same transaction).
  status_code: ColumnType<number | null, number | null | undefined, number | null>;
  response_body: ColumnType<unknown, string | null | undefined, string | null>; // json text in, parsed value out
  created_at: Generated<Date>;
}

export interface Database {
  events: EventsTable;
  holds: HoldsTable;
  bookings: BookingsTable;
  seats: SeatsTable;
  waitlist_entries: WaitlistEntriesTable;
  idempotency_keys: IdempotencyKeysTable;
}
