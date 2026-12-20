import type { Text } from '../lib/i18n';
import { useTimeLeft } from '../lib/use-countdown';

/** What happened, as data and not as text, so switching language also translates the message. */
export type Notice =
  | { kind: 'booked' | 'taken'; seatIds: string[] }
  | { kind: 'joined'; section: string; position: number }
  | { kind: 'cancelled' | 'expired' | 'max-seats' | 'finish-first' }
  | { kind: 'rate-limited'; until: number }
  | { kind: 'error'; code: string };

function message(notice: Notice, secondsLeft: number, t: Text): string {
  switch (notice.kind) {
    case 'booked': return t.booked(notice.seatIds);
    case 'taken': return t.taken(notice.seatIds);
    case 'joined': return t.joined(notice.section, notice.position);
    case 'cancelled': return t.cancelled;
    case 'expired': return t.expired;
    case 'max-seats': return t.maxSeats;
    case 'finish-first': return t.finishFirst;
    case 'rate-limited': return secondsLeft > 0 ? t.rateLimited(secondsLeft) : t.rateLimitOver;
    case 'error': return t.errors[notice.code] ?? t.errors.INTERNAL_ERROR!;
  }
}

export function NoticeBar({ notice, t, onClose }: { notice: Notice | null; t: Text; onClose: () => void }) {
  const left = useTimeLeft(notice?.kind === 'rate-limited' ? notice.until : 0);
  const good = notice?.kind === 'booked' || notice?.kind === 'joined' || notice?.kind === 'cancelled';
  // The region is always on the page, so screen readers notice when a message appears in it.
  return (
    <div role="status">
      {notice && (
        <p className={`notice ${good ? 'good' : 'error'}`}>
          <span>{message(notice, Math.ceil(left / 1000), t)}</span>
          <button className="close" aria-label={t.close} onClick={onClose}>×</button>
        </p>
      )}
    </div>
  );
}
