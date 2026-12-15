import React, { useState, useEffect } from 'react';
import { X } from 'lucide-react';
import {
  useAlertStore,
  Alert,
  alertSide,
  alertRepeat,
  alertCrossing,
  type PriceSide,
  type AlertRepeat,
  type AlertCrossing,
} from '../store/useAlertStore';
import { useWorkspaceStore, selectEffectiveTicker } from '../store/useWorkspaceStore';
import { usePriceStore } from '../store/usePriceStore';
import { usePrecisionLookup } from '../hooks/usePricePrecision';
import { formatLevel } from '../lib/pricePrecision';

const SIDES: PriceSide[] = ['bid', 'ask'];

const REPEATS: { value: AlertRepeat; label: string; tip: string }[] = [
  { value: 'once', label: 'Once', tip: 'Fire on the first cross, then move to Fired' },
  { value: 'every', label: 'Every time', tip: 'Fire on every cross (at most once a minute) and stay active' },
];

const CROSSINGS: { value: AlertCrossing; label: string; tip: string }[] = [
  { value: 'both', label: 'Both', tip: 'Fire when the price crosses the level either way' },
  { value: 'up', label: '↑ Up', tip: 'Fire only when the price crosses the level going up' },
  { value: 'down', label: '↓ Down', tip: 'Fire only when the price crosses the level going down' },
];

const nextOf = <T,>(list: T[], v: T): T => list[(list.indexOf(v) + 1) % list.length];

/**
 * Fires and Direction tags on an active alert row. Each click moves to the next
 * choice (Once -> Every; Both -> Up -> Down). Changing them never fires the alert.
 */
const RuleTags: React.FC<{ alert: Alert }> = ({ alert }) => {
  const setAlertRepeat = useAlertStore((s) => s.setAlertRepeat);
  const setAlertCrossing = useAlertStore((s) => s.setAlertCrossing);
  const repeat = alertRepeat(alert);
  const crossing = alertCrossing(alert);
  const r = REPEATS.find((x) => x.value === repeat)!;
  const c = CROSSINGS.find((x) => x.value === crossing)!;
  const count = alert.fireCount ?? 0;
  return (
    <span className="alert-rule-tags">
      <button
        type="button"
        className={`alert-rule-tag${repeat === 'every' ? ' is-on' : ''}`}
        data-testid="alert-repeat"
        title={`${r.tip}. Click to change.`}
        aria-label={`Alert ${alert.epic} fires ${r.label.toLowerCase()}; change`}
        onClick={() => setAlertRepeat(alert.id, nextOf(REPEATS.map((x) => x.value), repeat))}
      >
        {repeat === 'every' ? `Every${count > 0 ? ` · ${count}×` : ''}` : 'Once'}
      </button>
      <button
        type="button"
        className={`alert-rule-tag${crossing !== 'both' ? ' is-on' : ''}`}
        data-testid="alert-crossing"
        title={`${c.tip}. Click to change.`}
        aria-label={`Alert ${alert.epic} direction ${crossing}; change`}
        onClick={() => setAlertCrossing(alert.id, nextOf(CROSSINGS.map((x) => x.value), crossing))}
      >
        {crossing === 'both' ? '↕ Both' : c.label}
      </button>
    </span>
  );
};

