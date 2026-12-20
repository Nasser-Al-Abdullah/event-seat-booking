import { useEffect, useRef, useState } from 'react';
import { ActiveHold, api, ApiFailure } from '../lib/api';
import type { Text } from '../lib/i18n';
import { useLive } from '../lib/use-live';
import { EventHeader } from './event-header';
import { HoldCard } from './hold-card';
import { Notice, NoticeBar } from './notice-bar';
import { SeatIds } from './seat-ids';
import { SectionMap } from './section-map';

const MAX_SEATS = 6;

export function BookingScreen({ user, t }: { user: string; t: Text }) {
  const { event, seats, me, setMe, offline, clockOffset, poll, discardPending } = useLive(user);
  const [selected, setSelected] = useState<string[]>([]);
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  const hold = me?.activeHold ?? null;

  // The hold disappeared without the user ending it: say why, if its time had run out.
  const lastHold = useRef<ActiveHold | null>(null);
  useEffect(() => {
    if (!me) return;
    const before = lastHold.current;
    lastHold.current = me.activeHold;
    if (before && !me.activeHold && Date.parse(me.serverTime) >= Date.parse(before.expiresAt)) setNotice({ kind: 'expired' });
    if (me.activeHold) setSelected([]);
    // An offer arrived: an older message ("you are number 1 in line") no longer applies.
    if (me.activeHold?.fromWaitlist && me.activeHold.holdId !== before?.holdId) setNotice(null);
  }, [me]);

  // Someone else took a seat the user had selected but not held yet.
  useEffect(() => {
    if (busy) return;
    const free = new Set(seats.filter((s) => s.status === 'free').map((s) => s.seatId));
    const lost = selected.filter((id) => !free.has(id));
    if (!lost.length) return;
    setSelected((ids) => ids.filter((id) => free.has(id)));
    setNotice({ kind: 'taken', seatIds: lost });
  }, [seats, selected, busy]);

  /** Runs one click: no double clicks, outdated polls ignored, errors shown, fresh data afterwards. */
  async function act(work: () => Promise<Notice | null>): Promise<void> {
    if (busy) return;
    setBusy(true);
    setNotice(null);
    discardPending();
    try {
      setNotice(await work());
    } catch (err) {
      const failure = err instanceof ApiFailure ? err : new ApiFailure('INTERNAL_ERROR');
      if (failure.code === 'SEAT_UNAVAILABLE' && failure.unavailable.length) {
        setSelected((ids) => ids.filter((id) => !failure.unavailable.includes(id)));
        setNotice({ kind: 'taken', seatIds: failure.unavailable });
      } else if (failure.code === 'RATE_LIMITED') {
        setNotice({ kind: 'rate-limited', until: Date.now() + failure.retryAfterSeconds * 1000 });
      } else {
        setNotice({ kind: 'error', code: failure.code });
      }
    } finally {
      discardPending();
      await poll();
      setBusy(false);
    }
  }

  const holdSeats = () =>
    act(async () => {
      const created = await api.hold(user, selected);
      setMe((m) => m && { ...m, activeHold: { ...created, fromWaitlist: false } });
      return null; // the card with the countdown says it all
    });

  const endedByUser = () => {
    lastHold.current = null;
    setMe((m) => m && { ...m, activeHold: null });
  };
  const confirm = (h: ActiveHold) =>
    act(async () => {
      const booking = await api.confirm(user, h.holdId);
      endedByUser();
      return { kind: 'booked', seatIds: booking.seatIds };
    });
  const cancel = (h: ActiveHold) =>
    act(async () => {
      await api.cancel(user, h.holdId);
      endedByUser();
      return { kind: 'cancelled' };
    });

  const join = (section: string, count: number) =>
    act(async () => {
      const entry = await api.joinWaitlist(user, section, count);
      return { kind: 'joined', section, position: entry.position ?? 1 };
    });
  const leave = (entryId: string) =>
    act(async () => {
      await api.leaveWaitlist(user, entryId);
      return null;
    });

  function toggle(seatId: string): void {
    if (hold) return setNotice({ kind: 'finish-first' });
    if (selected.includes(seatId)) return setSelected(selected.filter((id) => id !== seatId));
    if (selected.length === MAX_SEATS) return setNotice({ kind: 'max-seats' });
    setNotice(null);
    setSelected([...selected, seatId]);
  }

  if (!event || !me || !seats.length) {
    return <main className="welcome"><p role="status">{offline ? t.offline : t.loading}</p></main>;
  }

  const waiting = me.waitlist.filter((w) => w.status === 'waiting');
  const closed = me.waitlist.filter((w) => w.cancelReason === 'sold_out');

  return (
    <>
      <EventHeader event={event} t={t} />
      <main className="screen">
        <aside>
          <div className="action">
            {offline && <p className="notice error" role="status">{t.offline}</p>}
            <NoticeBar notice={notice} t={t} onClose={() => setNotice(null)} />
            {hold ? (
              <HoldCard key={hold.holdId} hold={hold} clockOffset={clockOffset} busy={busy} t={t} onConfirm={() => confirm(hold)} onCancel={() => cancel(hold)} />
            ) : (
              <section className="card">
                <h2>{selected.length ? t.selectedTitle(selected.length) : t.chooseTitle}</h2>
                {selected.length ? (
                  <>
                    <SeatIds ids={selected} />
                    <div className="buttons">
                      <button className="primary" disabled={busy} onClick={holdSeats}>{t.hold}</button>
                      <button disabled={busy} onClick={() => setSelected([])}>{t.clear}</button>
                    </div>
                  </>
                ) : (
                  <p className="quiet">{t.chooseHelp}</p>
                )}
              </section>
            )}
          </div>

          {(waiting.length > 0 || closed.length > 0) && (
            <section className="card">
              <h2>{t.waitlistTitle}</h2>
              <ul>
                {waiting.map((w) => <li key={w.entryId}>{t.position(w.section, w.position ?? 1, w.count)}</li>)}
                {closed.map((w) => <li key={w.entryId} className="quiet">{t.waitlistClosed(w.section)}</li>)}
              </ul>
            </section>
          )}

          <section className="card">
            <h2>{t.bookingsTitle}</h2>
            {me.bookings.length ? (
              <ul>{me.bookings.map((b) => <li key={b.bookingId}><SeatIds ids={b.seatIds} /></li>)}</ul>
            ) : (
              <p className="quiet">{t.noBookings}</p>
            )}
          </section>
        </aside>

        <div className="venue">
          <div className="stage">{t.stage}</div>
          <ul className="legend">
            {(['free', 'selected', 'mine', 'held', 'booked'] as const).map((s) => (
              <li key={s}><span className={`seat ${s}`} aria-hidden="true" />{t.legend[s]}</li>
            ))}
          </ul>
          <div className="sections">
            {event.sections.map((section) => (
              <SectionMap
                key={section}
                section={section}
                seats={seats.filter((s) => s.section === section)}
                selected={selected}
                entry={waiting.find((w) => w.section === section)}
                busy={busy}
                t={t}
                onToggle={toggle}
                onHeldSeat={(seatId, free, inLine) => setNotice({ kind: 'held-seat', seatId, section, free, inLine })}
                onJoin={join}
                onLeave={leave}
              />
            ))}
          </div>
        </div>
      </main>
    </>
  );
}
