import React, { useState, useEffect } from 'react';
import { X } from 'lucide-react';
import { useAlertStore, Alert, alertSide, type PriceSide } from '../store/useAlertStore';
import { useWorkspaceStore, selectEffectiveTicker } from '../store/useWorkspaceStore';
import { usePriceStore } from '../store/usePriceStore';
import { usePrecisionLookup } from '../hooks/usePricePrecision';
import { formatLevel } from '../lib/pricePrecision';

function describeAlert(a: Alert, precision: number): string {
  if (a.triggered) {
    const arrow = a.direction === 'down' ? '↓' : '↑';
    const at = a.triggerPrice !== undefined ? ` at ${a.triggerPrice.toFixed(precision)}` : '';
    const when = a.triggeredAt ? ` · ${new Date(a.triggeredAt).toLocaleTimeString()}` : '';
    return `Triggered ${arrow}${at}${when}`;
  }
  if (a.lastPrice === null) return 'Crossing';
  if (a.lastPrice < a.targetPrice) return 'Crossing ↑';
  if (a.lastPrice > a.targetPrice) return 'Crossing ↓';
  return 'Crossing';
}

const SIDES: PriceSide[] = ['bid', 'ask'];

/**
 * BID or ASK tag on an alert row: which price the alert watches. On an active
 * alert, clicking it switches to the other price (and makes that the default for
 * new alerts). On a triggered alert it is only a label.
 */
const SideTag: React.FC<{ alert: Alert }> = ({ alert }) => {
  const setAlertSide = useAlertStore((s) => s.setAlertSide);
  const side = alertSide(alert);
  const other: PriceSide = side === 'bid' ? 'ask' : 'bid';
  const label = side.toUpperCase();
  if (alert.triggered) {
    return (
      <span className={`alert-side-tag alert-side-${side}`} data-testid="alert-side" title={`Fired on the ${side}`}>
        {label}
      </span>
    );
  }
  return (
    <button
      type="button"
      className={`alert-side-tag alert-side-${side}`}
      data-testid="alert-side"
      title={`Fires on the ${side}. Click to use the ${other}.`}
      aria-label={`Alert ${alert.epic} watches the ${side}; switch to ${other}`}
      onClick={() => setAlertSide(alert.id, other)}
    >
      {label}
    </button>
  );
};

/**
 * Alert target symbol, in priority order:
 *  1. the ticker of the chart whose '+' button opened the form (draft),
 *  2. the ticker actually displayed by the selected chart (chart '0' when
 *     nothing is selected, e.g. after a reload) as reported by ChartUnit,
 *  3. the workspace store's effective ticker for that chart.
 * There is no placeholder epic: without a symbol the form cannot submit.
 */
