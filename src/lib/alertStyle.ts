import type React from 'react';

/**
 * Shared look of price alerts on the chart: the alert line, the '+' tab that
 * creates one and the bell tab that marks (and deletes) one.
 *
 * A dull, darker orange so alerts don't pop out over the candles.
 */
export const ALERT_COLOR = '#b06d2a';
/** Icons on the tabs. */
export const ALERT_ICON_COLOR = '#0b0f17';
/** Alert lines: thin and dashed (lightweight-charts LineStyle 2 = Dashed). */
export const ALERT_LINE_WIDTH = 1;
export const ALERT_LINE_STYLE = 2;

/**
 * Both tabs share one size and shape: a half circle on the chart side and a
 * flat end against the price axis. 16px tall, the height of the price axis
 * label (11px font plus its padding), so the tab lines up with that label.
 */
export const TAB_HEIGHT = 16;
export const TAB_WIDTH = 22;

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
  borderRadius: `${TAB_HEIGHT / 2}px 0 0 ${TAB_HEIGHT / 2}px`,
  display: 'flex',
  alignItems: 'center',
  justifyContent: 'center',
});
