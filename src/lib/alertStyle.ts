import type React from 'react';
import { BASE_CHART_OPTIONS } from './chartTheme';

/**
 * Shared look of price alerts on the chart: the alert line, the '+' tab that
 * creates one and the bell tab that marks (and deletes) one.
 *
 * A dull, darker orange so alerts don't pop out over the candles.
 */
export const ALERT_COLOR = '#b06d2a';
/** Icons on the tabs. */
export const ALERT_ICON_COLOR = '#0b0f17';
/**
 * Alert lines: 2px with long dashes (lightweight-charts LineStyle 3 =
 * LargeDashed: dashes and gaps 6x the line width, so 12px). At 1px, the plain
 * Dashed style (2x the width) read as a thin dotted line.
 */
/**
 * Alert lines are the same orange at half opacity, so the candles show through.
 * The line's price label on the axis stays solid ALERT_COLOR.
 */
export const ALERT_LINE_OPACITY = 0.5;
export const ALERT_LINE_COLOR = 'rgba(176, 109, 42, 0.5)';
export const ALERT_LINE_WIDTH = 2;
export const ALERT_LINE_STYLE = 3;

/**
 * Both tabs share one size and shape: a half circle on the chart side and a
 * flat end against the price axis. Their height and top follow the price axis
 * label exactly (see priceLabelBox); TAB_HEIGHT is only the first paint.
 */
export const TAB_HEIGHT = 16;
export const TAB_WIDTH = 22;

/**
 * Where lightweight-charts (v4) draws a price axis label centred on `y`, in
 * CSS pixels. It rounds the label to whole device pixels and keeps its height
 * the same parity as the 1px tick, so the box depends on the screen's pixel
 * ratio: 17px tall at 1x and 16px at 2x for the chart's 11px font. Mirrors
 * PriceAxisViewRenderer's geometry so the tabs line up with the label.
 */
export const priceLabelBox = (
  y: number,
  pixelRatio: number = (typeof window !== 'undefined' && window.devicePixelRatio) || 1,
  fontSize: number = BASE_CHART_OPTIONS.layout.fontSize,
): { top: number; height: number } => {
  const padding = (2.5 / 12) * fontSize;
  const tick = Math.max(1, Math.floor(pixelRatio));
  let height = Math.round((fontSize + 2 * padding) * pixelRatio);
  if (height % 2 !== tick % 2) height += 1;
  const mid = Math.round(y * pixelRatio) - Math.floor(pixelRatio * 0.5);
  const top = Math.floor(mid + tick / 2 - height / 2);
  return { top: top / pixelRatio, height: height / pixelRatio };
};

/** Background of the crosshair's price label on the axis (see chartTheme). */
export const crosshairLabelColor = (theme?: string): string => (theme === 'light' ? '#334155' : '#1e293b');

/**
 * Tab style. `edgeColor` outlines the rounded side and the top and bottom; the
 * flat end has no border, so the tab runs straight into the axis label.
 */
export const alertTabStyle = (edgeColor: string = ALERT_COLOR): React.CSSProperties => ({
  boxSizing: 'border-box',
  width: `${TAB_WIDTH}px`,
  height: `${TAB_HEIGHT}px`,
  padding: 0,
  backgroundColor: ALERT_COLOR,
  color: ALERT_ICON_COLOR,
  borderStyle: 'solid',
  borderColor: edgeColor,
  borderWidth: '1px 0 1px 1px', // no border on the flat end against the axis
  // A half circle on the left at any height (CSS scales the radii down to fit).
  borderRadius: '9999px 0 0 9999px',
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
});
