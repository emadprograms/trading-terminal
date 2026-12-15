import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import type { GroupColor, Timeframe } from '../types';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import {
  STRIP_LAYOUTS,
  DEFAULT_GRID_SPLIT,
  defaultStripSizes,
  resizeStrip,
  gridSplitFromOffset,
  type GridSplit,
} from '../lib/layoutSplits';

/** Which divider is being dragged: 'v'/'h' between panes of a strip layout, 'col'/'row' in a grid layout. */
export type GutterMode = 'v' | 'h' | 'col' | 'row';
export const gutterKey = (mode: GutterMode, index: number) => `${mode}-${index}`;

const TF_MINUTES: Record<string, number> = { '1min': 1, '5min': 5, '15min': 15, '30min': 30, '1H': 60, '1D': 1440 };

export function useWorkspace() {
  const [layoutMode, setLayoutMode] = useState('2v');
  const [maximizedId, setMaximizedId] = useState<number | null>(null);
  const [activeGutter, setActiveGutter] = useState<string | null>(null);
  const [chartTimeframes, setChartTimeframes] = useState<Record<number, Timeframe>>({}); 
  
  // Strip layouts (2v, 2h, 3v, 3h): one size per chart, in percent.
  const [panelSizes, setPanelSizes] = useState<Record<string, number[]>>(() =>
    Object.fromEntries(Object.keys(STRIP_LAYOUTS).map((id) => [id, defaultStripSizes(id)])),
  );
  // Grid layouts (3, 3b, 3l, 3r, 4): one column split and one row split, in percent.
  const [gridSplits, setGridSplits] = useState<Record<string, GridSplit>>({});

  // Use Workspace Store for these
  const chartGroups = useWorkspaceStore((state) => state.groups);
  const groupTickers = useWorkspaceStore((state) => state.groupTickers);
  const setGroup = useWorkspaceStore((state) => state.setGroup);
  const setGroupTicker = useWorkspaceStore((state) => state.setGroupTicker);
  const setTicker = useWorkspaceStore((state) => state.setTicker);
  const selectedChartId = useWorkspaceStore((state) => {
    const sid = state.selectedId;
    return sid ? parseInt(sid, 10) : 0;
  });
  const setSelectedChartId = (id: number) => useWorkspaceStore.getState().setSelectedId(id.toString());

  const dragInfo = useRef<{ active: boolean; mode: GutterMode | null; index: number | null }>({ active: false, mode: null, index: null });
  const workspaceRef = useRef<HTMLElement | null>(null);

  const handlePointerDown = useCallback((mode: GutterMode, index: number, e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // No active pointer with that id (for example a synthetic event): dragging still works
      // while the pointer stays over the divider.
    }
    dragInfo.current = { active: true, mode, index };
    setActiveGutter(gutterKey(mode, index));
  }, []);

  const handlePointerMove = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragInfo.current.active || !workspaceRef.current) return;
    
    const rect = workspaceRef.current.getBoundingClientRect();
    const { mode, index } = dragInfo.current;
    if (index === null || mode === null) return;

    if (mode === 'col' || mode === 'row') {
      const split = mode === 'col'
        ? gridSplitFromOffset(e.clientX - rect.left, rect.width)
        : gridSplitFromOffset(e.clientY - rect.top, rect.height);
      setGridSplits(prev => {
        const current = prev[layoutMode] ?? DEFAULT_GRID_SPLIT;
        return { ...prev, [layoutMode]: { ...current, [mode]: split } };
      });
      return;
    }

    const size = mode === 'v' ? rect.width : rect.height;
    if (size <= 0) return;
    const percent = mode === 'v'
      ? ((e.clientX - rect.left) / size) * 100
      : ((e.clientY - rect.top) / size) * 100;
    
    setPanelSizes(prev => {
      const current = prev[layoutMode] ?? defaultStripSizes(layoutMode);
      const next = resizeStrip(current, index, percent);
      return next === current ? prev : { ...prev, [layoutMode]: next };
    });
  }, [layoutMode]);

  const handlePointerEnd = useCallback(() => {
    dragInfo.current.active = false;
    setActiveGutter(null);
  }, []);

  const handleTickerChange = useCallback((chartId: number, newTicker: string) => {
    setTicker(chartId.toString(), newTicker);
  }, [setTicker]);

  const handleGroupChange = useCallback((chartId: number, newGroup: GroupColor) => {
    setGroup(chartId.toString(), newGroup);
  }, [setGroup]);

  const handleTimeframeChange = useCallback((chartId: number, tf: Timeframe) => {
    setChartTimeframes(prev => ({
      ...prev,
      [chartId]: tf
    }));
  }, []);

  const toggleMaximize = useCallback((id: number) => {
    setMaximizedId(prev => prev === id ? null : id);
    setSelectedChartId(id);
  }, [setSelectedChartId]);

  const handleSelectChart = useCallback((id: number) => {
    setSelectedChartId(id);
  }, [setSelectedChartId]);

  return {
    layoutMode,
    setLayoutMode,
    maximizedId,
    toggleMaximize,
    panelSizes,
    gridSplits,
    activeGutter,
    groupTickers,
    chartGroups,
    selectedChartId,
    workspaceRef,
    handlePointerDown,
    handlePointerMove,
    handlePointerEnd,
    handleTickerChange,
    handleGroupChange,
    handleTimeframeChange,
    handleSelectChart
  };
}
