import React from 'react';
import ChartUnit from './ChartUnit';
import ErrorBoundary from './ErrorBoundary';
import type { Timeframe, AllDrawings, GroupColor } from '../types';
import type { GutterMode } from '../hooks/useWorkspace';
import {
  DEFAULT_GRID_SPLIT,
  GRID_GUTTERS,
  defaultStripSizes,
  gridBoundaryCss,
  gridTemplate,
  isGridLayout,
  isStripLayout,
  type GridSplit,
} from '../lib/layoutSplits';

interface ChartWorkspaceProps {
  layoutMode: string;
  maximizedId: number | null;
  panelSizes: Record<string, number[]>;
  gridSplits?: Record<string, GridSplit>;
  activeGutter: string | null;
  tickers: string[];
  sessionTicker: string;
  drawings: AllDrawings;
  chartGroups: Record<string, GroupColor>;
  groupTickers: Record<string, string>;
  workspaceRef: React.RefObject<HTMLElement | null>;
  selectedChartId: number;
  onSelectChart: (id: number) => void;
  onToggleMaximize: (id: number) => void;
  onUpdateDrawings: (ticker: string, type: 'rays' | 'rects', items: any[]) => void;
  onTickerChange: (chartId: number, newTicker: string) => void;
  onTimeframeChange: (chartId: number, tf: Timeframe) => void;
  onGroupChange: (chartId: number, newGroup: GroupColor) => void;
  onPointerDown: (mode: GutterMode, index: number, e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerMove: (e: React.PointerEvent<HTMLDivElement>) => void;
  onPointerEnd: () => void;
}

export const ChartWorkspace: React.FC<ChartWorkspaceProps> = ({
  layoutMode,
  maximizedId,
  panelSizes,
  gridSplits = {},
  activeGutter,
  tickers,
  sessionTicker,
  drawings,
  chartGroups,
  groupTickers,
  workspaceRef,
  selectedChartId,
  onSelectChart,
  onToggleMaximize,
  onUpdateDrawings,
  onTickerChange,
  onTimeframeChange,
  onGroupChange,
  onPointerDown,
  onPointerMove,
  onPointerEnd
}) => {
  const gridCount = layoutMode === '1' ? 1 : (layoutMode.startsWith('2') ? 2 : (layoutMode.startsWith('3') ? 3 : 4));
              
  const charts = Array.from({ length: gridCount }).map((_, i) => {
    let initialTicker = sessionTicker;
    let initialTf: Timeframe = '5min';
    let initialEth = false;

    if (gridCount === 2) {
      if (i === 0) { initialTf = '5min'; initialEth = true; }
      else if (i === 1) { initialTf = '1D'; }
    } else if (gridCount === 3) {
      if (i === 0) { initialTf = '5min'; }
      else if (i === 1) { initialTf = '1H'; }
      else if (i === 2) { initialTf = '1D'; }
    } else if (gridCount === 4) {
      if (i === 0) { initialTf = '5min'; }
      else if (i === 1) { initialTf = '1H'; }
      else if (i === 2) { initialTf = '1D'; }
      else if (i === 3) { 
        initialTicker = tickers.includes('SPY') ? 'SPY' : sessionTicker;
        initialTf = '5min';
      }
    }

    const sizes = panelSizes[layoutMode] || defaultStripSizes(layoutMode);
    const style: React.CSSProperties = {};
    
    const effectiveMaximizedId = (maximizedId !== null && maximizedId < gridCount) ? maximizedId : null;

    if (effectiveMaximizedId === i) {
      style.position = 'absolute';
      style.top = '0';
      style.left = '0';
      style.width = '100%';
      style.height = '100%';
      style.zIndex = 9999;
    } else if (effectiveMaximizedId === null) {
      if (isStripLayout(layoutMode)) {
        // Grow in proportion to its share, so the shares fill what the dividers leave.
        const size = sizes[i] !== undefined ? sizes[i] : (100 / gridCount);
        style.flex = `${size} 1 0px`;
        if (layoutMode.endsWith('v')) style.minWidth = 0;
        else style.minHeight = 0;
      }
    } else {
      style.display = 'none';
    }

    return (
      <ErrorBoundary key={`${layoutMode}-${i}`}>
        <ChartUnit 
          id={i} 
          isSelected={selectedChartId === i}
          dimTrades={gridCount > 1 && effectiveMaximizedId === null && selectedChartId < gridCount && selectedChartId !== i}
          onSelect={() => onSelectChart(i)}
          initialTicker={initialTicker}
          initialTf={initialTf}
          initialEth={initialEth}
          isMaximized={maximizedId === i}
          onToggleMaximize={() => onToggleMaximize(i)}
          allDrawings={drawings}
          onUpdateDrawings={onUpdateDrawings}
          onTimeframeChange={onTimeframeChange}
          groupColor={chartGroups[i.toString()] || 'none'}
          groupTicker={groupTickers[chartGroups[i.toString()] || 'none']}
          onGroupChange={(newGroup) => onGroupChange(i, newGroup)}
          onTickerChange={(newTicker) => onTickerChange(i, newTicker)}
          style={style}
        />
      </ErrorBoundary>
    );
  });

  const showDividers = maximizedId === null;
  const gutterHandlers = (mode: GutterMode, index: number) => ({
    onPointerDown: (e: React.PointerEvent<HTMLDivElement>) => onPointerDown(mode, index, e),
    onPointerMove,
    onPointerUp: onPointerEnd,
    onPointerCancel: onPointerEnd,
    onLostPointerCapture: onPointerEnd,
  });
  const isActive = (mode: GutterMode, index: number) => activeGutter === `${mode}-${index}`;

  // Strip layouts: a divider between each pair of charts, in the flow.
  if (isStripLayout(layoutMode)) {
    const gutterMode: GutterMode = layoutMode.endsWith('v') ? 'v' : 'h';
    const res: React.ReactNode[] = [];
    charts.forEach((chart, idx) => {
      res.push(chart);
      if (showDividers && idx < charts.length - 1) {
        res.push(
          <div
            key={`g-${idx}`}
            data-testid={`gutter-${gutterMode}-${idx}`}
            role="separator"
            aria-orientation={gutterMode === 'v' ? 'vertical' : 'horizontal'}
            aria-label="Resize charts"
            className={`gutter gutter-${gutterMode} ${isActive(gutterMode, idx) ? 'active' : ''}`}
            {...gutterHandlers(gutterMode, idx)}
          >
            <div className="gutter-line" />
          </div>
        );
      }
    });
    return (
      <main className={`workspace grid-${layoutMode}`} ref={workspaceRef}>
        {res}
      </main>
    );
  }

  // Grid layouts: the grid tracks follow the splits, and the dividers float over the gaps
  // (after the charts, so the charts keep their grid areas).
  if (isGridLayout(layoutMode)) {
    const split = gridSplits[layoutMode] ?? DEFAULT_GRID_SPLIT;
    const spans = GRID_GUTTERS[layoutMode];
    const colLine = gridBoundaryCss(split.col);
    const rowLine = gridBoundaryCss(split.row);
    // A vertical divider at the column line, running down all rows or only above/below the row line.
    const colStyle: React.CSSProperties = {
      left: colLine,
      top: spans.col === 'after' ? rowLine : 0,
      ...(spans.col === 'before' ? { height: rowLine } : { bottom: 0 }),
    };
    // A horizontal divider at the row line, running across all columns or only left/right of the column line.
    const rowStyle: React.CSSProperties = {
      top: rowLine,
      left: spans.row === 'after' ? colLine : 0,
      ...(spans.row === 'before' ? { width: colLine } : { right: 0 }),
    };

    return (
      <main
        className={`workspace grid-${layoutMode}`}
        ref={workspaceRef}
        style={gridTemplate(split)}
      >
        {charts}
        {showDividers && (
          <>
            <div
              key="g-col"
              data-testid="gutter-col"
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize charts"
              className={`gutter gutter-v gutter-overlay ${isActive('col', 0) ? 'active' : ''}`}
              style={colStyle}
              {...gutterHandlers('col', 0)}
            >
              <div className="gutter-line" />
            </div>
            <div
              key="g-row"
              data-testid="gutter-row"
              role="separator"
              aria-orientation="horizontal"
              aria-label="Resize charts"
              className={`gutter gutter-h gutter-overlay ${isActive('row', 0) ? 'active' : ''}`}
              style={rowStyle}
              {...gutterHandlers('row', 0)}
            >
              <div className="gutter-line" />
            </div>
          </>
        )}
      </main>
    );
  }

  return (
    <main className={`workspace grid-${layoutMode}`} ref={workspaceRef}>
      {charts}
    </main>
  );
};
