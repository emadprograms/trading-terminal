import React, { useEffect, useState } from 'react';
import { Bell, Check, ChevronDown, ClipboardList, History, List, Loader2, RefreshCw } from 'lucide-react';
import { toast } from 'sonner';
import { TradeLog } from './TradeLog';
import { Watchlist } from './Watchlist';
import { OrderHistory } from './OrderHistory';
import { AlertsPanel } from './AlertsPanel';
import { Clock } from './Clock';
import { useWatchlistStore } from '../store/useWatchlistStore';
import { useAlertStore } from '../store/useAlertStore';

export type BottomPanel = 'watchlist' | 'orderHistory' | 'alerts' | 'tradeLog';

/** Tab order on the left of the bottom bar. Titles are kept stable: tests and shortcuts find the tabs by them. */
export const BOTTOM_TABS: { id: BottomPanel; label: string; title: string; Icon: typeof List }[] = [
  { id: 'watchlist', label: 'Watchlist', title: 'Watchlist', Icon: List },
  { id: 'orderHistory', label: 'Orders', title: 'Order History', Icon: History },
  { id: 'alerts', label: 'Alerts', title: 'Alerts', Icon: Bell },
  { id: 'tradeLog', label: 'Log', title: 'Trade Log', Icon: ClipboardList },
];

const PANEL_TITLES: Record<BottomPanel, string> = {
  watchlist: 'Watchlist',
  orderHistory: 'Order History',
  alerts: 'Price Alerts',
  tradeLog: 'Execution Log',
};

/**
 * The bar along the bottom of the chart area: panel tabs on the left, the clock on the right.
 * A tab opens its panel as a drawer that rises from the bar over the bottom-left of the charts;
 * clicking the open tab again (or the close arrow) closes it.
 */
export const BottomBar: React.FC = () => {
  const [activePanel, setActivePanel] = useState<BottomPanel | null>(null);
  const [isSyncing, setIsSyncing] = useState(false);
  const [showSyncedLabel, setShowSyncedLabel] = useState(false);
  const syncWithRemote = useWatchlistStore((state) => state.syncWithRemote);
  const availableWatchlists = useWatchlistStore((state) => state.availableWatchlists);
  const remoteWatchlistId = useWatchlistStore((state) => state.remoteWatchlistId);
  // While a switch is loading, show the list being switched to (the old symbols stay visible).
  const requestedWatchlistId = useWatchlistStore((state) => state.requestedWatchlistId);
  const setActiveWatchlist = useWatchlistStore((state) => state.setActiveWatchlist);
  const alertOpenRequestId = useAlertStore((state) => state.openRequestId);
  const closeAlertPanel = useAlertStore((state) => state.closePanel);

  // One-shot: each chart '+' click opens Alerts once; the user can then switch panels freely.
  useEffect(() => {
    if (alertOpenRequestId > 0) setActivePanel('alerts');
  }, [alertOpenRequestId]);

  const handleSyncWatchlist = async (showToast = false) => {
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

  const closePanel = () => {
    if (activePanel === 'alerts') closeAlertPanel();
    setActivePanel(null);
  };

  const toggle = (id: BottomPanel) => {
    if (activePanel === id) {
      closePanel();
      return;
    }
    if (activePanel === 'alerts') closeAlertPanel();
    setActivePanel(id);
    if (id === 'watchlist') handleSyncWatchlist(false);
  };

  return (
    <>
      {activePanel && (
        <section className="bottom-drawer" data-panel={activePanel} aria-label={PANEL_TITLES[activePanel]}>
          <div className="bottom-drawer-head">
            <div className="bottom-drawer-title">
              <h3>{PANEL_TITLES[activePanel]}</h3>
              {activePanel === 'watchlist' && availableWatchlists && availableWatchlists.length > 0 && (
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
              {activePanel === 'watchlist' && (
                <>
                  {!isSyncing && showSyncedLabel && (
                    <span className="bottom-drawer-synced"><Check size={12} /> Synced</span>
                  )}
                  <button
                    className="btn-icon"
                    onClick={() => handleSyncWatchlist(true)}
                    disabled={isSyncing}
                    title="Sync Watchlist"
                    style={{ opacity: isSyncing ? 0.5 : 1 }}
                  >
                    {isSyncing ? <Loader2 size={16} className="spin" /> : <RefreshCw size={16} />}
                  </button>
                </>
              )}
              <button className="btn-icon" onClick={closePanel} title="Close panel" aria-label="Close panel">
                <ChevronDown size={16} />
              </button>
            </div>
          </div>
          <div className="bottom-drawer-body">
            {activePanel === 'watchlist' && <Watchlist />}
            {activePanel === 'orderHistory' && <OrderHistory />}
            {activePanel === 'alerts' && <AlertsPanel />}
            {activePanel === 'tradeLog' && <TradeLog />}
          </div>
        </section>
      )}

      <footer className="bottom-bar">
        <nav className="bottom-bar-tabs" aria-label="Panels">
          {BOTTOM_TABS.map(({ id, label, title, Icon }) => (
            <button
              key={id}
              type="button"
              className={`bottom-tab ${activePanel === id ? 'active' : ''}`}
              onClick={() => toggle(id)}
              title={title}
              aria-pressed={activePanel === id}
            >
              <Icon size={14} />
              <span>{label}</span>
            </button>
          ))}
        </nav>
        <div className="bottom-bar-clock">
          <Clock />
        </div>
      </footer>
    </>
  );
};
