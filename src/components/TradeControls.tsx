import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { usePriceStore } from '../store/usePriceStore';
import { useTradeStore } from '../store/useTradeStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { usePricePrecision } from '../hooks/usePricePrecision';
import { SizeEditor } from './SizeEditor';
import { sizeRules } from '../lib/instrumentClass';
import { useStopAtr } from '../store/useIndicatorBarsStore';
import { useInstrumentDetailsStore } from '../store/useInstrumentDetailsStore';
import { timeframeLabel } from '../store/useAlertStore';
import { buildOrderRequest, DEFAULT_ATR_MULTIPLE, DEFAULT_BRACKET_DEFAULTS, liveLimits, midPrice, orderRisk, resolveBrackets, sizeForOrder, spreadOf, ticketProblem, ORDER_SENT_TEXT, ONE_CLICK_GUARD_MS, type Side } from '../lib/orderTicket';
import { useSessionStore } from '../store/useSessionStore';
import { RiskSizeField, riskSummary } from './RiskSizeField';

/** The executingOperations keys (useTradeStore) that belong to one symbol. */
const SYMBOL_OPERATIONS = ['placeOrder', 'flattenSymbol', 'flattenHalf'];

/**
 * 'up' or 'down' for the move that produced `value`, so a price can flash once per
 * tick (the element is re-keyed on each price, restarting its CSS animation).
 */
function useTickDirection(value: number | undefined): 'up' | 'down' | null {
  const previous = useRef<number | undefined>(undefined);
  const direction = useRef<'up' | 'down' | null>(null);
  if (value !== previous.current) {
    direction.current = value !== undefined && previous.current !== undefined
      ? (value > previous.current ? 'up' : 'down')
      : null;
    previous.current = value;
  }
  return direction.current;
}

interface TradeControlsProps {
  ticker: string;
}

/**
 * The chart's one-click sell and buy buttons, showing only the bid and the ask.
 * Each sends a market order with the size saved for this symbol in the order panel.
 * To their left, a TP toggle sits above an SL toggle: when on, the order carries a take
 * profit or stop loss, sized from the points saved for the symbol or, with none saved,
 * from the automatic rule (stop = a percent of price plus the spread, target = stop x reward to risk).
 * To the right of BUY, the order size those buttons send; clicking it opens the same size
 * controls as the order panel (shared per symbol, so both always show the same size).
 */
