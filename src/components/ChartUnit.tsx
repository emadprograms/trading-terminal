import React, { useRef } from 'react';
import { useChartData } from '../hooks/useChartData';
import { useChartLifecycle } from '../hooks/useChartLifecycle';
import { useKeyboardShortcuts } from '../hooks/useKeyboardShortcuts';
import { useTradeManager } from '../hooks/useTradeManager';
import { ChartHeader } from './ChartHeader';
import { ChartCanvas } from './ChartCanvas';
import { TradeControls } from './TradeControls';
import { DrawingStatus } from './DrawingStatus';
import { DrawingLabelMenu } from './DrawingLabelMenu';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import type { ChartUnitProps, TickerDrawings } from '../types';
import type { IChartApi, ISeriesApi } from 'lightweight-charts';
import { parseInput } from '../lib/parsing';
import { useTradeStore } from '../store/useTradeStore';
import { useWatchlistStore } from '../store/useWatchlistStore';
import { StitchingErrorBanner } from './StitchingErrorBanner';
import { useChartAlerts } from '../hooks/chart/useChartAlerts';
import { timeframeLabel, useAlertStore } from '../store/useAlertStore';
import { useAtr, useVwap } from '../store/useIndicatorBarsStore';
import { usePricePrecision } from '../hooks/usePricePrecision';
import { useSettingsStore } from '../store/useSettingsStore';
import { usePriorDay } from '../store/usePriorDayStore';
import { usePriorDayLines } from '../hooks/chart/usePriorDayLines';
import { useChartIndicators, useIndicatorChoices } from '../hooks/chart/useChartIndicators';

/** Shared fallback: a fresh object per render would look like changed drawings. */
const NO_DRAWINGS: TickerDrawings = { rays: [], rects: [] };

