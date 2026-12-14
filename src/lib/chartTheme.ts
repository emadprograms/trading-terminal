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

/** Candle and volume colours (dark theme). Volume is see-through so it sits behind the candles. */
export const CANDLE_UP = '#22ab94';
export const CANDLE_DOWN = '#f23645';
export const VOLUME_UP = 'rgba(34, 171, 148, 0.32)';
export const VOLUME_DOWN = 'rgba(242, 54, 69, 0.32)';
const LIGHT_VOLUME_UP = 'rgba(0, 0, 0, 0.15)';
const LIGHT_VOLUME_DOWN = 'rgba(0, 0, 0, 0.5)';

/** Every colour an up volume bar has ever had, so a theme switch can tell up from down. */
const UP_VOLUME_COLORS = new Set([VOLUME_UP, LIGHT_VOLUME_UP, '#26a69a', '#999999']);

export function volumeColor(isUp: boolean, theme: string | undefined): string {
  if (theme === 'light') return isUp ? LIGHT_VOLUME_UP : LIGHT_VOLUME_DOWN;
  return isUp ? VOLUME_UP : VOLUME_DOWN;
}

export function isUpVolumeColor(color: string | undefined): boolean {
  return color !== undefined && UP_VOLUME_COLORS.has(color);
}

export const DARK_CANDLE_OPTIONS = {
  upColor: CANDLE_UP,
  downColor: CANDLE_DOWN,
  borderVisible: false,
  borderColor: 'transparent',
  borderUpColor: 'transparent',
  borderDownColor: 'transparent',
  wickUpColor: CANDLE_UP,
  wickDownColor: CANDLE_DOWN,
} as const;

/** Faint symbol and timeframe behind the candles, like TradingView's watermark. */
export function watermarkOptions(ticker: string, timeframe: string, theme: string | undefined) {
  return {
    watermark: {
      visible: true,
      text: `${ticker} · ${timeframe.replace('min', 'm')}`,
      fontSize: 44,
      fontFamily: CHART_FONT,
      fontStyle: '600',
      color: theme === 'light' ? 'rgba(0, 0, 0, 0.07)' : 'rgba(255, 255, 255, 0.04)',
      horzAlign: 'center',
      vertAlign: 'center',
    },
  } as const;
}
