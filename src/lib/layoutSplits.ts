/**
 * Sizes of the chart panes in multi-chart layouts, and the dividers that change them.
 *
 * Two kinds of layout:
 * - Strip layouts (2v, 2h, 3v, 3h): one row or one column of charts. Each chart has a size in
 *   percent; a divider between two charts moves the share between those two.
 * - Grid layouts (3, 3b, 3l, 3r, 4): a 2 x 2 grid. One column split and one row split, each a
 *   percent; a vertical divider moves the column split, a horizontal one moves the row split.
 */

/** Smallest share a chart can be dragged down to, in percent. */
export const MIN_PANE_PERCENT = 10;

export const STRIP_LAYOUTS: Record<string, number> = { '2v': 2, '2h': 2, '3v': 3, '3h': 3 };
export const GRID_LAYOUTS = ['3', '3b', '3l', '3r', '4'] as const;

export const isStripLayout = (layout: string) => layout in STRIP_LAYOUTS;
export const isGridLayout = (layout: string) => (GRID_LAYOUTS as readonly string[]).includes(layout);

export interface GridSplit {
  /** Width of the left column, in percent. */
  col: number;
  /** Height of the top row, in percent. */
  row: number;
}

export const DEFAULT_GRID_SPLIT: GridSplit = { col: 50, row: 50 };

export const defaultStripSizes = (layout: string): number[] => {
  const n = STRIP_LAYOUTS[layout] ?? 1;
  return Array.from({ length: n }, () => 100 / n);
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** A split point between two panes, kept so neither pane goes under MIN_PANE_PERCENT. */
export const clampSplit = (percent: number) => clamp(percent, MIN_PANE_PERCENT, 100 - MIN_PANE_PERCENT);

/**
 * Moves the divider after pane `index` to `percent` (measured from the start of the strip).
 * Only the two panes beside the divider change; each keeps at least MIN_PANE_PERCENT.
 */
export const resizeStrip = (sizes: number[], index: number, percent: number): number[] => {
  if (index < 0 || index + 1 >= sizes.length || !Number.isFinite(percent)) return sizes;
  const next = [...sizes];
  const combined = next[index] + next[index + 1];
  let start = 0;
  for (let i = 0; i < index; i++) start += next[i];
  const a = clamp(percent - start, MIN_PANE_PERCENT, combined - MIN_PANE_PERCENT);
  next[index] = a;
  next[index + 1] = combined - a;
  return next;
};

/**
 * Where each grid layout draws its dividers. A vertical divider (moves the column split) runs
 * down the whole height, or only above ("before") or below ("after") the row split. A
 * horizontal divider (moves the row split) runs across the whole width, or only left
 * ("before") or right ("after") of the column split.
 */
export type GutterSpan = 'full' | 'before' | 'after';
export const GRID_GUTTERS: Record<string, { col: GutterSpan; row: GutterSpan }> = {
  '3': { col: 'before', row: 'full' }, // a b / c c
  '3b': { col: 'after', row: 'full' }, // a a / b c
  '3l': { col: 'full', row: 'after' }, // a b / a c
  '3r': { col: 'full', row: 'before' }, // a c / b c
  '4': { col: 'full', row: 'full' },
};

/** Must match .workspace padding and gap in index.css. */
export const WORKSPACE_PADDING_PX = 2;
export const WORKSPACE_GAP_PX = 2;
const EDGE_PX = WORKSPACE_PADDING_PX + WORKSPACE_GAP_PX / 2; // 3px
const INSET_PX = 2 * WORKSPACE_PADDING_PX + WORKSPACE_GAP_PX; // 6px

/** CSS position of the line between the two grid tracks, for a split of `percent`. */
export const gridBoundaryCss = (percent: number) =>
  `calc(${EDGE_PX}px + (100% - ${INSET_PX}px) * ${percent / 100})`;

/** The split, in percent, that puts the grid boundary at `offsetPx` into a workspace of `sizePx`. */
export const gridSplitFromOffset = (offsetPx: number, sizePx: number) => {
  const tracks = sizePx - INSET_PX;
  if (tracks <= 0) return 50;
  return clampSplit(((offsetPx - EDGE_PX) / tracks) * 100);
};

/** Column and row templates for a grid layout. */
export const gridTemplate = (split: GridSplit) => ({
  gridTemplateColumns: `minmax(0, ${split.col}fr) minmax(0, ${100 - split.col}fr)`,
  gridTemplateRows: `minmax(0, ${split.row}fr) minmax(0, ${100 - split.row}fr)`,
});
