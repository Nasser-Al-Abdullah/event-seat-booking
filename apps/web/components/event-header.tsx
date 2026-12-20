import type { EventInfo } from '../lib/api';
import { ltr, Text } from '../lib/i18n';

/** The start in the viewer's own timezone, with the event's local time in brackets. */
export function EventHeader({ event, t }: { event: EventInfo; t: Text }) {
  const start = new Date(event.startsAt);
  const format = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(t.locale, options).format(start);
  const day: Intl.DateTimeFormatOptions = { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' };
  const time: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' };

  // Far from Amman it can be another day there, so then the date is shown too.
  const sameDay = format(day) === format({ ...day, timeZone: event.timezone });
  const there = format({ ...(sameDay ? {} : day), ...time, timeZone: event.timezone });

  return (
    <header className="event">
      <h1>{event.name}</h1>
      <p>
        <time dateTime={event.startsAt}>{format({ ...day, ...time })}</time>{' '}
        <span>({there} {ltr(event.timezone)})</span>
      </p>
    </header>
  );
}
