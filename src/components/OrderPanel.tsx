import React, { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ChevronRight, ChevronLeft, Minus, Plus } from 'lucide-react';
import { usePriceStore } from '../store/usePriceStore';
import { useTradeStore } from '../store/useTradeStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { usePricePrecision } from '../hooks/usePricePrecision';
import { useSelectedChartEpic } from '../hooks/useSelectedChartEpic';
import { bracketPrices, buildOrderRequest, effectiveGuaranteedStop, submitLabel, ticketProblem, ORDER_SENT_TEXT, ONE_CLICK_GUARD_MS, type Side } from '../lib/orderTicket';
import type { OrderType, Position } from '../types/trade';

const NO_POSITIONS: Position[] = [];
/** The executingOperations keys (useTradeStore) that belong to one symbol. */
const SYMBOL_OPERATIONS = ['placeOrder', 'flattenSymbol', 'flattenHalf'];
const SIZE_PRESETS = [1, 2, 5, 10];
const ORDER_TYPES: { value: OrderType; label: string }[] = [
  { value: 'MARKET', label: 'Market' },
  { value: 'LIMIT', label: 'Limit' },
  { value: 'STOP', label: 'Stop' },
];

/**
 * Order panel on the right of the terminal, for the selected chart's symbol.
 * Size, stop loss, take profit and guaranteed stop are saved per symbol and are
 * also what the chart's sell and buy price buttons send with a market order.
 */
export function OrderPanel() {
  const open = useSettingsStore((s) => s.orderPanelOpen);
  const epic = useSelectedChartEpic();
  const setOpen = useSettingsStore((s) => s.setOrderPanelOpen);

  if (!open) {
    return (
      <aside className="order-panel is-collapsed" aria-label="Order panel">
        <button type="button" className="order-panel-toggle" aria-label="Open order panel" aria-expanded={false} onClick={() => setOpen(true)}>
          <ChevronLeft size={16} aria-hidden="true" />
        </button>
        <span className="order-panel-rail-label" aria-hidden="true">Order</span>
      </aside>
    );
  }
  // Keyed on the symbol: side, order type and the limit/stop price start fresh for each chart,
  // so a price typed for one symbol can never be sent as an order on another.
  return <OrderPanelBody key={epic || 'none'} epic={epic} onCollapse={() => setOpen(false)} />;
}

