import { useCallback, useEffect, useRef, useState } from 'react';
import { api, EventInfo, Me, Seat } from './api';

const POLL_MS = 1500; // changes made by others must show within 2 seconds

/**
 * Keeps the seat map and the user's own state up to date by asking every 1.5 seconds.
 * Pauses while the tab is hidden and asks at once when it is shown again.
 */
export function useLive(user: string) {
  const [event, setEvent] = useState<EventInfo | null>(null);
  const [seats, setSeats] = useState<Seat[]>([]);
  const [me, setMe] = useState<Me | null>(null);
  const [offline, setOffline] = useState(false);
  /** Database clock minus this computer's clock, in ms. Corrects the countdown. */
  const [clockOffset, setClockOffset] = useState(0);

  // Goes up whenever the user does something. An answer requested before that is out of date
  // (it might still show a hold that was just confirmed), so it is thrown away.
  const version = useRef(0);

  const poll = useCallback(async () => {
    const asked = version.current;
    const sentAt = Date.now();
    try {
      const [nextSeats, nextMe] = await Promise.all([api.seats(user), api.me(user)]);
      setOffline(false);
      if (asked !== version.current) return;
      setSeats(nextSeats);
      setMe(nextMe);
      // The server read its clock roughly half-way between sending and receiving.
      setClockOffset(Date.parse(nextMe.serverTime) - (sentAt + Date.now()) / 2);
    } catch {
      setOffline(true);
    }
  }, [user]);

  useEffect(() => {
    let stopped = false;
    let running = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const loop = async () => {
      if (running || stopped || document.hidden) return;
      running = true;
      await poll();
      running = false;
      if (!stopped && !document.hidden) timer = setTimeout(loop, POLL_MS);
    };
    const onVisibility = () => {
      clearTimeout(timer);
      void loop();
    };

    void loop();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [poll]);

  // The event itself does not change, so it is loaded once (again after a failure).
  useEffect(() => {
    if (!event && !offline) api.event(user).then(setEvent, () => setOffline(true));
  }, [event, offline, user]);

  /** Call around every action, so answers that were already on their way are ignored. */
  const discardPending = useCallback(() => {
    version.current++;
  }, []);

  return { event, seats, me, setMe, offline, clockOffset, poll, discardPending };
}
