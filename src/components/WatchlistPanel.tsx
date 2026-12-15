import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronRight, Loader2, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { Watchlist } from './Watchlist';
import { useWatchlistStore } from '../store/useWatchlistStore';

/**
 * Watchlist panel on the right of the terminal, opened from the right rail under Order.
 * It takes the order panel's place (one right panel at a time) and syncs the list when it opens.
 */
export const WatchlistPanel: React.FC<{ onCollapse: () => void }> = ({ onCollapse }) => {
  const [isSyncing, setIsSyncing] = useState(false);
  const [showSyncedLabel, setShowSyncedLabel] = useState(false);
  const syncWithRemote = useWatchlistStore((state) => state.syncWithRemote);
  const availableWatchlists = useWatchlistStore((state) => state.availableWatchlists);
  const remoteWatchlistId = useWatchlistStore((state) => state.remoteWatchlistId);
  // While a switch is loading, show the list being switched to (the old symbols stay visible).
  const requestedWatchlistId = useWatchlistStore((state) => state.requestedWatchlistId);
  const setActiveWatchlist = useWatchlistStore((state) => state.setActiveWatchlist);

  const handleSync = async (showToast = false) => {
    setIsSyncing(true);
    setShowSyncedLabel(false);
    try {
      await syncWithRemote();
      setShowSyncedLabel(true);
      setTimeout(() => setShowSyncedLabel(false), 3000);
      if (showToast) toast.success('Watchlist synced successfully');
    } catch (error: any) {
      if (showToast) toast.error(error?.message || 'Sync Failed');
    } finally {
      setIsSyncing(false);
    }
  };

  // Sync once each time the panel opens (the ref keeps React's dev double-mount from syncing twice).
  const syncedOnOpen = useRef(false);
  useEffect(() => {
    if (syncedOnOpen.current) return;
    syncedOnOpen.current = true;
    handleSync(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <aside className="order-panel watchlist-side-panel" aria-label="Watchlist panel">
      <div className="order-panel-head">
        <div className="order-panel-title">
          <span className="order-panel-symbol">Watchlist</span>
          {availableWatchlists && availableWatchlists.length > 0 && (
            <select
              className="bottom-drawer-select"
              value={requestedWatchlistId ?? remoteWatchlistId ?? ''}
              onChange={(e) => setActiveWatchlist(e.target.value)}
              title="Select Watchlist"
            >
              {availableWatchlists.map((w) => (
                <option key={w.id} value={w.id}>{w.name}</option>
              ))}
            </select>
          )}
        </div>
        <div className="bottom-drawer-actions">
          {!isSyncing && showSyncedLabel && (
            <span className="bottom-drawer-synced"><Check size={12} /> Synced</span>
          )}
          <button
            type="button"
            className="order-panel-toggle"
            onClick={() => handleSync(true)}
            disabled={isSyncing}
            title="Sync Watchlist"
            style={{ opacity: isSyncing ? 0.5 : 1 }}
          >
            {isSyncing ? <Loader2 size={14} className="spin" /> : <RefreshCw size={14} />}
          </button>
          <button
            type="button"
            className="order-panel-toggle"
            aria-label="Collapse watchlist panel"
            aria-expanded={true}
            onClick={onCollapse}
          >
            <ChevronRight size={16} aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="watchlist-side-body">
        <Watchlist />
      </div>
    </aside>
  );
};
