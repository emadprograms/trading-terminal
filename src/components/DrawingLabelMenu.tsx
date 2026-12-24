import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { IChartApi, ISeriesApi } from 'lightweight-charts';
import { LEVEL_LABELS, type LevelLabel, type RayDrawing, type RectDrawing, type TickerDrawings } from '../types';
import { findDrawingAt, type DrawingHit } from '../lib/drawingHitTest';

interface DrawingLabelMenuProps {
  chartContainerRef: React.RefObject<HTMLDivElement | null>;
  chartRef: React.RefObject<IChartApi | null>;
  priceSeriesRef: React.RefObject<ISeriesApi<'Candlestick'> | null>;
  ticker: string;
  drawings: TickerDrawings;
  onUpdateDrawings: (ticker: string, type: 'rays' | 'rects', items: RayDrawing[] | RectDrawing[]) => void;
}

type OpenMenu = DrawingHit & { left: number; top: number };

/**
 * Right-click on a ray or a box opens a short list of level names (OP, CPI, CZI, MAG, Zone).
 * Picking one writes it on the drawing; "No label" takes it off. Right-click anywhere else
 * keeps the browser's own menu.
 */
export function DrawingLabelMenu({
  chartContainerRef,
  chartRef,
  priceSeriesRef,
  ticker,
  drawings,
  onUpdateDrawings,
}: DrawingLabelMenuProps) {
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const drawingsRef = useRef(drawings);
  drawingsRef.current = drawings;

  useEffect(() => {
    const container = chartContainerRef.current;
    if (!container) return;
    const onContextMenu = (e: MouseEvent) => {
      const chart = chartRef.current;
      const series = priceSeriesRef.current;
      if (!chart || !series) return;
      const rect = container.getBoundingClientRect();
      const hit = findDrawingAt(chart, series, drawingsRef.current, e.clientX - rect.left, e.clientY - rect.top);
      if (!hit) return;
      e.preventDefault();
      e.stopPropagation();
      setMenu({ ...hit, left: e.clientX, top: e.clientY });
    };
    container.addEventListener('contextmenu', onContextMenu);
    return () => container.removeEventListener('contextmenu', onContextMenu);
  }, [chartContainerRef, chartRef, priceSeriesRef]);

  // A different symbol on this chart: the open menu belonged to the old one.
  useEffect(() => { setMenu(null); }, [ticker]);

  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current?.contains(e.target as Node)) return;
      setMenu(null);
    };
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenu(null); };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [menu]);

  if (!menu) return null;
  const list = menu.kind === 'ray' ? drawings.rays : drawings.rects;
  const target = list?.[menu.index];
  if (!target) return null;

  const apply = (label: LevelLabel | undefined) => {
    const items = [...list] as (RayDrawing | RectDrawing)[];
    const { label: _old, ...rest } = items[menu.index];
    items[menu.index] = label ? { ...rest, label } : rest;
    onUpdateDrawings(ticker, menu.kind === 'ray' ? 'rays' : 'rects', items as RayDrawing[] | RectDrawing[]);
    setMenu(null);
  };

  return createPortal(
    <div
      ref={menuRef}
      className="dropdown-menu drawing-label-menu"
      role="menu"
      aria-label={menu.kind === 'ray' ? 'Label this line' : 'Label this box'}
      style={{ position: 'fixed', left: menu.left, top: menu.top, minWidth: 110 }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {LEVEL_LABELS.map((label) => (
        <div
          key={label}
          role="menuitemradio"
          aria-checked={target.label === label}
          className={`dropdown-item ${target.label === label ? 'active' : ''}`}
          onClick={() => apply(label)}
        >
          <span>{label}</span>
        </div>
      ))}
      {target.label && (
        <>
          <div className="dropdown-divider" />
          <div role="menuitem" className="dropdown-item" onClick={() => apply(undefined)}>
            <span>No label</span>
          </div>
        </>
      )}
    </div>,
    document.body,
  );
}
