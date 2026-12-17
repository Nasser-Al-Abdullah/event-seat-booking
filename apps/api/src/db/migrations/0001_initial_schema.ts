import { Kysely, sql } from 'kysely';

/**
 * The whole data model in one migration.
 *
 * Written as plain SQL on purpose: the rules that keep bookings correct live in
 * these constraints, so they should be readable exactly as Postgres sees them.
 *
 * Where each rule from the task is enforced:
 *   R1  one owner per seat          seats.hold_id / seats.booking_id (one column = one value)
 *                                   + seats_one_owner check
 *   R2  one active hold per user    holds_one_active_per_user (partial unique index)
 *   R4  expiry from the DB clock    holds.expires_at default now() + 10 minutes
 *   R5  confirm XOR expire          guarded UPDATEs on holds.status (in code), and
 *                                   bookings.hold_id unique as the safety net
 *   R7  one offer per entry         waitlist_entries.offer_hold_id unique
 *                                   + waitlist_offered_has_hold check
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`
    CREATE TABLE events (
      id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      name        text        NOT NULL,
      starts_at   timestamptz NOT NULL,                 -- stored in UTC
      timezone    text        NOT NULL,                 -- IANA name, e.g. Asia/Amman
      created_at  timestamptz NOT NULL DEFAULT now()
    )
  `.execute(db);

  // A hold is the "ticket": who, which seats, until when, and what happened to it.
  // seat_ids is the record of what was held; while the hold is active, the seats
  // table (seats.hold_id) is the source of truth for ownership.
  await sql`
    CREATE TABLE holds (
      id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      event_id       uuid        NOT NULL REFERENCES events(id),
      user_id        text        NOT NULL CHECK (char_length(user_id) BETWEEN 1 AND 50),
      seat_ids       text[]      NOT NULL CHECK (cardinality(seat_ids) BETWEEN 1 AND 6),
      status         text        NOT NULL DEFAULT 'active'
                     CHECK (status IN ('active', 'confirmed', 'expired', 'cancelled')),
      from_waitlist  boolean     NOT NULL DEFAULT false,
      created_at     timestamptz NOT NULL DEFAULT now(),
      expires_at     timestamptz NOT NULL DEFAULT now() + interval '10 minutes',
      ended_at       timestamptz,                       -- when it left 'active'
      CHECK ((status = 'active') = (ended_at IS NULL))
    )
  `.execute(db);

  // R2: the database refuses a second active hold for the same user and event,
  // even when two requests arrive on two API instances at the same moment.
  await sql`
    CREATE UNIQUE INDEX holds_one_active_per_user
      ON holds (event_id, user_id) WHERE status = 'active'
  `.execute(db);

  // Lets the expiry sweeper find due holds without scanning history.
  await sql`
    CREATE INDEX holds_active_by_expiry ON holds (expires_at) WHERE status = 'active'
  `.execute(db);

  await sql`
    CREATE TABLE bookings (
      id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      event_id    uuid        NOT NULL REFERENCES events(id),
      user_id     text        NOT NULL,
      hold_id     uuid        NOT NULL UNIQUE REFERENCES holds(id),  -- one hold, at most one booking
      seat_ids    text[]      NOT NULL,
      created_at  timestamptz NOT NULL DEFAULT now()
    )
  `.execute(db);
  await sql`CREATE INDEX bookings_by_user ON bookings (event_id, user_id)`.execute(db);

  // One row per seat. The "sticker": hold_id or booking_id says who owns it.
  // Neither set = free. A column holds one value, so a seat cannot have two holds.
  await sql`
    CREATE TABLE seats (
      event_id    uuid     NOT NULL REFERENCES events(id),
      seat_id     text     NOT NULL,                    -- e.g. B-4-7
      section     char(1)  NOT NULL CHECK (section IN ('A', 'B', 'C', 'D', 'E')),
      row_no      smallint NOT NULL CHECK (row_no BETWEEN 1 AND 10),
      seat_no     smallint NOT NULL CHECK (seat_no BETWEEN 1 AND 10),
      hold_id     uuid REFERENCES holds(id),
      booking_id  uuid REFERENCES bookings(id),
      PRIMARY KEY (event_id, seat_id),
      CONSTRAINT seats_id_matches_position
        CHECK (seat_id = section || '-' || row_no || '-' || seat_no),
      CONSTRAINT seats_one_owner
        CHECK (hold_id IS NULL OR booking_id IS NULL)
    )
  `.execute(db);
  await sql`CREATE INDEX seats_by_hold ON seats (hold_id) WHERE hold_id IS NOT NULL`.execute(db);
  await sql`CREATE INDEX seats_by_section ON seats (event_id, section)`.execute(db);

  // A person's request: "N seats in section X, when some free up".
  // joined_seq gives a strict join order (two people can join in the same microsecond;
  // a sequence never ties).
  await sql`
    CREATE TABLE waitlist_entries (
      id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      joined_seq     bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
      event_id       uuid        NOT NULL REFERENCES events(id),
      user_id        text        NOT NULL CHECK (char_length(user_id) BETWEEN 1 AND 50),
      section        char(1)     NOT NULL CHECK (section IN ('A', 'B', 'C', 'D', 'E')),
      seat_count     smallint    NOT NULL CHECK (seat_count BETWEEN 1 AND 6),
      status         text        NOT NULL DEFAULT 'waiting'
                     CHECK (status IN ('waiting', 'offered', 'cancelled')),
      cancel_reason  text        CHECK (cancel_reason IN ('user', 'sold_out')),
      offer_hold_id  uuid        UNIQUE REFERENCES holds(id),  -- R7: at most one offer
      created_at     timestamptz NOT NULL DEFAULT now(),
      ended_at       timestamptz,
      CONSTRAINT waitlist_offered_has_hold
        CHECK ((status = 'offered') = (offer_hold_id IS NOT NULL)),
      CONSTRAINT waitlist_cancelled_has_reason
        CHECK ((status = 'cancelled') = (cancel_reason IS NOT NULL))
    )
  `.execute(db);

  // One waiting entry per user per section (409 ALREADY_ON_WAITLIST).
  await sql`
    CREATE UNIQUE INDEX waitlist_one_waiting_per_user_section
      ON waitlist_entries (event_id, user_id, section) WHERE status = 'waiting'
  `.execute(db);

  // The worker reads "the line" for a section in join order.
  await sql`
    CREATE INDEX waitlist_line ON waitlist_entries (event_id, section, joined_seq)
      WHERE status = 'waiting'
  `.execute(db);

  // R9: the memory of answers already given. status_code and response_body are
  // null while the first request is still being processed.
  await sql`
    CREATE TABLE idempotency_keys (
      user_id        text        NOT NULL,
      key            text        NOT NULL,
      request_hash   text        NOT NULL,
      status_code    smallint,
      response_body  jsonb,
      created_at     timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (user_id, key)
    )
  `.execute(db);
}

export async function down(db: Kysely<any>): Promise<void> {
  await sql`
    DROP TABLE IF EXISTS idempotency_keys, waitlist_entries, seats, bookings, holds, events
  `.execute(db);
}
