import React, { useEffect, useRef, useState } from 'react';
import { OrderPanel } from './OrderPanel';
import { WatchlistPanel } from './WatchlistPanel';
import {
  useSettingsStore,
  clampRightPanelWidth,
  RIGHT_PANEL_DEFAULT_WIDTH,
  RIGHT_PANEL_MAX_WIDTH,
  RIGHT_PANEL_MIN_WIDTH,
} from '../store/useSettingsStore';

/** Pixels moved per arrow key press on the focused resize edge. */
const KEYBOARD_STEP = 16;
const RESIZING_BODY_CLASS = 'is-resizing-right-panel';

/**
 * The right side of the terminal: a narrow rail with Order and, under it, Watchlist.
 * A rail tab opens its panel beside the rail (one at a time); clicking the open tab closes it.
 * The open panel's left edge can be dragged to make it wider or narrower (double-click resets);
 * the width is shared by both panels and saved across reloads.
 */
export const RightDock: React.FC = () => {
  const orderOpen = useSettingsStore((s) => s.orderPanelOpen);
  const watchlistOpen = useSettingsStore((s) => s.watchlistPanelOpen);
  const setOrderOpen = useSettingsStore((s) => s.setOrderPanelOpen);
  const setWatchlistOpen = useSettingsStore((s) => s.setWatchlistPanelOpen);
  const savedWidth = useSettingsStore((s) => s.rightPanelWidth);
  const setWidth = useSettingsStore((s) => s.setRightPanelWidth);
  // Only one panel shows; Order wins if both were saved open.
  const showWatchlist = watchlistOpen && !orderOpen;
  const panelOpen = orderOpen || showWatchlist;
  const width = clampRightPanelWidth(savedWidth ?? RIGHT_PANEL_DEFAULT_WIDTH);

  // While dragging, the width lives here and is saved once when the drag ends.
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const drag = useRef<{ startX: number; startWidth: number; lastWidth: number } | null>(null);
  const shownWidth = dragWidth ?? width;

  const onResizeStart = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    drag.current = { startX: e.clientX, startWidth: width, lastWidth: width };
    setDragWidth(width);
    document.body.classList.add(RESIZING_BODY_CLASS);
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* not every environment supports pointer capture */
    }
  };

  const onResizeMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    // The panel sits left of the rail, so moving the edge left makes it wider.
    const next = clampRightPanelWidth(drag.current.startWidth + (drag.current.startX - e.clientX));
    drag.current.lastWidth = next;
    setDragWidth(next);
  };

  const onResizeEnd = () => {
    if (!drag.current) return;
    const { lastWidth } = drag.current;
    drag.current = null;
    document.body.classList.remove(RESIZING_BODY_CLASS);
    setWidth(lastWidth);
    setDragWidth(null);
  };

  // Never leave the resize cursor on the page if the dock unmounts mid-drag.
  useEffect(() => () => document.body.classList.remove(RESIZING_BODY_CLASS), []);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowLeft') setWidth(width + KEYBOARD_STEP);
    else if (e.key === 'ArrowRight') setWidth(width - KEYBOARD_STEP);
    else if (e.key === 'Home') setWidth(RIGHT_PANEL_DEFAULT_WIDTH);
    else return;
    e.preventDefault();
  };

  return (
    <div className="right-dock" style={{ '--right-panel-width': `${shownWidth}px` } as React.CSSProperties}>
      {panelOpen && (
        <div
          className={`right-dock-resizer ${dragWidth !== null ? 'is-dragging' : ''}`}
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize right panel"
          aria-valuenow={shownWidth}
          aria-valuemin={RIGHT_PANEL_MIN_WIDTH}
          aria-valuemax={RIGHT_PANEL_MAX_WIDTH}
          tabIndex={0}
          title="Drag to resize. Double-click to reset."
          onPointerDown={onResizeStart}
          onPointerMove={onResizeMove}
          onPointerUp={onResizeEnd}
          onPointerCancel={onResizeEnd}
          onDoubleClick={() => setWidth(RIGHT_PANEL_DEFAULT_WIDTH)}
          onKeyDown={onKeyDown}
        />
      )}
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
