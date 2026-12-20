import { ltr } from '../lib/i18n';

export const SeatIds = ({ ids }: { ids: string[] }) => (
  <p className="seat-ids">{ids.map((id) => <span key={id}>{ltr(id)}</span>)}</p>
);