export function TradeControls({ ticker }: TradeControlsProps) {
  const settings = useSettingsStore(state => state.orderSettings[ticker]);
  const bracketDefaults = { ...DEFAULT_BRACKET_DEFAULTS, ...useSettingsStore(state => state.bracketDefaults) };
  const updateOrderSettings = useSettingsStore(state => state.updateOrderSettings);
  const sizingRules = useSettingsStore(state => state.sizingRules);
  const environment = useSessionStore(state => state.environment);
  const priceData = usePriceStore((state) => state.prices[ticker]);
  // Shown dimmed until the first live quote. Orders below only ever use the live one.
  const lastKnown = usePriceStore((state) => state.lastKnown?.[ticker]);
  const shown = priceData ?? lastKnown;
  const notLive = !priceData && !!lastKnown;
  const placeOrder = useTradeStore((state) => state.placeOrder);
  // Exact keys: a substring test would let US5000 disable US500.
  const isExecuting = useTradeStore((state) => SYMBOL_OPERATIONS.some(name => state.executingOperations?.has(`${name}_${ticker}`)));

  const bid = priceData?.bid;
  const ask = priceData?.ask;
  const precision = usePricePrecision(ticker, shown?.bid, shown?.ask);
  const bidTick = useTickDirection(bid);
  const askTick = useTickDirection(ask);

  const lastClickAt = useRef(0);
  const [sizeOpen, setSizeOpen] = useState(false);
  const sizeRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!sizeOpen) return;
    const onDown = (e: MouseEvent) => { if (sizeRef.current && !sizeRef.current.contains(e.target as Node)) setSizeOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSizeOpen(false); };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey); };
  }, [sizeOpen]);
  const stopAtr = useStopAtr(ticker);
  const brackets = resolveBrackets(settings, bracketDefaults, midPrice(bid, ask), precision, spreadOf(bid, ask), stopAtr);
  // Fixed size for the symbol, or the shares that lose the dollar risk at this stop.
  const steps = sizeRules(useInstrumentDetailsStore((state) => state.details[ticker]));
  const { size, sizedByRisk, riskDollars, minSize } = sizeForOrder(settings?.tradeSize ?? 1, sizingRules, brackets.stopDistance, 1, steps);
  const risk = orderRisk(size, brackets.stopDistance, brackets.takeProfitDistance);

  const handleOrder = (direction: Side) => {
    // A double-click must never send two orders. The broker can answer before the second click
    // lands, re-enabling the button, so a second click this soon after the last order is ignored
    // (on either button, so a slip from SELL onto BUY is caught too), and the trader is told.
    const now = Date.now();
    if (now - lastClickAt.current < ONE_CLICK_GUARD_MS) {
      toast.info('Second click ignored: only one order was sent.', { id: `double-click-${ticker}` });
      return;
    }

    const ticket = {
      epic: ticker,
      direction,
      type: 'MARKET' as const,
      size,
      sizedByRisk,
      riskDollars,
      minSize,
      stopByAtr: bracketDefaults.stopBy === 'atr',
      ...liveLimits(environment, sizingRules),
      stopDistance: brackets.stopDistance,
      takeProfitDistance: brackets.takeProfitDistance,
      guaranteedStop: brackets.guaranteedStop,
      stopOn: brackets.stopOn,
      targetOn: brackets.targetOn,
      bid,
      ask,
      quoteReceivedAt: priceData?.receivedAt,
    };
    const problem = ticketProblem(ticket);
    if (problem) {
      toast.error(problem);
      return;
    }
    lastClickAt.current = now;
    try {
      const promise = placeOrder(buildOrderRequest(ticket));
      toast.promise(promise, {
        loading: `Sending MARKET ${direction}...`,
        success: ORDER_SENT_TEXT,
        error: (err) => err?.message || 'Placement Failed',
      });
    } catch (error: any) {
      toast.error(error?.message || 'Failed to place order');
    }
  };

  const formatPrice = (p?: number) => (p === undefined || p === null ? '---' : p.toFixed(precision));
  const spread = shown ? Math.max(0, shown.ask - shown.bid).toFixed(precision) : null;
  const marketTitle = (side: string) => (notLive ? `Last known price: ${side} works once a live price arrives` : `${side} ${size} at market`);
  const fmtDistance = (d: number) => (d > 0 ? d.toFixed(precision) : '--');
  // Turning the stop off also turns the guaranteed stop off, so it can't come back on unseen.
  const toggleStop = () => updateOrderSettings(ticker, brackets.stopOn ? { stopOn: false, guaranteedStop: false } : { stopOn: true });
  const toggleTarget = () => updateOrderSettings(ticker, { targetOn: !brackets.targetOn });
  const byAtr = bracketDefaults.stopBy === 'atr';
  const stopHow = brackets.stopAuto
    ? byAtr
      ? `${bracketDefaults.atrMultiple ?? DEFAULT_ATR_MULTIPLE} x the ${timeframeLabel(bracketDefaults.atrTimeframe ?? '5min')} ATR${stopAtr ? ` of ${stopAtr.toFixed(precision)}` : ', still loading'}${brackets.spreadAllowance > 0 ? ` + spread ${brackets.spreadAllowance.toFixed(precision)}` : ''}`
      : `${bracketDefaults.stopPercent}% of price${brackets.spreadAllowance > 0 ? ` + spread ${brackets.spreadAllowance.toFixed(precision)}` : ''}, so ${bracketDefaults.stopPercent}% beyond the closing price`
    : 'points set in the order panel';
  const targetHow = brackets.targetAuto ? `${bracketDefaults.rewardRisk} x the stop` : 'points set in the order panel';

  return (
    <div className={`trade-controls ${isExecuting ? 'is-executing' : ''} ${String(size).length > 3 ? 'has-long-size' : ''}`}>
      <div className="trade-brackets" role="group" aria-label="SL and TP toggles">
        <button
          type="button"
          className={`trade-bracket target ${brackets.targetOn ? 'is-on' : ''}`}
          aria-pressed={brackets.targetOn}
          title={brackets.targetOn
            ? `Take profit on: ${fmtDistance(brackets.takeProfitDistance)} from the fill (${targetHow}). Click to turn off.`
            : 'No take profit. Click to add one to the buy and sell buttons.'}
          onClick={toggleTarget}
        >
          {brackets.targetOn ? `TP ${fmtDistance(brackets.takeProfitDistance)}` : 'No TP'}
        </button>
        <button
          type="button"
          className={`trade-bracket stop ${brackets.stopOn ? 'is-on' : ''}`}
          aria-pressed={brackets.stopOn}
          title={brackets.stopOn
            ? `Stop loss on: ${fmtDistance(brackets.stopDistance)} from the fill (${stopHow}). Click to turn off.`
            : 'No stop loss. Click to add one to the buy and sell buttons.'}
          onClick={toggleStop}
        >
          {brackets.stopOn ? `SL ${fmtDistance(brackets.stopDistance)}` : 'No SL'}
        </button>
      </div>
      <div className="trade-ticket">
        <button
          type="button"
          className="trade-btn sell"
          disabled={isExecuting}
          aria-label={`Sell ${size} at ${formatPrice(shown?.bid)}`}
          title={marketTitle('Sell')}
          onClick={() => handleOrder('SELL')}
        >
          <span key={`b-${bid}`} className={`trade-btn-price price-value bid ${bidTick ? `tick-${bidTick}` : ''} ${notLive ? 'is-last-known' : ''}`}>{isExecuting ? '...' : formatPrice(shown?.bid)}</span>
        </button>

        {spread !== null && <span className="trade-spread" title="Spread">{spread}</span>}

        <button
          type="button"
          className="trade-btn buy"
          disabled={isExecuting}
          aria-label={`Buy ${size} at ${formatPrice(shown?.ask)}`}
          title={marketTitle('Buy')}
          onClick={() => handleOrder('BUY')}
        >
          <span key={`a-${ask}`} className={`trade-btn-price price-value ask ${askTick ? `tick-${askTick}` : ''} ${notLive ? 'is-last-known' : ''}`}>{isExecuting ? '...' : formatPrice(shown?.ask)}</span>
        </button>
      </div>
      <div className="trade-size-wrap" ref={sizeRef}>
        <button
          type="button"
          className={`trade-size ${size > 0 ? '' : 'is-empty'} ${sizeOpen ? 'is-open' : ''} ${sizedByRisk ? 'is-risk' : ''}`}
          aria-label={`Order size ${size}`}
          aria-expanded={sizeOpen}
          title={`${sizedByRisk ? `Sized by a $${sizingRules.riskDollars} risk. ` : ''}Size the sell and buy buttons send${risk ? ` (${riskSummary(risk)})` : ''}. Click to change it.`}
          onClick={() => setSizeOpen((open) => !open)}
        >
          {size}
        </button>
        {sizeOpen && (
          <div className="trade-size-menu" role="dialog" aria-label={`Order size for ${ticker}`}>
            <div className="order-field">
              {sizingRules.byRisk ? (
                <RiskSizeField inputId={`chart-risk-${ticker}`} size={size} minSize={minSize} />
              ) : (
                <>
                  <label htmlFor={`chart-size-${ticker}`}>Size</label>
                  <SizeEditor epic={ticker} inputId={`chart-size-${ticker}`} />
                </>
              )}
            </div>
            {risk && <small className="order-hint" data-testid="chart-risk-summary">{riskSummary(risk)}</small>}
          </div>
        )}
      </div>
    </div>
  );
}