export const AlertsPanel: React.FC = () => {
  const alerts = useAlertStore((s) => s.alerts);
  const addAlert = useAlertStore((s) => s.addAlert);
  const removeAlert = useAlertStore((s) => s.removeAlert);
  const clearTriggered = useAlertStore((s) => s.clearTriggered);
  const openRequestId = useAlertStore((s) => s.openRequestId);
  const defaultSide = useAlertStore((s) => s.defaultSide);
  const setDefaultSide = useAlertStore((s) => s.setDefaultSide);

  const chartId = useWorkspaceStore((s) => s.selectedId) ?? '0';
  const reportedEpic = useAlertStore((s) => s.chartEpics[chartId]);
  const workspaceEpic = useWorkspaceStore((s) => selectEffectiveTicker(s, chartId));
  const selectedChartEpic = reportedEpic || workspaceEpic || '';

  const [isOpen, setIsOpen] = useState(false);
  const [price, setPrice] = useState('');
  const [draftEpic, setDraftEpic] = useState<string | null>(null);

  // One-shot consumption of a '+' request: copy it into the form, then clear it.
  useEffect(() => {
    const { prefilledPrice, prefilledEpic, closePanel } = useAlertStore.getState();
    if (prefilledPrice === null) return;
    setPrice(String(prefilledPrice));
    setDraftEpic(prefilledEpic);
    setIsOpen(true);
    closePanel();
  }, [openRequestId]);

  const targetEpic = draftEpic || selectedChartEpic;
  const liveBid = usePriceStore((s) => (targetEpic ? s.prices[targetEpic]?.bid : undefined));
  const liveAsk = usePriceStore((s) => (targetEpic ? s.prices[targetEpic]?.ask : undefined));
  const precisionFor = usePrecisionLookup([targetEpic, ...alerts.map((a) => a.epic)]);
  const level = parseFloat(price);
  const canCreate = !!targetEpic && Number.isFinite(level);

  const resetForm = () => {
    setPrice('');
    setDraftEpic(null);
    setIsOpen(false);
    useAlertStore.getState().closePanel();
  };

  const handleCreate = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!canCreate) return;
    // Watches the side picked on the Bid | Ask switch; the reference is that side's live price.
    addAlert(targetEpic, level, undefined, defaultSide);
    resetForm();
  };

  const active = alerts.filter((a) => !a.triggered);
  const triggered = alerts.filter((a) => a.triggered);

  const renderRow = (a: Alert) => {
    const precision = precisionFor(a.epic, a.triggerPrice ?? a.lastPrice ?? undefined);
    const level = formatLevel(a.targetPrice, precision);
    return (
    <div
      key={a.id}
      data-testid="alert-row"
      className="alert-row text-sm bg-gray-800 p-2 rounded text-gray-300"
      style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, opacity: a.triggered ? 0.6 : 1 }}
    >
      <span style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <strong>{a.epic}</strong> {level} <SideTag alert={a} />
        <span className={a.triggered ? 'text-green-500' : 'text-gray-400'}>{describeAlert(a, precision)}</span>
      </span>
      <button
        type="button"
        className="btn-icon"
        data-testid="alert-delete"
        aria-label={`Delete alert ${a.epic} ${level}`}
        title="Delete alert"
        onClick={() => removeAlert(a.id)}
      >
        <X size={14} />
      </button>
    </div>
    );
  };

  return (
    <div className="alerts-panel p-4 border-t border-gray-700">
      <h2 className="text-lg font-bold mb-2 text-gray-200">Alerts</h2>

      <div className="text-xs text-gray-400 mb-2">
        Symbol:{' '}
        <span data-testid="alert-target-epic" className="text-gray-200">
          {targetEpic || 'select a chart'}
        </span>
        {liveBid !== undefined && <span> · bid {liveBid.toFixed(precisionFor(targetEpic, liveBid))}</span>}
        {liveAsk !== undefined && <span> · ask {liveAsk.toFixed(precisionFor(targetEpic, liveAsk))}</span>}
      </div>

      {!isOpen ? (
        <button
          type="button"
          onClick={() => setIsOpen(true)}
          className="bg-blue-600 hover:bg-blue-700 text-white px-3 py-1 rounded text-sm w-full"
        >
          Set Alert
        </button>
      ) : (
        <form className="flex gap-2" onSubmit={handleCreate}>
          <input
            name="alertPrice"
            type="number"
            step="any"
            value={price}
            onChange={(e) => setPrice(e.target.value)}
            className="bg-gray-800 text-white px-2 py-1 rounded flex-1 text-sm border border-gray-600"
            placeholder="Price"
            autoFocus
          />
          <div className="alert-side-switch" role="group" aria-label="Price the alert watches">
            {SIDES.map((side) => (
              <button
                key={side}
                type="button"
                className={`alert-side-option${defaultSide === side ? ' is-active' : ''}`}
                aria-pressed={defaultSide === side}
                title={`Fire when the ${side} reaches the price`}
                onClick={() => setDefaultSide(side)}
              >
                {side === 'bid' ? 'Bid' : 'Ask'}
              </button>
            ))}
          </div>
          <button
            type="submit"
            disabled={!canCreate}
            className="bg-green-600 hover:bg-green-700 text-white px-3 py-1 rounded text-sm"
          >
            Create Alert
          </button>
          <button type="button" onClick={resetForm} className="btn-icon" title="Cancel" aria-label="Cancel">
            <X size={14} />
          </button>
        </form>
      )}

      <div className="active-alerts-list mt-4 space-y-2">{active.map(renderRow)}</div>

      {triggered.length > 0 && (
        <div className="triggered-alerts-list mt-4 space-y-2">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className="text-xs text-gray-400">Triggered</span>
            <button type="button" className="text-xs text-gray-400" onClick={clearTriggered}>
              Clear
            </button>
          </div>
          {triggered.map(renderRow)}
        </div>
      )}
    </div>
  );
};