export default function ChartUnit({
  id, 
  initialTicker, 
  initialTf,
  initialEth,
  onToggleMaximize,
  isMaximized,
  allDrawings = {},
  onUpdateDrawings,
  onTimeframeChange,
  dimTrades = false,
  groupColor = 'none',
  groupTicker,
  onGroupChange,
  onTickerChange,
  style = {}
}: ChartUnitProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const chartContainerRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const priceSeriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);

  const setSelectedId = useWorkspaceStore((state) => state.setSelectedId);
  const selectedId = useWorkspaceStore((state) => state.selectedId);
  const isSelected = selectedId === id.toString();

  const [showVP, setShowVP] = React.useState(false);
  const theme = useWorkspaceStore((state) => state.theme);



  // 1. Data management
  const data = useChartData({ 
    initialTicker, 
    initialTf, 
    initialEth, 
    groupColor, 
    groupTicker, 
    chartRef, 
    priceSeriesRef, 
    onTimeframeChange, 
    onTickerChange, 
    id 
  });

  // Unified Ticker Updater
  const handleTickerUpdate = React.useCallback((newTicker: string) => {
    if (onTickerChange) {
      onTickerChange(newTicker);
    }
  }, [onTickerChange]);

  const handleNavigateWatchlist = React.useCallback((direction: 1 | -1) => {
    const watchlistSymbols = useWatchlistStore.getState().symbols;
    if (!watchlistSymbols || watchlistSymbols.length === 0) return;
    const currentIndex = watchlistSymbols.indexOf(data.ticker);
    let nextIndex = currentIndex === -1 ? 0 : currentIndex + direction;
    if (nextIndex >= watchlistSymbols.length) nextIndex = 0;
    if (nextIndex < 0) nextIndex = watchlistSymbols.length - 1;
    handleTickerUpdate(watchlistSymbols[nextIndex]);
  }, [data.ticker, handleTickerUpdate]);

  // 2. Keyboard & Drawing state
  const keyboard = useKeyboardShortcuts({ 
    chartContainerRef: cardRef, 
    onUpdateDrawings, 
    ticker: data.ticker,
    setShowEth: data.setShowEth,
    isSelected,
    onNavigateWatchlist: handleNavigateWatchlist
  });

  const handleFocus = React.useCallback(() => setSelectedId(id.toString()), [id, setSelectedId]);

  // 4. Chart lifecycle
  const chart = useChartLifecycle({
    chartContainerRef,
    ticker: data.ticker,
    timeframe: data.timeframe,
    showEth: data.showEth,
    showVP,
    theme,
    chartData: data.chartData,
    boundaryTime: data.boundaryTime,
    localMasterData: data.localMasterData,
    isLoadingHistory: data.isLoadingHistory,
    pendingHistoryPrependRef: data.pendingHistoryPrependRef,
    isDrawingMode: keyboard.isDrawingMode,
    drawType: keyboard.drawType,
    rectAnchor: keyboard.rectAnchor,
    setRectAnchor: keyboard.setRectAnchor,
    ghostPoint: keyboard.ghostPoint,
    setGhostPoint: keyboard.setGhostPoint,
    drawings: allDrawings[data.ticker] || NO_DRAWINGS,
    onUpdateDrawings,
    chartRef,
    priceSeriesRef,
    onFocus: handleFocus,
  });

  // 5. Trade management

  const trade = useTradeManager({
    ticker: data.ticker,
    timeframe: data.timeframe,
    showEth: data.showEth,
    chartData: data.chartData,
    chartContainerRef, 
    chartRef,
    priceSeriesRef, 
    tradePluginRef: chart.tradePluginRef,
    pluginVersion: chart.pluginVersion
  });

  // Charts other than the selected one show their order/SL/TP lines faint
  React.useEffect(() => {
    chart.tradePluginRef.current?.setDimmed?.(dimTrades);
  }, [dimTrades, chart.tradePluginRef, chart.pluginVersion]);

  useChartAlerts({
    ticker: data.ticker,
    priceSeriesRef,
    isReady: chart.isHydrated,
  });

  // Yesterday's high, low and close (switch in the chart's settings menu).
  const showPriorDay = useSettingsStore((s) => s.showPriorDay);
  const priorDay = usePriorDay(data.ticker, showPriorDay);
  usePriorDayLines(priceSeriesRef, showPriorDay ? priorDay : null, chart.isHydrated, chart.pluginVersion);

  const choices = useIndicatorChoices(id.toString());
  const stripShare = useChartIndicators({
    choices, theme, chartRef,
    volumeSeriesRef: chart.volumeSeriesRef,
    pluginRef: chart.indicatorPluginRef,
    pluginVersion: chart.pluginVersion,
  });

  const showVwap = choices.vwap.on;
  const vwap = useVwap(data.ticker, data.timeframe, data.chartData, showVwap);
  React.useEffect(() => {
    chart.vwapPluginRef?.current?.setPoints(vwap);
    chart.vwapPluginRef?.current?.setLight(theme === 'light');
    chart.indicatorPluginRef?.current?.setVwap(vwap[vwap.length - 1]?.value ?? null);
  }, [vwap, theme, chart.vwapPluginRef, chart.indicatorPluginRef, chart.pluginVersion]);

  const showAtr = choices.atr.on;
  const atr = useAtr(data.ticker, data.timeframe, showAtr);
  const pricePrecision = usePricePrecision(data.ticker);

  // Report the ticker this chart really shows (tickers[id] || initialTicker) so the
  // Alerts panel targets it; the workspace store alone does not know initialTicker.
  React.useEffect(() => {
    const chartId = id.toString();
    useAlertStore.getState().setChartEpic(chartId, data.ticker);
    return () => useAlertStore.getState().setChartEpic(chartId, null);
  }, [id, data.ticker]);

  const hasExplicitSize = style.width || style.height;
  const mergedStyle = { 
    ...style, 
    ...(!isMaximized ? { position: 'relative' as any } : {}), 
    ...(hasExplicitSize ? { flex: 'none' } : {}) 
  };

  const BORDER_COLORS: Record<string, string> = {
    red: '#ef5350',
    blue: '#42a5f5',
    green: '#26a69a',
    yellow: '#ffca28',
    purple: '#ab47bc',
    orange: '#ff9800',
  };

  return (
    <div 
      ref={cardRef}
      className={`chart-card ${isMaximized ? 'is-maximized' : ''} ${isSelected ? 'is-selected' : ''}`} 
      style={{
        ...mergedStyle,
        borderTop: groupColor !== 'none' && BORDER_COLORS[groupColor] ? `3px solid ${BORDER_COLORS[groupColor]}` : undefined,
      }}
      onClick={() => setSelectedId(id.toString())}
    >
      <ChartHeader 
        chartId={id.toString()}
        ticker={data.ticker}
        setTicker={data.setTicker}
        timeframe={data.timeframe}
        setTimeframe={data.setTimeframe}
        showEth={data.showEth}
        setShowEth={data.setShowEth}
        showVP={showVP}
        setShowVP={setShowVP}
        isDrawingMode={keyboard.isDrawingMode}
        setIsDrawingMode={keyboard.setIsDrawingMode}
        drawType={keyboard.drawType}
        setDrawType={keyboard.setDrawType}
        groupColor={groupColor}
        onGroupChange={onGroupChange}
        onTickerChange={handleTickerUpdate}
        onUpdateDrawings={onUpdateDrawings}
        isMaximized={isMaximized}
        onToggleMaximize={onToggleMaximize}
        tradeControls={<TradeControls ticker={data.ticker} />}
      />
      
      <StitchingErrorBanner error={data.stitchingError} />

      <div 
        className="chart-panes" 
        style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}
      >
        <ChartCanvas
          chartContainerRef={chartContainerRef}
          chartRef={chartRef}
          priceSeriesRef={priceSeriesRef}
          ticker={data.ticker}
          timeframe={data.timeframe}
          isDrawingMode={keyboard.isDrawingMode}
          isViewModified={chart.isViewModified}
          resetView={chart.resetView}
          markers={trade.markers}
          onRegisterBadge={trade.handleRegisterBadge}
          onDragMarker={trade.onDragMarker}
          onDropMarker={trade.onDropMarker}
          onHoverMarker={trade.onHoverMarker}
          onCloseTrade={(id) => {
            const marker = trade.markers.find(m => m.id === id);
            if (marker?.type === 'POSITION') {
              useTradeStore.getState().flattenPosition(id);
            } else {
              // cancelWorkingOrder now natively handles _SL and _TP suffixes
              useTradeStore.getState().cancelWorkingOrder(id);
            }
          }}
          onBreakevenTrade={(id) => { useTradeStore.getState().moveStopToBreakeven(id); }}
          isHydrated={chart.isHydrated}
          theme={theme}
          dimmed={dimTrades}
        />

        
        {showAtr && atr !== null && (
          <div className="chart-atr" data-testid="chart-atr" style={{
            ...(stripShare ? { bottom: `calc(32px + ${stripShare * 100}%)` } : {}),
            ...(theme === 'light' ? { color: '#1f2937' } : {}),
          }} title="Average true range of the last 14 closed candles">
            ATR {timeframeLabel(data.timeframe)} {atr.toFixed(pricePrecision)}
          </div>
        )}

        <DrawingLabelMenu
          chartContainerRef={chartContainerRef}
          chartRef={chartRef}
          priceSeriesRef={priceSeriesRef}
          ticker={data.ticker}
          drawings={allDrawings[data.ticker] || NO_DRAWINGS}
          onUpdateDrawings={onUpdateDrawings}
        />

        <DrawingStatus 
          isDrawingMode={keyboard.isDrawingMode}
          drawType={keyboard.drawType}
          rectAnchor={keyboard.rectAnchor}
        />
        
        {/* KEYBOARD ACTION MODAL */}
        {keyboard.keyboardAction.active && (
          <div className="keyboard-action-modal">
            <div className="modal-header">
              {keyboard.keyboardAction.type === 'timeframe' ? 'Change Interval' : 'Change Symbol'}
            </div>
            <form onSubmit={(e) => {
              e.preventDefault();
              const input = keyboard.keyboardAction.value.trim();
              if (!input) {
                keyboard.updateKeyboardAction({ active: false });
                return;
              }

              const result = parseInput(input);
              if (result.type === 'timeframe') {
                data.setTimeframe(result.value as any);
              } else {
                handleTickerUpdate(result.value);
              }

              keyboard.updateKeyboardAction({ active: false, value: '' });
            }}>
              <input
                ref={keyboard.keyboardInputRef}
                type="text"
                value={keyboard.keyboardAction.value}
                onChange={(e) => keyboard.updateKeyboardAction({ value: e.target.value.toUpperCase() })}
                onBlur={() => {
                  // Small delay to allow clicking the form/modal without immediate closure
                  setTimeout(() => {
                    if (document.activeElement !== keyboard.keyboardInputRef.current) {
                      keyboard.updateKeyboardAction({ active: false });
                    }
                  }, 100);
                }}
              />
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
