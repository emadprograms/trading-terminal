import { useState, useCallback, useEffect } from 'react';
import type { AllDrawings, RayDrawing, RectDrawing, TickerDrawings } from '../types';
import { LEVEL_LABELS } from '../types';

/** Rays and boxes of every symbol, kept in the browser so they survive a reload. */
export const DRAWINGS_STORAGE_KEY = 'trading-terminal-drawings';

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isTime = (v: unknown) => isNum(v) || typeof v === 'string' || (typeof v === 'object' && v !== null);
const isPoint = (p: any) => !!p && isNum(p.price) && isTime(p.time);
const cleanLabel = (label: unknown) =>
  (LEVEL_LABELS as readonly unknown[]).includes(label) ? { label: label as RayDrawing['label'] } : {};

/** Reads saved drawings; anything malformed is dropped rather than breaking the chart. */
export function loadDrawings(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): AllDrawings {
  try {
    const raw = storage?.getItem(DRAWINGS_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const out: AllDrawings = {};
    for (const [ticker, value] of Object.entries(parsed as Record<string, any>)) {
      const rays: RayDrawing[] = Array.isArray(value?.rays)
        ? value.rays.filter(isPoint).map((r: any) => ({ price: r.price, time: r.time, ...cleanLabel(r.label) }))
        : [];
      const rects: RectDrawing[] = Array.isArray(value?.rects)
        ? value.rects
            .filter((r: any) => isPoint(r?.p1) && isPoint(r?.p2))
            .map((r: any) => ({
              p1: { price: r.p1.price, time: r.p1.time },
              p2: { price: r.p2.price, time: r.p2.time },
              ...cleanLabel(r.label),
            }))
        : [];
      if (rays.length > 0 || rects.length > 0) out[ticker] = { rays, rects };
    }
    return out;
  } catch {
    return {};
  }
}

/** Saves drawings; symbols with nothing drawn are left out. */
export function saveDrawings(drawings: AllDrawings, storage: Pick<Storage, 'setItem'> | undefined = globalThis.localStorage) {
  try {
    const kept: AllDrawings = {};
    for (const [ticker, d] of Object.entries(drawings)) {
      if ((d.rays?.length ?? 0) > 0 || (d.rects?.length ?? 0) > 0) kept[ticker] = d as TickerDrawings;
    }
    storage?.setItem(DRAWINGS_STORAGE_KEY, JSON.stringify(kept));
  } catch {
    // Storage full or blocked: drawings still work for this session.
  }
}

export function useDrawings() {
  const [drawings, setDrawings] = useState<AllDrawings>(() => loadDrawings());

  // Save on every change (skipped on the first render: nothing changed yet).
  const [loaded] = useState(drawings);
  useEffect(() => {
    if (drawings !== loaded) saveDrawings(drawings);
  }, [drawings, loaded]);

  const handleUpdateDrawings = useCallback((ticker: string, type: 'rays' | 'rects', items: any[]) => {
    setDrawings(prev => {
      const currentTickerDrawings = prev[ticker] || { rays: [], rects: [] };

      // Basic shallow comparison to avoid unnecessary state updates
      if (currentTickerDrawings[type] === items) return prev;

      return {
        ...prev,
        [ticker]: {
          ...currentTickerDrawings,
          [type]: items
        }
      };
    });
  }, []);

  return {
    drawings,
    handleUpdateDrawings
  };
}
