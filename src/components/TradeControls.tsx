import { useRef } from 'react';
import { toast } from 'sonner';
import { usePriceStore } from '../store/usePriceStore';
import { useTradeStore } from '../store/useTradeStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { usePricePrecision } from '../hooks/usePricePrecision';
import { buildOrderRequest, effectiveGuaranteedStop, ticketProblem, ORDER_SENT_TEXT, ONE_CLICK_GUARD_MS, type Side } from '../lib/orderTicket';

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
 * Each sends a market order with the size, stop loss, take profit and guaranteed
 * stop saved for this symbol in the order panel.
 */
export function TradeControls({ ticker }: TradeControlsProps) {
  const settings = useSettingsStore(state => state.orderSettings[ticker]);
  const priceData = usePriceStore((state) => state.prices[ticker]);
  const placeOrder = useTradeStore((state) => state.placeOrder);
  // Exact keys: a substring test would let US5000 disable US500.
  const isExecuting = useTradeStore((state) => SYMBOL_OPERATIONS.some(name => state.executingOperations?.has(`${name}_${ticker}`)));

  const bid = priceData?.bid;
  const ask = priceData?.ask;
  const precision = usePricePrecision(ticker, bid, ask);
  const bidTick = useTickDirection(bid);
  const askTick = useTickDirection(ask);

  const lastClickAt = useRef(0);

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
      size: settings?.tradeSize ?? 1,
      stopDistance: settings?.stopDistance ?? 0,
      takeProfitDistance: settings?.takeProfitDistance ?? 0,
      guaranteedStop: effectiveGuaranteedStop(settings),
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
  const spread = bid !== undefined && ask !== undefined ? Math.max(0, ask - bid).toFixed(precision) : null;
  const size = settings?.tradeSize ?? 1;
  const hasStop = (settings?.stopDistance ?? 0) > 0;

  return (
    <div className={`trade-controls ${isExecuting ? 'is-executing' : ''}`}>
      {!hasStop && (
        <span className="trade-no-stop" title="These buttons send orders with no stop loss. Set one in the order panel.">No SL</span>
      )}
      <div className="trade-ticket">
        <button
          type="button"
          className="trade-btn sell"
          disabled={isExecuting}
          aria-label={`Sell ${size} at ${formatPrice(bid)}`}
          title={`Sell ${size} at market`}
          onClick={() => handleOrder('SELL')}
        >
          <span key={`b-${bid}`} className={`trade-btn-price price-value bid ${bidTick ? `tick-${bidTick}` : ''}`}>{isExecuting ? '...' : formatPrice(bid)}</span>
        </button>

        {spread !== null && <span className="trade-spread" title="Spread">{spread}</span>}

        <button
          type="button"
          className="trade-btn buy"
          disabled={isExecuting}
          aria-label={`Buy ${size} at ${formatPrice(ask)}`}
          title={`Buy ${size} at market`}
          onClick={() => handleOrder('BUY')}
        >
          <span key={`a-${ask}`} className={`trade-btn-price price-value ask ${askTick ? `tick-${askTick}` : ''}`}>{isExecuting ? '...' : formatPrice(ask)}</span>
        </button>
      </div>
    </div>
  );
}
