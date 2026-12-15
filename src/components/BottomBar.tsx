import React, { useEffect, useState } from 'react';
import { Bell, ChevronDown, ClipboardList, History } from 'lucide-react';
import { TradeLog } from './TradeLog';
import { OrderHistory } from './OrderHistory';
import { AlertsPanel } from './AlertsPanel';
import { Clock } from './Clock';
import { useAlertStore } from '../store/useAlertStore';

// The watchlist lives on the right rail, under Order (RightDock.tsx).
export type BottomPanel = 'orderHistory' | 'alerts' | 'tradeLog';

/** Tab order on the left of the bottom bar. Titles are kept stable: tests and shortcuts find the tabs by them. */
export const BOTTOM_TABS: { id: BottomPanel; label: string; title: string; Icon: typeof Bell }[] = [
  { id: 'orderHistory', label: 'Orders', title: 'Order History', Icon: History },
  { id: 'alerts', label: 'Alerts', title: 'Alerts', Icon: Bell },
  { id: 'tradeLog', label: 'Log', title: 'Trade Log', Icon: ClipboardList },
];

const PANEL_TITLES: Record<BottomPanel, string> = {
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
  const alertOpenRequestId = useAlertStore((state) => state.openRequestId);
  const closeAlertPanel = useAlertStore((state) => state.closePanel);

  // One-shot: each chart '+' click opens Alerts once; the user can then switch panels freely.
  useEffect(() => {
    if (alertOpenRequestId > 0) setActivePanel('alerts');
  }, [alertOpenRequestId]);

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
  };

  return (
    <>
      {activePanel && (
        <section className="bottom-drawer" data-panel={activePanel} aria-label={PANEL_TITLES[activePanel]}>
          <div className="bottom-drawer-head">
            <div className="bottom-drawer-title">
              <h3>{PANEL_TITLES[activePanel]}</h3>
            </div>
            <div className="bottom-drawer-actions">
              <button className="btn-icon" onClick={closePanel} title="Close panel" aria-label="Close panel">
                <ChevronDown size={16} />
              </button>
            </div>
          </div>
          <div className="bottom-drawer-body">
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
