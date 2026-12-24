import React, { useEffect, useState } from 'react';
import { useSessionStore } from '../store/useSessionStore';

/** A connection that comes back within this long is not announced (login, account switch, a blip). */
export const FEED_WARNING_GRACE_MS = 3_000;

const elapsed = (ms: number): string => {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
};

/**
 * "Prices stopped" across the top of the charts while the price stream is down. Without it, frozen
 * prices look like a quiet market. A quiet market never shows it: the stream itself is checked
 * (ws-manager pings it when nothing arrives), not how often prices change.
 */
export const FeedWarning: React.FC<{ isLoggingIn?: boolean }> = ({ isLoggingIn = false }) => {
  const isAuthenticated = useSessionStore((s) => s.isAuthenticated);
  const isWsConnected = useSessionStore((s) => s.isWsConnected);
  const down = !(isAuthenticated && isWsConnected) && !(isLoggingIn && !isAuthenticated);
  const [since, setSince] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    if (!down) {
      setSince(null);
      return;
    }
    const start = Date.now();
    setSince(start);
    setNow(start);
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [down]);

  if (!down || since === null || now - since < FEED_WARNING_GRACE_MS) return null;
  return (
    <div className="feed-warning" role="alert" data-testid="feed-warning">
      <strong>Prices stopped</strong>
      <span>
        {isAuthenticated
          ? ` ${elapsed(now - since)} ago. The prices on screen are frozen. Reconnecting…`
          : '. The terminal is not logged in, so the prices on screen are frozen. Reload the page to log in again.'}
      </span>
    </div>
  );
};
