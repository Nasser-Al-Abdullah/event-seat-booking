import type { ActiveHold } from '../lib/api';
import { ltr, Text } from '../lib/i18n';
import { formatTime, useHoldTimeLeft } from '../lib/use-countdown';
import { SeatIds } from './seat-ids';

interface Props {
  hold: ActiveHold;
  clockOffset: number;
  busy: boolean;
  t: Text;
  onConfirm: () => void;
  onCancel: () => void;
}

/** The active hold with its countdown. A waitlist offer is a hold too, shown as an announcement. */
export function HoldCard({ hold, clockOffset, busy, t, onConfirm, onCancel }: Props) {
  const left = useHoldTimeLeft(hold.expiresAt, clockOffset);
  return (
    <section className={`card hold ${hold.fromWaitlist ? 'offer' : ''}`}>
      <h2 role={hold.fromWaitlist ? 'alert' : undefined}>{hold.fromWaitlist ? t.offerTitle : t.heldTitle}</h2>
      <p className={`countdown ${left < 60_000 ? 'hurry' : ''}`} role="timer">{ltr(formatTime(left))}</p>
      <SeatIds ids={hold.seatIds} />
      {left > 0 ? (
        <>
          <p className="quiet">{hold.fromWaitlist ? t.offerHelp : t.heldHelp}</p>
          <div className="buttons">
            <button className="primary" disabled={busy} onClick={onConfirm}>{t.confirm}</button>
            <button disabled={busy} onClick={onCancel}>{t.cancel}</button>
          </div>
        </>
      ) : (
        <p>{t.timeUp}</p>
      )}
    </section>
  );
}
