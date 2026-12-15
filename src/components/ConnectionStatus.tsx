import React from 'react';
import { useSessionStore } from '../store/useSessionStore';

/**
 * A small dot on the right of the bottom bar, beside the clock: lit when the session and the
 * price stream are both up. It replaced the wide ONLINE pill that sat in the top bar.
 * The word is in the tooltip and for screen readers only.
 */
export const ConnectionStatus: React.FC = () => {
  const isAuthenticated = useSessionStore((state) => state.isAuthenticated);
  const isWsConnected = useSessionStore((state) => state.isWsConnected);
  const online = isAuthenticated && isWsConnected;
  const label = online ? 'Online' : 'Disconnected';

  return (
    <span className="connection-status" title={label} role="status" aria-label={label}>
      <span className={`connection-dot ${online ? 'status-online' : ''}`} data-testid="online-indicator" />
    </span>
  );
};
