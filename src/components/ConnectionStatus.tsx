import React from 'react';
import { useSessionStore } from '../store/useSessionStore';

/**
 * A small dot on the right of the bottom bar, beside the clock: lit when the session and the
 * price stream are both up. It replaced the wide ONLINE pill that sat in the top bar.
 * Hovering it (or focusing it) shows the word next to the dot at once. The bar clips anything
 * above it, so the word opens sideways inside the bar instead of as a pop-up tooltip.
 */
export const ConnectionStatus: React.FC = () => {
  const isAuthenticated = useSessionStore((state) => state.isAuthenticated);
  const isWsConnected = useSessionStore((state) => state.isWsConnected);
  const online = isAuthenticated && isWsConnected;
  const label = online ? 'Online' : 'Disconnected';

  return (
    <span
      className={`connection-status ${online ? 'online' : 'offline'}`}
      title={label}
      role="status"
      aria-label={label}
      tabIndex={0}
    >
      <span className="connection-label" data-testid="connection-label" aria-hidden="true">
        {label}
      </span>
      <span className={`connection-dot ${online ? 'status-online' : ''}`} data-testid="online-indicator" />
    </span>
  );
};
