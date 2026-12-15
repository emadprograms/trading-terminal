import { useEffect } from 'react';
import { useAlertStore, type Alert } from '../../store/useAlertStore';
import type { ISeriesApi, IPriceLine } from 'lightweight-charts';
import { ALERT_COLOR, ALERT_LINE_COLOR, ALERT_LINE_STYLE, ALERT_LINE_WIDTH } from '../../lib/alertStyle';

export interface UseChartAlertsProps {
  ticker: string;
  priceSeriesRef: React.MutableRefObject<ISeriesApi<"Candlestick"> | null>;
  /**
   * Chart readiness (e.g. ChartUnit's isHydrated). The series ref is filled by
   * a parent effect, so this lets lines be drawn as soon as it exists rather
   * than on the next alert-store change.
   */
  isReady?: boolean;
}

interface LineEntry {
  line: IPriceLine;
  price: number;
}

/**
 * Draws one price line per active (untriggered) alert of `ticker`. Lines are
 * created/moved/removed only when the set of alerts or their levels change,
 * not on every store update (the alert engine writes lastPrice per tick).
 */
export function useChartAlerts({ ticker, priceSeriesRef, isReady = true }: UseChartAlertsProps) {
  useEffect(() => {
    const lines = new Map<string, LineEntry>();
    let owner: ISeriesApi<"Candlestick"> | null = null;

    const sync = (alerts: Alert[]) => {
      const series = priceSeriesRef.current;
      if (!series) return;
      if (owner !== series) {
        // Lines belong to the series that created them; a new series starts empty.
        lines.clear();
        owner = series;
      }

      const wanted = new Map<string, Alert>();
      for (const a of alerts) {
        if (!a.triggered && a.epic === ticker) wanted.set(a.id, a);
      }

      for (const [id, entry] of lines) {
        if (!wanted.has(id)) {
          try {
            series.removePriceLine(entry.line);
          } catch {
            // series already destroyed
          }
          lines.delete(id);
        }
      }

      for (const [id, a] of wanted) {
        const entry = lines.get(id);
        if (!entry) {
          const line = series.createPriceLine({
            price: a.targetPrice,
            color: ALERT_LINE_COLOR, // dull orange at half opacity, so candles show through
            axisLabelColor: ALERT_COLOR, // the price label on the axis stays solid
            lineWidth: ALERT_LINE_WIDTH,
            lineStyle: ALERT_LINE_STYLE,
            axisLabelVisible: true,
            title: '', // no label: the bell tab marks the line (ChartAlertCloseButtons)
          });
          lines.set(id, { line, price: a.targetPrice });
        } else if (entry.price !== a.targetPrice) {
          entry.line.applyOptions({ price: a.targetPrice });
          entry.price = a.targetPrice;
        }
      }
    };

    sync(useAlertStore.getState().alerts);
    const unsubscribe = useAlertStore.subscribe((state, prev) => {
      if (state.alerts !== prev.alerts) sync(state.alerts);
    });

    return () => {
      unsubscribe();
      if (owner) {
        for (const { line } of lines.values()) {
          try {
            owner.removePriceLine(line);
          } catch {
            // ignore if series is already destroyed
          }
        }
      }
      lines.clear();
    };
  }, [ticker, priceSeriesRef, isReady]);
}