function OrderPanelBody({ epic, onCollapse }: { epic: string; onCollapse: () => void }) {
  const settings = useSettingsStore((s) => (epic ? s.orderSettings[epic] : undefined));
  const updateSettings = useSettingsStore((s) => s.updateOrderSettings);
  const size = settings?.tradeSize ?? 1;
  const stopDistance = settings?.stopDistance ?? 0;
  const takeProfitDistance = settings?.takeProfitDistance ?? 0;
  // A guaranteed stop only counts while there is a stop.
  const guaranteedStop = effectiveGuaranteedStop(settings);
  const save = (patch: Parameters<typeof updateSettings>[1]) => { if (epic) updateSettings(epic, patch); };

  const [side, setSide] = useState<Side>('BUY');
  const [orderType, setOrderType] = useState<OrderType>('MARKET');
  const [levelText, setLevelText] = useState('');

  const price = usePriceStore((s) => (epic ? s.prices[epic] : undefined));
  const bid = price?.bid;
  const ask = price?.ask;
  const precision = usePricePrecision(epic, bid, ask);
  const fmt = (p?: number) => (p === undefined ? '---' : p.toFixed(precision));

  const placeOrder = useTradeStore((s) => s.placeOrder);
  // Exact keys: a substring test would let US5000 disable US500.
  const isPlacing = useTradeStore((s) => !!epic && SYMBOL_OPERATIONS.some((name) => s.executingOperations?.has(`${name}_${epic}`)));
  const positions = useTradeStore((s) => s.positions) ?? NO_POSITIONS;
  const symbolPositions = useMemo(() => positions.filter((p) => p.epic === epic), [positions, epic]);
  const pnlOf = (p: Position) => {
    if (bid === undefined || ask === undefined) return undefined;
    return (p.direction === 'BUY' ? bid - p.entryPrice : p.entryPrice - ask) * p.size;
  };
  const totalPnl = symbolPositions.reduce((sum, p) => sum + (pnlOf(p) ?? 0), 0);

  const level = orderType === 'MARKET' ? undefined : Number(levelText) || undefined;
  const ticket = { epic, direction: side, type: orderType, size, level, stopDistance, takeProfitDistance, guaranteedStop, bid, ask, quoteReceivedAt: price?.receivedAt };
  const problem = ticketProblem(ticket);
  const { stopPrice, targetPrice } = bracketPrices(ticket);

  const chooseType = (type: OrderType) => {
    setOrderType(type);
    // Start a working order at the price it would fill at now, so it only needs nudging.
    if (type !== 'MARKET' && !levelText) {
      const start = side === 'BUY' ? ask : bid;
      if (start !== undefined) setLevelText(start.toFixed(precision));
    }
  };

  const lastSubmitAt = useRef(0);
  const submit = () => {
    // A double-click must never send two orders, even if the broker answered before the second click.
    const now = Date.now();
    if (now - lastSubmitAt.current < ONE_CLICK_GUARD_MS) {
      toast.info('Second click ignored: only one order was sent.', { id: `double-click-panel-${epic}` });
      return;
    }
    // Checked again at the click: the quote may have gone stale since the last render.
    const problemNow = ticketProblem({ ...ticket, now });
    if (problemNow) {
      toast.error(problemNow);
      return;
    }
    lastSubmitAt.current = now;
    const promise = placeOrder(buildOrderRequest(ticket));
    toast.promise(promise, {
      loading: `Sending ${submitLabel(ticket)}...`,
      success: ORDER_SENT_TEXT,
      error: (err) => err?.message || 'Placement Failed',
    });
  };

  const numberField = (value: number) => (value > 0 ? String(value) : '');

  return (
    <aside className="order-panel" aria-label="Order panel">
      <div className="order-panel-head">
        <div className="order-panel-title">
          <span className="order-panel-symbol">{epic || 'No chart selected'}</span>
          <span className="order-panel-sub">Order</span>
        </div>
        <button type="button" className="order-panel-toggle" aria-label="Collapse order panel" aria-expanded={true} onClick={onCollapse}>
          <ChevronRight size={16} aria-hidden="true" />
        </button>
      </div>

      <div className="order-panel-scroll">
        <div className="order-side" role="group" aria-label="Side">
          <button type="button" className={`order-side-btn sell ${side === 'SELL' ? 'active' : ''}`} aria-pressed={side === 'SELL'} onClick={() => setSide('SELL')}>
            <span className="order-side-word">Sell</span>
            <span className="order-side-price">{fmt(bid)}</span>
          </button>
          <button type="button" className={`order-side-btn buy ${side === 'BUY' ? 'active' : ''}`} aria-pressed={side === 'BUY'} onClick={() => setSide('BUY')}>
            <span className="order-side-word">Buy</span>
            <span className="order-side-price">{fmt(ask)}</span>
          </button>
        </div>
        {bid !== undefined && ask !== undefined && (
          <div className="order-spread">Spread {Math.max(0, ask - bid).toFixed(precision)}</div>
        )}

        <div className="order-type-seg" role="group" aria-label="Order type">
          {ORDER_TYPES.map((t) => (
            <button key={t.value} type="button" className={orderType === t.value ? 'active' : ''} aria-pressed={orderType === t.value} onClick={() => chooseType(t.value)}>
              {t.label}
            </button>
          ))}
        </div>

        {orderType !== 'MARKET' && (
          <label className="order-field">
            <span>{orderType === 'LIMIT' ? 'Limit price' : 'Stop price'}</span>
            <input type="number" step="0.00001" inputMode="decimal" value={levelText} onChange={(e) => setLevelText(e.target.value)} />
          </label>
        )}

        <div className="order-field">
          <label htmlFor="order-size">Size</label>
          <div className="order-stepper">
            <button type="button" aria-label="Decrease size" onClick={() => save({ tradeSize: Math.max(0, +(size - 1).toFixed(4)) })}><Minus size={14} aria-hidden="true" /></button>
            <input id="order-size" type="number" min={0} value={size} onChange={(e) => save({ tradeSize: Number(e.target.value) })} />
            <button type="button" aria-label="Increase size" onClick={() => save({ tradeSize: +(size + 1).toFixed(4) })}><Plus size={14} aria-hidden="true" /></button>
          </div>
          <div className="order-presets" role="group" aria-label="Size presets">
            {SIZE_PRESETS.map((n) => (
              <button key={n} type="button" className={size === n ? 'active' : ''} onClick={() => save({ tradeSize: n })}>{n}</button>
            ))}
          </div>
        </div>

        <label className="order-field">
          <span>Stop loss (points)</span>
          <input type="number" min={0} placeholder="Off" value={numberField(stopDistance)} onChange={(e) => {
            const next = Number(e.target.value) || 0;
            // Clearing the stop also turns the guaranteed stop off, so it can't stay stuck on.
            save(next > 0 ? { stopDistance: next } : { stopDistance: 0, guaranteedStop: false });
          }} />
          {stopPrice !== undefined && <small className="order-hint loss">Stop at {stopPrice.toFixed(precision)}</small>}
        </label>

        <label className="order-field">
          <span>Take profit (points)</span>
          <input type="number" min={0} placeholder="Off" value={numberField(takeProfitDistance)} onChange={(e) => save({ takeProfitDistance: Number(e.target.value) || 0 })} />
          {targetPrice !== undefined && <small className="order-hint gain">Target at {targetPrice.toFixed(precision)}</small>}
        </label>

        <label className={`order-toggle ${stopDistance > 0 ? '' : 'is-disabled'}`}>
          <input type="checkbox" checked={guaranteedStop} disabled={!(stopDistance > 0)} onChange={(e) => save({ guaranteedStop: e.target.checked })} />
          <span className="order-toggle-track" aria-hidden="true"><span className="order-toggle-thumb" /></span>
          Guaranteed stop
        </label>

        {problem && <p className="order-problem" role="status">{problem}</p>}

        <button type="button" className={`order-submit ${side === 'BUY' ? 'buy' : 'sell'}`} disabled={!!problem || isPlacing} onClick={submit}>
          {isPlacing ? 'Placing...' : submitLabel(ticket)}
        </button>
        <p className="order-note">The chart's sell and buy price buttons send a market order with this size, stop and target.</p>

        <div className="order-positions">
          <div className="order-positions-head">
            <span>Open positions</span>
            {symbolPositions.length > 0 && (
              <span className={totalPnl >= 0 ? 'gain' : 'loss'}>{totalPnl > 0 ? '+' : ''}{totalPnl.toFixed(2)}</span>
            )}
          </div>
          {symbolPositions.length === 0 ? (
            <p className="order-empty">No open positions in {epic || 'this symbol'}.</p>
          ) : (
            <ul>
              {symbolPositions.map((p) => {
                const pnl = pnlOf(p);
                return (
                  <li key={p.dealId}>
                    <span><span className={p.direction === 'BUY' ? 'buy-word' : 'sell-word'}>{p.direction === 'BUY' ? 'Buy' : 'Sell'}</span> {p.size} @ {p.entryPrice.toFixed(precision)}</span>
                    <span className={pnl !== undefined && pnl < 0 ? 'loss' : 'gain'}>{pnl === undefined ? '---' : `${pnl > 0 ? '+' : ''}${pnl.toFixed(2)}`}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </aside>
  );
}
