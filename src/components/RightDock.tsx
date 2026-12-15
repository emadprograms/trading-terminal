import React from 'react';
import { OrderPanel } from './OrderPanel';
import { WatchlistPanel } from './WatchlistPanel';
import { useSettingsStore } from '../store/useSettingsStore';

/**
 * The right side of the terminal: a narrow rail with Order and, under it, Watchlist.
 * A rail tab opens its panel beside the rail (one at a time); clicking the open tab closes it.
 */
export const RightDock: React.FC = () => {
  const orderOpen = useSettingsStore((s) => s.orderPanelOpen);
  const watchlistOpen = useSettingsStore((s) => s.watchlistPanelOpen);
  const setOrderOpen = useSettingsStore((s) => s.setOrderPanelOpen);
  const setWatchlistOpen = useSettingsStore((s) => s.setWatchlistPanelOpen);
  // Only one panel shows; Order wins if both were saved open.
  const showWatchlist = watchlistOpen && !orderOpen;

  return (
    <div className="right-dock">
      {orderOpen && <OrderPanel />}
      {showWatchlist && <WatchlistPanel onCollapse={() => setWatchlistOpen(false)} />}
      <nav className="right-rail" aria-label="Right panels">
        <button
          type="button"
          className={`right-rail-tab ${orderOpen ? 'active' : ''}`}
          title="Order"
          aria-pressed={orderOpen}
          onClick={() => setOrderOpen(!orderOpen)}
        >
          Order
        </button>
        <button
          type="button"
          className={`right-rail-tab ${showWatchlist ? 'active' : ''}`}
          title="Watchlist"
          aria-pressed={showWatchlist}
          onClick={() => setWatchlistOpen(!showWatchlist)}
        >
          Watchlist
        </button>
      </nav>
    </div>
  );
};
