import { FormEvent, useState } from 'react';
import type { Seat, WaitlistEntry } from '../lib/api';
import { ltr, Text } from '../lib/i18n';

interface Props {
  section: string;
  seats: Seat[];
  selected: string[];
  entry: WaitlistEntry | undefined;
  busy: boolean;
  t: Text;
  onToggle: (seatId: string) => void;
  onHeldSeat: (seatId: string, freeInSection: number, inLine: boolean) => void;
  onJoin: (section: string, count: number) => void;
  onLeave: (entryId: string) => void;
}

export function SectionMap({ section, seats, selected, entry, busy, t, onToggle, onHeldSeat, onJoin, onLeave }: Props) {
  const [joining, setJoining] = useState(false);
  const [count, setCount] = useState(1);
  const free = seats.filter((s) => s.status === 'free').length;
  const soldOut = seats.every((s) => s.status === 'booked');

  // A held seat cannot be chosen, so explain. The waitlist is only suggested when nothing is free.
  const explainHeld = (seatId: string) => {
    if (!free && !entry) setJoining(true);
    onHeldSeat(seatId, free, Boolean(entry));
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    setJoining(false);
    onJoin(section, count);
  };

  return (
    <section className="section" aria-label={t.section(section)}>
      <div className="section-head">
        <h2>{t.section(section)}</h2>
        <span className="quiet">{soldOut ? t.soldOut : t.freeCount(free)}</span>
      </div>

      {/* A map of the room, so it is never mirrored: seat 1 is on the same side in both languages. */}
      <div className="grid" dir="ltr">
        {Array.from({ length: 10 }, (_, i) => (
          <span key={i} className="row-label" style={{ gridRow: i + 1, gridColumn: 1 }} aria-hidden="true">{i + 1}</span>
        ))}
        {seats.map((s) => {
          const look = selected.includes(s.seatId) ? 'selected' : s.status;
          const label = `${ltr(s.seatId)} ${t.status[look]}`;
          return (
            <button
              key={s.seatId}
              className={`seat ${look}`}
              style={{ gridRow: s.row, gridColumn: s.number + 1 }}
              disabled={busy || s.status === 'booked' || s.status === 'mine'}
              aria-pressed={look === 'selected'}
              aria-label={label}
              title={label}
              onClick={() => (s.status === 'held' ? explainHeld(s.seatId) : onToggle(s.seatId))}
            >
              {s.number}
            </button>
          );
        })}
      </div>

      <div className="section-foot">
        {entry ? (
          <>
            <span>{t.inLine(entry.position ?? 1)}</span>
            <button className="link" disabled={busy} onClick={() => onLeave(entry.entryId)}>{t.leave}</button>
          </>
        ) : soldOut ? null : joining ? (
          <form onSubmit={submit}>
            <label>
              {t.joinCount}{' '}
              <select autoFocus value={count} onChange={(e) => setCount(Number(e.target.value))}>
                {[1, 2, 3, 4, 5, 6].map((n) => <option key={n}>{n}</option>)}
              </select>
            </label>
            <button disabled={busy}>{t.join}</button>
            <button type="button" className="link" onClick={() => setJoining(false)}>{t.close}</button>
          </form>
        ) : (
          <button className="link" onClick={() => setJoining(true)}>{t.joinOpen}</button>
        )}
      </div>
    </section>
  );
}
