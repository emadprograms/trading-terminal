import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, act, renderHook } from '@testing-library/react';
import { DRAWINGS_STORAGE_KEY, loadDrawings, saveDrawings, useDrawings } from '../../src/hooks/useDrawings';
import { findDrawingAt } from '../../src/lib/drawingHitTest';
import { DrawingLabelMenu } from '../../src/components/DrawingLabelMenu';
import { HorizontalRayPlugin } from '../../src/lib/HorizontalRayPlugin';
import { RectanglePlugin } from '../../src/lib/RectanglePlugin';
import { makeBars, makeEnv, T0, BAR, xOfBar } from '../helpers/primitive-env';
import type { TickerDrawings } from '../../src/types';

/** Mock chart whose price axis maps 200 -> y 0 and 100 -> y 400 (150 sits at y 200). */
function env() {
  const e = makeEnv(makeBars(20));
  e.series.coordinateToPrice = (y: number) => 200 - (y / 400) * 100;
  return e;
}

describe('saved drawings', () => {
  beforeEach(() => localStorage.clear());

  it('saves rays and boxes with their labels and reads them back', () => {
    const drawings = {
      AAPL: {
        rays: [{ price: 150, time: T0 as any, label: 'OP' as const }],
        rects: [{ p1: { price: 140, time: T0 as any }, p2: { price: 145, time: (T0 + BAR) as any }, label: 'Zone' as const }],
      },
      EMPTY: { rays: [], rects: [] },
    };
    saveDrawings(drawings);
    const back = loadDrawings();
    expect(back).toEqual({ AAPL: drawings.AAPL });
  });

  it('drops malformed entries and unknown labels instead of failing', () => {
    localStorage.setItem(DRAWINGS_STORAGE_KEY, JSON.stringify({
      AAPL: { rays: [{ price: 'x', time: 1 }, { price: 151, time: 5, label: 'BOGUS' }], rects: [{ p1: null }] },
    }));
    expect(loadDrawings()).toEqual({ AAPL: { rays: [{ price: 151, time: 5 }], rects: [] } });
    localStorage.setItem(DRAWINGS_STORAGE_KEY, '{not json');
    expect(loadDrawings()).toEqual({});
  });

  it('useDrawings starts from what was saved and saves each change', () => {
    saveDrawings({ MSFT: { rays: [{ price: 400, time: T0 as any }], rects: [] } });
    const { result } = renderHook(() => useDrawings());
    expect(result.current.drawings.MSFT.rays).toHaveLength(1);

    act(() => result.current.handleUpdateDrawings('MSFT', 'rays', [
      { price: 400, time: T0, label: 'CPI' }, { price: 410, time: T0 },
    ]));
    const saved = JSON.parse(localStorage.getItem(DRAWINGS_STORAGE_KEY)!);
    expect(saved.MSFT.rays).toEqual([{ price: 400, time: T0, label: 'CPI' }, { price: 410, time: T0 }]);
  });
});

describe('findDrawingAt', () => {
  const drawings: TickerDrawings = {
    rays: [{ price: 150, time: T0 as any }],
    rects: [{ p1: { price: 120, time: (T0 + 2 * BAR) as any }, p2: { price: 110, time: (T0 + 6 * BAR) as any } }],
  };

  it('finds a ray within 10px of its line, right of its start', () => {
    const { chart, series } = env();
    expect(findDrawingAt(chart, series, drawings, 300, 205)).toEqual({ kind: 'ray', index: 0 });
    expect(findDrawingAt(chart, series, drawings, 300, 230)).toBeNull();
  });

  it('finds a box when the point is inside it', () => {
    const { chart, series } = env();
    // 115 -> y 340; x between bars 2 and 6
    expect(findDrawingAt(chart, series, drawings, xOfBar(4), 340)).toEqual({ kind: 'rect', index: 0 });
    expect(findDrawingAt(chart, series, drawings, xOfBar(12), 340)).toBeNull();
  });
});

describe('DrawingLabelMenu', () => {
  function setup(drawings: TickerDrawings) {
    const { chart, series } = env();
    const container = document.createElement('div');
    document.body.appendChild(container);
    container.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 400, width: 800, height: 400, x: 0, y: 0, toJSON: () => ({}) });
    const onUpdate = vi.fn();
    const utils = render(
      <DrawingLabelMenu
        chartContainerRef={{ current: container }}
        chartRef={{ current: chart }}
        priceSeriesRef={{ current: series }}
        ticker="AAPL"
        drawings={drawings}
        onUpdateDrawings={onUpdate}
      />,
    );
    return { ...utils, container, onUpdate };
  }

  it('right-click on a ray offers the five level names and writes the one picked', () => {
    const { container, onUpdate } = setup({ rays: [{ price: 150, time: T0 as any }], rects: [] });
    fireEvent.contextMenu(container, { clientX: 300, clientY: 200 });
    const menu = screen.getByRole('menu', { name: 'Label this line' });
    expect([...menu.querySelectorAll('[role=menuitemradio]')].map(n => n.textContent)).toEqual(['OP', 'CPI', 'CZI', 'MAG', 'Zone']);
    fireEvent.click(screen.getByText('MAG'));
    expect(onUpdate).toHaveBeenCalledWith('AAPL', 'rays', [{ price: 150, time: T0, label: 'MAG' }]);
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('a labelled box offers "No label", which takes the label off', () => {
    const rect = { p1: { price: 120, time: (T0 + 2 * BAR) as any }, p2: { price: 110, time: (T0 + 6 * BAR) as any }, label: 'Zone' as const };
    const { container, onUpdate } = setup({ rays: [], rects: [rect] });
    fireEvent.contextMenu(container, { clientX: xOfBar(4), clientY: 340 });
    expect(screen.getByRole('menuitemradio', { name: 'Zone' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByText('No label'));
    expect(onUpdate).toHaveBeenCalledWith('AAPL', 'rects', [{ p1: rect.p1, p2: rect.p2 }]);
  });

  it('right-click away from any drawing keeps the browser menu', () => {
    const { container } = setup({ rays: [{ price: 150, time: T0 as any }], rects: [] });
    const ev = new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 300, clientY: 380 });
    container.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(false);
    expect(screen.queryByRole('menu')).toBeNull();
  });
});

describe('labels are passed to the drawing plugins', () => {
  it('ray and box view data carry the label', () => {
    const { chart, series } = makeEnv(makeBars(20));
    const ray = new HorizontalRayPlugin();
    ray.attached({ chart, series, requestUpdate: vi.fn() } as any);
    ray.setRays([{ price: 151, time: T0 as any, label: 'OP' }]);
    expect(ray._getViewData()!.rays[0].label).toBe('OP');

    const box = new RectanglePlugin();
    box.attached({ chart, series, requestUpdate: vi.fn() } as any);
    box.setRects([{ p1: { price: 150, time: T0 as any }, p2: { price: 152, time: (T0 + BAR) as any }, label: 'Zone' }]);
    expect(box._getViewData()!.rects[0].label).toBe('Zone');
  });
});
