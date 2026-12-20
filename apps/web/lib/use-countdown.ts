import { useEffect, useState } from 'react';

/** The display reaches zero 2 seconds before the real deadline, so a last-second click still arrives in time. */
const EARLY_MS = 2000;

/** Milliseconds left until `deadline` (epoch ms), ticking in the browser between polls. */
export function useTimeLeft(deadline: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  return Math.max(0, deadline - now);
}

/** expiresAt is in database time; clockOffset turns it into this computer's time. */
export const useHoldTimeLeft = (expiresAt: string, clockOffset: number): number =>
  useTimeLeft(Date.parse(expiresAt) - clockOffset - EARLY_MS);

export function formatTime(ms: number): string {
  const seconds = Math.ceil(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
