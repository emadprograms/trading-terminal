import React, { useState, useEffect } from 'react';
import { X, Minus, Plus } from 'lucide-react';
import {
  useAlertStore,
  Alert,
  alertSide,
  alertRepeat,
  alertCrossing,
  alertTrigger,
  timeframeLabel,
  DEFAULT_CLOSE_TIMEFRAME,
  type AlertTrigger,
  type PriceSide,
  type AlertRepeat,
  type AlertCrossing,
} from '../store/useAlertStore';
import { useWorkspaceStore, selectEffectiveTicker } from '../store/useWorkspaceStore';
import { usePriceStore } from '../store/usePriceStore';
import { usePrecisionLookup } from '../hooks/usePricePrecision';
import { formatLevel } from '../lib/pricePrecision';


const REPEATS: { value: AlertRepeat; label: string; tip: string }[] = [
  { value: 'once', label: 'Once', tip: 'Fire on the first cross, then move to Fired' },
  { value: 'every', label: 'Every time', tip: 'Fire on every cross (at most once a minute) and stay active' },
];

const CROSSINGS: { value: AlertCrossing; label: string; tip: string }[] = [
  { value: 'both', label: 'Either way', tip: 'Fire when the price crosses the level going up or down' },
  { value: 'up', label: '↑ Up only', tip: 'Fire only when the price crosses the level going up' },
  { value: 'down', label: '↓ Down only', tip: 'Fire only when the price crosses the level going down' },
];

const TRIGGERS: { value: AlertTrigger; label: string; tip: string }[] = [
  { value: 'touch', label: 'Touch', tip: 'Fire as soon as the price reaches the level' },
  { value: 'close', label: 'Candle close', tip: "Fire only when a candle on the chart's timeframe closes past the level" },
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
  const onClose = alertTrigger(alert) === 'close';
  return (
    <span className="alert-rule-tags">
      {onClose && (
        <span
          className="alert-rule-tag is-on"
          data-testid="alert-trigger"
          title={`Fires only when a ${timeframeLabel(alert.timeframe)} candle closes past the level`}
        >
          Close {timeframeLabel(alert.timeframe)}
        </span>
      )}
      <button
        type="button"
        className={`alert-rule-tag${repeat === 'every' ? ' is-on' : ''}`}
        data-testid="alert-repeat"
        title={`${r.tip}. Click to change.`}
        aria-label={`Alert ${alert.epic} fires ${r.label.toLowerCase()}; change`}
        onClick={() => setAlertRepeat(alert.id, nextOf(REPEATS.map((x) => x.value), repeat))}
      >
        {repeat === 'every' ? `Every time${count > 0 ? ` · ${count}×` : ''}` : 'Once'}
      </button>
      <button
        type="button"
        className={`alert-rule-tag${crossing !== 'both' ? ' is-on' : ''}`}
        data-testid="alert-crossing"
        title={`${c.tip}. Click to change.`}
        aria-label={`Alert ${alert.epic} direction ${crossing}; change`}
        onClick={() => setAlertCrossing(alert.id, nextOf(CROSSINGS.map((x) => x.value), crossing))}
      >
        {c.label}
      </button>
    </span>
  );
};

/** A labelled row of buttons where one is picked (Bid | Ask, Once | Every time, ...). */
function Segmented<T extends string>(props: {
  label: string;
  options: { value: T; label: string; tip: string }[];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <>
      <span className="alerts-field-label">{props.label}</span>
      <div className="alerts-segmented" role="group" aria-label={props.label}>
        {props.options.map((o) => (
          <button
            key={o.value}
            type="button"
            className={`alerts-segment${props.value === o.value ? ' is-active' : ''}`}
            aria-pressed={props.value === o.value}
            title={o.tip}
            onClick={() => props.onChange(o.value)}
          >
            {o.label}
          </button>
        ))}
      </div>
    </>
  );
}

