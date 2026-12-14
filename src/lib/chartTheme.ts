/**
 * Shared look of the price chart, so the first paint (useChartInit) and a theme
 * switch (useChartLifecycle) draw the same chart.
 *
 * Line styles are written as numbers (lightweight-charts' LineStyle enum) because
 * several tests mock the library without its enums. 2 = Dashed.
 */
const DASHED = 2;

export const CHART_FONT = "'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif";

/** Theme-independent options. */
export const BASE_CHART_OPTIONS = {
  layout: {
    fontFamily: CHART_FONT,
    fontSize: 11,
  },
  rightPriceScale: {
    borderVisible: false,
  },
  timeScale: {
    borderVisible: false,
  },
} as const;

export const DARK_CHART_OPTIONS = {
  layout: { background: { color: 'transparent' }, textColor: '#8b95a7' },
  grid: {
    // Only faint horizontal levels: vertical lines add noise without helping read price.
    vertLines: { visible: false, color: 'rgba(255, 255, 255, 0.03)' },
    horzLines: { visible: true, color: 'rgba(255, 255, 255, 0.04)' },
  },
  crosshair: {
    vertLine: { color: 'rgba(148, 163, 184, 0.45)', width: 1, style: DASHED, labelBackgroundColor: '#1e293b' },
    horzLine: { color: 'rgba(148, 163, 184, 0.45)', width: 1, style: DASHED, labelBackgroundColor: '#1e293b' },
  },
  timeScale: { borderColor: 'rgba(255, 255, 255, 0.06)' },
} as const;

export const LIGHT_CHART_OPTIONS = {
  layout: { background: { color: '#cccccc' }, textColor: '#1f2937' },
  grid: {
    vertLines: { visible: false, color: 'rgba(0, 0, 0, 0.04)' },
    horzLines: { visible: true, color: 'rgba(0, 0, 0, 0.06)' },
  },
  crosshair: {
    vertLine: { color: 'rgba(0, 0, 0, 0.4)', width: 1, style: DASHED, labelBackgroundColor: '#334155' },
    horzLine: { color: 'rgba(0, 0, 0, 0.4)', width: 1, style: DASHED, labelBackgroundColor: '#334155' },
  },
  timeScale: { borderColor: '#a3a3a3' },
} as const;
