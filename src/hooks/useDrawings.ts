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

/** Anything malformed is dropped rather than breaking the chart. */
export function parseDrawings(parsed: unknown): AllDrawings {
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
}

/** Reads saved drawings from this browser. */
export function loadDrawings(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): AllDrawings {
  try {
    const raw = storage?.getItem(DRAWINGS_STORAGE_KEY);
    return raw ? parseDrawings(JSON.parse(raw)) : {};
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
    saveListeners.forEach((listener) => listener());
  } catch {
    // Storage full or blocked: drawings still work for this session.
  }
}

type DrawingsListener = (drawings: AllDrawings) => void;
const saveListeners = new Set<() => void>();
const pageListeners = new Set<DrawingsListener>();

/** Called after drawings were saved in this browser. Returns a function that stops it. */
export function onDrawingsSaved(listener: () => void): () => void {
  saveListeners.add(listener);
  return () => saveListeners.delete(listener);
}

/** Take over drawings saved on the Mac: saved in this browser and shown on the open charts. */
export function applySavedDrawings(value: unknown): void {
  try {
    globalThis.localStorage?.setItem(DRAWINGS_STORAGE_KEY, JSON.stringify(value ?? {}));
  } catch {
    // Storage full or blocked: the open charts below still get them.
  }
  const clean = parseDrawings(value);
  pageListeners.forEach((listener) => listener(clean));
}

export function useDrawings() {
  const [drawings, setDrawings] = useState<AllDrawings>(() => loadDrawings());

  // Save on every change (skipped on the first render: nothing changed yet).
  const [loaded] = useState(drawings);
  useEffect(() => {
    if (drawings !== loaded) saveDrawings(drawings);
  }, [drawings, loaded]);

  useEffect(() => {
    pageListeners.add(setDrawings);
    return () => { pageListeners.delete(setDrawings); };
  }, []);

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
