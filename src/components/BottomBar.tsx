import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, ChevronDown, ClipboardList, History } from 'lucide-react';
import { TradeLog } from './TradeLog';
import { OrderHistory } from './OrderHistory';
import { AlertsPanel } from './AlertsPanel';
import { Clock } from './Clock';
import { MarketSessionDot } from './MarketSessionDot';
import { useAlertStore } from '../store/useAlertStore';

// The watchlist lives on the right rail, under Order (RightDock.tsx).
export type BottomPanel = 'orderHistory' | 'alerts' | 'tradeLog';

/** Tab order on the left of the bottom bar. Titles are kept stable: tests and shortcuts find the tabs by them. */
export const BOTTOM_TABS: { id: BottomPanel; label: string; title: string; Icon: typeof Bell }[] = [
  { id: 'orderHistory', label: 'Orders', title: 'Order History', Icon: History },
  { id: 'alerts', label: 'Alerts', title: 'Alerts', Icon: Bell },
  { id: 'tradeLog', label: 'Log', title: 'Trade Log', Icon: ClipboardList },
];

export const PANEL_TITLES: Record<BottomPanel, string> = {
  orderHistory: 'Order History',
  alerts: 'Price Alerts',
  tradeLog: 'Execution Log',
};

/** Height of the open panel (tab bar included). It is remembered between visits. */
export const DEFAULT_PANEL_HEIGHT = 300;
export const MIN_PANEL_HEIGHT = 120;
const HEIGHT_KEY = 'bottomPanelHeight';
/** The charts always keep at least this much of the window. */
const MIN_CHART_SPACE = 160;

const maxPanelHeight = () =>
  Math.max(MIN_PANEL_HEIGHT, (typeof window !== 'undefined' ? window.innerHeight : 800) - MIN_CHART_SPACE);

export const clampPanelHeight = (h: number) => Math.round(Math.min(Math.max(h, MIN_PANEL_HEIGHT), maxPanelHeight()));

const readSavedHeight = () => {
  try {
    const saved = Number(window.localStorage.getItem(HEIGHT_KEY));
    return Number.isFinite(saved) && saved > 0 ? clampPanelHeight(saved) : DEFAULT_PANEL_HEIGHT;
  } catch {
    return DEFAULT_PANEL_HEIGHT;
  }
};

/**
 * The full-width panel along the bottom of the chart column, like TradingView's.
 * Closed, it is only the bar: Orders, Alerts and Log on the left; the market session dot and the clock in the
 * middle; the account figures (`account`) on the right.
 * A tab opens the panel on that tab: the bar rises with it and the charts above shrink to make room.
 * Another tab switches the panel; the open tab or the close arrow closes it. The top edge drags to resize.
 */
export const BottomBar: React.FC<{ account?: React.ReactNode }> = ({ account }) => {
  const [activePanel, setActivePanel] = useState<BottomPanel | null>(null);
  const [height, setHeight] = useState<number>(readSavedHeight);
  const [resizing, setResizing] = useState(false);
  const drag = useRef<{ startY: number; startHeight: number } | null>(null);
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

  const onResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    drag.current = { startY: e.clientY, startHeight: height };
    setResizing(true);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* not every environment supports pointer capture */
    }
  };

  const onResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    // Dragging up makes the panel taller.
    setHeight(clampPanelHeight(drag.current.startHeight + (drag.current.startY - e.clientY)));
  };

  const onResizeEnd = useCallback(() => {
    if (!drag.current) return;
    drag.current = null;
    setResizing(false);
    setHeight((h) => {
      try {
        window.localStorage.setItem(HEIGHT_KEY, String(h));
      } catch {
        /* storage may be unavailable */
      }
      return h;
    });
  }, []);

  // Keep the panel inside the window when the window gets shorter.
  useEffect(() => {
    const onResize = () => setHeight((h) => clampPanelHeight(h));
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const open = activePanel !== null;

  return (
    <section
      className={`bottom-panel ${open ? 'open' : ''} ${resizing ? 'resizing' : ''}`}
      style={open ? { height } : undefined}
      data-panel={activePanel ?? undefined}
    >
      {open && (
        <div
          className="bottom-panel-resize"
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize panel"
          title="Drag to resize"
          onPointerDown={onResizeStart}
          onPointerMove={onResizeMove}
          onPointerUp={onResizeEnd}
          onPointerCancel={onResizeEnd}
        />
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
        <div className="bottom-bar-center">
          <MarketSessionDot />
          <Clock />
        </div>
        <div className="bottom-bar-right">
          {account}
          {open && (
            <button className="btn-icon bottom-panel-close" onClick={closePanel} title="Close panel" aria-label="Close panel">
              <ChevronDown size={16} />
            </button>
          )}
        </div>
      </footer>

      {open && (
        <div className="bottom-panel-body" role="region" aria-label={PANEL_TITLES[activePanel]}>
          {activePanel === 'orderHistory' && <OrderHistory />}
          {activePanel === 'alerts' && <AlertsPanel />}
          {activePanel === 'tradeLog' && <TradeLog />}
        </div>
      )}
    </section>
  );
};