/** A row of buttons where one is picked (Bid | Ask, Once | Every time, ...). */
function Segmented<T extends string>(props: {
  label: string;
  options: { value: T; label: string; tip: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="alerts-new-field">
      <span className="alerts-field-label">{props.label}</span>
      <div className="alert-side-switch" role="group" aria-label={props.label}>
        {props.options.map((o) => (
          <button
            key={o.value}
            type="button"
            className={`alert-side-option${props.value === o.value ? ' is-active' : ''}`}
            aria-pressed={props.value === o.value}
            title={o.tip}
            onClick={() => props.onChange(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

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
  const defaultRepeat = useAlertStore((s) => s.defaultRepeat);
  const setDefaultRepeat = useAlertStore((s) => s.setDefaultRepeat);
  const defaultCrossing = useAlertStore((s) => s.defaultCrossing);
  const setDefaultCrossing = useAlertStore((s) => s.setDefaultCrossing);
  const prices = usePriceStore((s) => s.prices);

  const chartId = useWorkspaceStore((s) => s.selectedId) ?? '0';
  const reportedEpic = useAlertStore((s) => s.chartEpics[chartId]);
  const workspaceEpic = useWorkspaceStore((s) => selectEffectiveTicker(s, chartId));
  const selectedChartEpic = reportedEpic || workspaceEpic || '';

  const [price, setPrice] = useState('');
  const [draftEpic, setDraftEpic] = useState<string | null>(null);

  // One-shot consumption of a '+' request: copy it into the form, then clear it.
  useEffect(() => {
    const { prefilledPrice, prefilledEpic, closePanel } = useAlertStore.getState();
    if (prefilledPrice === null) return;
    setPrice(String(prefilledPrice));
    setDraftEpic(prefilledEpic);
    closePanel();
  }, [openRequestId]);

  const targetEpic = draftEpic || selectedChartEpic;
  const liveBid = targetEpic ? prices[targetEpic]?.bid : undefined;
  const liveAsk = targetEpic ? prices[targetEpic]?.ask : undefined;
  const precisionFor = usePrecisionLookup([targetEpic, ...alerts.map((a) => a.epic)]);
  const level = parseFloat(price);
  const canCreate = !!targetEpic && Number.isFinite(level);

  const resetForm = () => {
    setPrice('');
    setDraftEpic(null);
    useAlertStore.getState().closePanel();
  };

  const handleCreate = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!canCreate) return;
    // Watches the side picked on the Bid | Ask switch; the reference is that side's live price.
    addAlert(targetEpic, level, undefined, defaultSide, { repeat: defaultRepeat, crossing: defaultCrossing });
    resetForm();
  };

  const active = alerts.filter((a) => !a.triggered);
  const triggered = alerts.filter((a) => a.triggered);

  /** Live price on the alert's side, or the last one the engine saw. */
  const nowOf = (a: Alert): number | undefined => {
    const live = prices[a.epic]?.[alertSide(a)];
    if (typeof live === 'number' && Number.isFinite(live)) return live;
    return a.lastPrice ?? undefined;
  };

  const deleteButton = (a: Alert, levelText: string) => (
    <button
      type="button"
      className="btn-icon alerts-delete"
      data-testid="alert-delete"
      aria-label={`Delete alert ${a.epic} ${levelText}`}
      title="Delete alert"
      onClick={() => removeAlert(a.id)}
    >
      <X size={13} />
    </button>
  );

  const renderActive = (a: Alert) => {
    const now = nowOf(a);
    const precision = precisionFor(a.epic, now);
    const levelText = formatLevel(a.targetPrice, precision);
    const side = alertSide(a);
    let toGo = '';
    let toGoTitle = `Fires when the ${side} reaches ${levelText}`;
    const crossing = alertCrossing(a);
    if (now !== undefined && crossing === 'up' && now >= a.targetPrice) {
      toGo = '↓ dip below first';
      toGoTitle = `Up only: the ${side} must go below ${levelText}, then cross it going up`;
    } else if (now !== undefined && crossing === 'down' && now <= a.targetPrice) {
      toGo = '↑ rise above first';
      toGoTitle = `Down only: the ${side} must go above ${levelText}, then cross it going down`;
    } else if (now !== undefined && now !== a.targetPrice) {
      const verb = now < a.targetPrice ? 'rise' : 'fall';
      // As many decimals as the level shows, so a typed 180.1234 isn't rounded away.
      const gapPrecision = Math.max(precision, (levelText.split('.')[1] ?? '').length);
      const gap = Math.abs(a.targetPrice - now).toFixed(gapPrecision);
      toGo = `${now < a.targetPrice ? '↑' : '↓'} ${verb} ${gap}`;
      toGoTitle = `The ${side} must ${verb} ${gap} to reach ${levelText}`;
    }
    return (
      <tr key={a.id} data-testid="alert-row" className="alert-row">
        <td className="alerts-sym">{a.epic}</td>
        <td className="alerts-num">{levelText}</td>
        <td><SideTag alert={a} /></td>
        <td><RuleTags alert={a} /></td>
        <td className="alerts-num alerts-dim">{now !== undefined ? now.toFixed(precision) : '—'}</td>
        <td className="alerts-num alerts-dim" title={toGoTitle} data-testid="alert-to-go">{toGo || '—'}</td>
        <td className="alerts-act">{deleteButton(a, levelText)}</td>
      </tr>
    );
  };

  const renderTriggered = (a: Alert) => {
    const precision = precisionFor(a.epic, a.triggerPrice);
    const levelText = formatLevel(a.targetPrice, precision);
    const arrow = a.direction === 'down' ? '↓' : '↑';
    return (
      <tr key={a.id} data-testid="alert-row" className="alert-row is-fired">
        <td className="alerts-sym">
          {a.epic}
          {a.sourceId && (
            <span className="alerts-repeat-mark" title="From an alert that fires every time (still active)">
              {' '}↻
            </span>
          )}
        </td>
        <td className="alerts-num">{levelText}</td>
        <td><SideTag alert={a} /></td>
        <td className="alerts-num">
          {a.triggerPrice !== undefined ? `${arrow} ${a.triggerPrice.toFixed(precision)}` : arrow}
        </td>
        <td className="alerts-dim">{a.triggeredAt ? new Date(a.triggeredAt).toLocaleTimeString() : ''}</td>
        <td className="alerts-act">{deleteButton(a, levelText)}</td>
      </tr>
    );
  };

  return (
    // Three columns side by side, since the bottom panel is wide but short:
    // new alert on the left, active alerts in the middle, fired alerts on the right.
    <div className="alerts-panel">
      <form className="alerts-col alerts-new" onSubmit={handleCreate}>
        <div className="alerts-heading">New alert</div>
        <span className="alerts-target">
          <span data-testid="alert-target-epic" className="alerts-sym">
            {targetEpic || 'select a chart'}
          </span>
          {liveBid !== undefined && (
            <span className="alerts-quote">
              <span className="alerts-quote-label">bid</span>{' '}
              <span className="alerts-quote-value">{liveBid.toFixed(precisionFor(targetEpic, liveBid))}</span>
            </span>
          )}
          {liveAsk !== undefined && (
            <span className="alerts-quote">
              {' '}
              <span className="alerts-quote-label">ask</span>{' '}
              <span className="alerts-quote-value">{liveAsk.toFixed(precisionFor(targetEpic, liveAsk))}</span>
            </span>
          )}
        </span>
        <div className="alerts-new-row">
        <input
          name="alertPrice"
          type="number"
          step="any"
          value={price}
          onChange={(e) => setPrice(e.target.value)}
          className="alerts-price-input"
          placeholder="Price"
          aria-label="Alert price"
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
        </div>
        <Segmented label="Fires" options={REPEATS} value={defaultRepeat} onChange={setDefaultRepeat} />
        <Segmented label="Direction" options={CROSSINGS} value={defaultCrossing} onChange={setDefaultCrossing} />
        <div className="alerts-new-row">
          <button type="submit" disabled={!canCreate} className="alerts-create">
            Create Alert
          </button>
          {(price !== '' || draftEpic) && (
            <button type="button" onClick={resetForm} className="btn-icon" title="Clear" aria-label="Cancel">
              <X size={13} />
            </button>
          )}
        </div>
      </form>

      <section className="alerts-col alerts-section" aria-label="Active alerts">
        <div className="alerts-heading">Active ({active.length})</div>
        {active.length === 0 ? (
          <div className="alerts-empty">
            No active alerts. Click + next to a chart&apos;s price axis, or type a price on the left.
          </div>
        ) : (
          <table className="alerts-table">
            <thead>
              <tr>
                <th>Symbol</th>
                <th>Level</th>
                <th title="Which price fires the alert. Click a tag to switch.">Watches</th>
                <th title="How often and which way. Click a tag to change it.">Fires</th>
                <th>Now</th>
                <th>To trigger</th>
                <th aria-label="Delete" />
              </tr>
            </thead>
            <tbody>{active.map(renderActive)}</tbody>
          </table>
        )}
      </section>

      <section className="alerts-col alerts-section" aria-label="Fired alerts">
        <div className="alerts-heading">
          <span>Fired ({triggered.length})</span>
          {triggered.length > 0 && (
            <button type="button" className="alerts-clear" onClick={clearTriggered}>
              Clear
            </button>
          )}
        </div>
        {triggered.length === 0 ? (
          <div className="alerts-empty">Alerts that have fired show here.</div>
        ) : (
          <table className="alerts-table">
            <thead>
              <tr>
                <th>Symbol</th>
                <th>Level</th>
                <th>Watched</th>
                <th>Fired at</th>
                <th>Time</th>
                <th aria-label="Delete" />
              </tr>
            </thead>
            <tbody>{triggered.map(renderTriggered)}</tbody>
          </table>
        )}
      </section>
    </div>
  );
};
