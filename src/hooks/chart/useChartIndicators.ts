import { useEffect, useMemo } from 'react';
import type { IChartApi, ISeriesApi } from 'lightweight-charts';
import { panelShare, resolveIndicators, type ActiveIndicator, type IndicatorKey } from '../../lib/chartIndicators';
import type { IndicatorPlugin } from '../../lib/IndicatorPlugin';
import { useSettingsStore } from '../../store/useSettingsStore';
import { useWorkspaceStore } from '../../store/useWorkspaceStore';

/**
 * What this chart shows. VWAP and ATR used to be one switch for every chart; that choice still
 * counts for a chart until it is changed there.
 */
export function useIndicatorChoices(chartId: string): Record<IndicatorKey, ActiveIndicator> {
  const saved = useWorkspaceStore((s) => s.indicators?.[chartId]);
  const vwap = useSettingsStore((s) => s.showVwap);
  const atr = useSettingsStore((s) => s.showAtr);
  return useMemo(() => resolveIndicators(saved, { vwap, atr }), [saved, vwap, atr]);
}

/** The candles' and the volume's place in the pane, above `strips` indicator strips. */
export function scaleMargins(strips: number) {
  const below = strips * panelShare(strips);
  const above = 1 - below;
  return {
    price: { top: 0.1 * above, bottom: below + 0.15 * above },
    volume: { top: 0.85 * above, bottom: below },
  };
}

interface Params {
  choices: Record<IndicatorKey, ActiveIndicator>;
  theme: 'light' | 'dark' | 'oled';
  chartRef: React.RefObject<IChartApi | null>;
  volumeSeriesRef?: React.RefObject<ISeriesApi<'Histogram'> | null>;
  pluginRef?: React.RefObject<IndicatorPlugin | null>;
  pluginVersion: number;
}

/** Hands the choices to the drawing and makes room for the strips. Returns their share of the height. */
export function useChartIndicators({ choices, theme, chartRef, volumeSeriesRef, pluginRef, pluginVersion }: Params): number {
  useEffect(() => {
    pluginRef?.current?.setConfig(choices, theme);
  }, [choices, theme, pluginRef, pluginVersion]);

  const strips = Number(choices.rsi.on) + Number(choices.macd.on);
  useEffect(() => {
    const margins = scaleMargins(strips);
    chartRef.current?.priceScale?.('right')?.applyOptions?.({ scaleMargins: margins.price });
    volumeSeriesRef?.current?.priceScale?.()?.applyOptions?.({ scaleMargins: margins.volume });
  }, [strips, chartRef, volumeSeriesRef, pluginVersion]);
  return strips * panelShare(strips);
}
