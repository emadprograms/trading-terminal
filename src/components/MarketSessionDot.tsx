import React, { useEffect, useState } from 'react';
import { marketSession, marketSessionLabel } from '../lib/marketSession';

/**
 * A small dot beside the clock that shows the US market session: yellow pre-market, green regular
 * hours, blue post-market, dim blue overnight, grey when the market is closed. Its name also says
 * when the day is a holiday or closes early. (It used to show the connection, but the
 * account figures already say "No Active Session" when there is none.)
 * Hovering it (or focusing it) shows the session's name next to the dot. The bar clips anything
 * above it, so the word opens sideways inside the bar instead of as a pop-up tooltip.
 */
export const MarketSessionDot: React.FC = () => {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(timer);
  }, []);

  const session = marketSession(now);
  const label = marketSessionLabel(now);

  return (
    <span
      className={`market-session session-${session}`}
      title={label}
      role="status"
      aria-label={label}
      tabIndex={0}
      data-session={session}
    >
      <span className="market-session-dot" data-testid="market-session-dot" />
      <span className="market-session-label" data-testid="market-session-label" aria-hidden="true">
        {label}
      </span>
    </span>
  );
};