const SIDE_OPTIONS: { value: PriceSide; label: string; tip: string }[] = [
  { value: 'bid', label: 'Bid', tip: 'Fire when the bid reaches the price' },
  { value: 'ask', label: 'Ask', tip: 'Fire when the ask reaches the price' },
];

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
 * How far one click of the alert price's + or − moves it: 1 (a dollar, or a
 * point) for prices of 10 and above, so two clicks set a stock alert $2 away;
 * 0.001 below 10, i.e. 10 pips on a forex pair like EURUSD.
 */
export const alertPriceStep = (price: number): number => (Math.abs(price) >= 10 ? 1 : 0.001);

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
  const defaultTrigger = useAlertStore((s) => s.defaultTrigger);
  const setDefaultTrigger = useAlertStore((s) => s.setDefaultTrigger);
  const prices = usePriceStore((s) => s.prices);

  const chartId = useWorkspaceStore((s) => s.selectedId) ?? '0';
  const reportedEpic = useAlertStore((s) => s.chartEpics[chartId]);
  const workspaceEpic = useWorkspaceStore((s) => selectEffectiveTicker(s, chartId));
  const selectedChartEpic = reportedEpic || workspaceEpic || '';
  // Candle-close alerts use the selected chart's timeframe.
  const chartTimeframe = useWorkspaceStore((s) => s.timeframes[chartId]) ?? DEFAULT_CLOSE_TIMEFRAME;

  // Until the user types or clicks + / −, the price box follows the live price on
  // the side being watched (the bid by default). `touched` stops that.
  const [price, setPrice] = useState('');
  const [touched, setTouched] = useState(false);
  const [draftEpic, setDraftEpic] = useState<string | null>(null);

  // One-shot consumption of a '+' request: copy it into the form, then clear it.
  useEffect(() => {
    const { prefilledPrice, prefilledEpic, closePanel } = useAlertStore.getState();
    if (prefilledPrice === null) return;
    setPrice(String(prefilledPrice));
    setTouched(true);
    setDraftEpic(prefilledEpic);
    closePanel();
  }, [openRequestId]);

  const targetEpic = draftEpic || selectedChartEpic;
  const liveBid = targetEpic ? prices[targetEpic]?.bid : undefined;
  const liveAsk = targetEpic ? prices[targetEpic]?.ask : undefined;
  const precisionFor = usePrecisionLookup([targetEpic, ...alerts.map((a) => a.epic)]);
  const liveWatched = defaultSide === 'ask' ? liveAsk : liveBid;
  const livePrecision = precisionFor(targetEpic, liveWatched);
  const followsLive = !touched && typeof liveWatched === 'number' && Number.isFinite(liveWatched);
  const shownPrice = followsLive ? liveWatched!.toFixed(livePrecision) : price;
  const level = parseFloat(shownPrice);
  const canCreate = !!targetEpic && Number.isFinite(level);

  const nudge = (dir: 1 | -1) => {
    const base = Number.isFinite(level) ? level : liveWatched;
    if (typeof base !== 'number' || !Number.isFinite(base)) return;
    const step = alertPriceStep(base);
    // Keep the typed decimals if there are more than the symbol's precision.
    const decimals = Math.max(livePrecision, (shownPrice.split('.')[1] ?? '').length, step < 1 ? 3 : 0);
    setPrice((base + dir * step).toFixed(decimals));
    setTouched(true);
  };

  const resetForm = () => {
    setPrice('');
    setTouched(false);
    setDraftEpic(null);
    useAlertStore.getState().closePanel();
  };

  const handleCreate = (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!canCreate) return;
    // Watches the side picked on the Bid | Ask switch; the reference is that side's live price.
    addAlert(targetEpic, level, undefined, defaultSide, {
      repeat: defaultRepeat, crossing: defaultCrossing, trigger: defaultTrigger, timeframe: chartTimeframe,
    });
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
    // Three boxed sections side by side, since the bottom panel is wide but short:
    // new alert on the left (widest), active alerts in the middle, fired alerts on the right.
    <div className="alerts-panel">
      <form className="alerts-col alerts-new" onSubmit={handleCreate}>
        <div className="alerts-heading">
          <span className="alerts-title">New alert</span>
          {(touched || draftEpic) && (
            <button type="button" onClick={resetForm} className="alerts-clear" title="Clear the form" aria-label="Cancel">
              Clear
            </button>
          )}
        </div>
        <div className="alerts-body alerts-form">
          <span className="alerts-field-label">Symbol</span>
          <span className="alerts-target">
            <span data-testid="alert-target-epic" className="alerts-sym">
              {targetEpic || 'Select a chart'}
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

          <label className="alerts-field-label" htmlFor="alerts-price-input">
            Alert price
          </label>
          <div className="alerts-price-stepper">
            <button
              type="button"
              className="alerts-step"
              aria-label="Lower the alert price"
              title={Number.isFinite(level) ? `Lower by ${alertPriceStep(level)}` : 'Lower the price'}
              onClick={() => nudge(-1)}
            >
              <Minus size={14} />
            </button>
            <input
              id="alerts-price-input"
              name="alertPrice"
              type="number"
              step="any"
              value={shownPrice}
              onChange={(e) => {
                setPrice(e.target.value);
                setTouched(true);
              }}
              className={`alerts-price-input${followsLive ? ' is-live' : ''}`}
              placeholder="Type a price"
              aria-label="Alert price"
              title={followsLive ? `Following the live ${defaultSide}. Type or use + and − to set your own.` : undefined}
            />
            <button
              type="button"
              className="alerts-step"
              aria-label="Raise the alert price"
              title={Number.isFinite(level) ? `Raise by ${alertPriceStep(level)}` : 'Raise the price'}
              onClick={() => nudge(1)}
            >
              <Plus size={14} />
            </button>
          </div>

          <Segmented label="Price to watch" options={SIDE_OPTIONS} value={defaultSide} onChange={setDefaultSide} />
          <Segmented label="How often" options={REPEATS} value={defaultRepeat} onChange={setDefaultRepeat} />
          <Segmented label="Direction" options={CROSSINGS} value={defaultCrossing} onChange={setDefaultCrossing} />
          <Segmented
            label={defaultTrigger === 'close' ? `Fires on (${timeframeLabel(chartTimeframe)})` : 'Fires on'}
            options={TRIGGERS}
            value={defaultTrigger}
            onChange={setDefaultTrigger}
          />

          <button type="submit" disabled={!canCreate} className="alerts-create">
            Create alert
          </button>
        </div>
      </form>

      <section className="alerts-col alerts-section" aria-label="Active alerts">
        <div className="alerts-heading">
          <span className="alerts-title">
            Active alerts <span className="alerts-count">{active.length}</span>
          </span>
        </div>
        <div className="alerts-body">
          {active.length === 0 ? (
            <div className="alerts-empty">
              No active alerts. Click + next to a chart&apos;s price axis, or type a price on the left.
            </div>
          ) : (
            <table className="alerts-table">
              <thead>
                <tr>
                  <th>Symbol</th>
                  <th>Alert at</th>
                  <th title="Which price fires the alert. Click a tag to switch.">Watches</th>
                  <th title="How often and which way. Click a tag to change it.">Fires</th>
                  <th>Now</th>
                  <th>Distance</th>
                  <th aria-label="Delete" />
                </tr>
              </thead>
              <tbody>{active.map(renderActive)}</tbody>
            </table>
          )}
        </div>
      </section>

      <section className="alerts-col alerts-section" aria-label="Fired alerts">
        <div className="alerts-heading">
          <span className="alerts-title">
            Fired <span className="alerts-count">{triggered.length}</span>
          </span>
          {triggered.length > 0 && (
            <button type="button" className="alerts-clear" onClick={clearTriggered}>
              Clear all
            </button>
          )}
        </div>
        <div className="alerts-body">
          {triggered.length === 0 ? (
            <div className="alerts-empty">Alerts that have fired show here.</div>
          ) : (
            <table className="alerts-table">
              <thead>
                <tr>
                  <th>Symbol</th>
                  <th>Alert at</th>
                  <th>Watched</th>
                  <th>Fired at</th>
                  <th>Time</th>
                  <th aria-label="Delete" />
                </tr>
              </thead>
              <tbody>{triggered.map(renderTriggered)}</tbody>
            </table>
          )}
        </div>
      </section>
    </div>
  );
};
