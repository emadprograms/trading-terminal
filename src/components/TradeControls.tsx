import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import { toast } from 'sonner';
import { usePriceStore } from '../store/usePriceStore';
import { useTradeStore } from '../store/useTradeStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { OrderType } from '../types/trade';
import type { Position } from '../types/trade';
import { usePricePrecision } from '../hooks/usePricePrecision';

/** The executingOperations keys (useTradeStore) that belong to one symbol. */
const SYMBOL_OPERATIONS = ['placeOrder', 'flattenSymbol', 'flattenHalf'];

const NO_POSITIONS: Position[] = [];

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

export function TradeControls({ ticker }: TradeControlsProps) {
  const settings = useSettingsStore(state => state.orderSettings[ticker]);
  const tradeSize = settings?.tradeSize ?? 1;
  const stopDistance = settings?.stopDistance ?? 0;
  const guaranteedStop = settings?.guaranteedStop ?? false;
  const updateSettings = useSettingsStore(state => state.updateOrderSettings);

  const setTradeSize = (val: number) => updateSettings(ticker, { tradeSize: val });
  const setStopDistance = (val: number) => updateSettings(ticker, { stopDistance: val });
  const setGuaranteedStop = (val: boolean) => updateSettings(ticker, { guaranteedStop: val });

  const [orderType, setOrderType] = useState<OrderType>('MARKET');
  const [level, setLevel] = useState<number>(0);

  const priceData = usePriceStore((state) => state.prices[ticker]);
  const placeOrder = useTradeStore((state) => state.placeOrder);
  // Exact keys: a substring test would let US5000 disable US500.
  const isExecuting = useTradeStore((state) => SYMBOL_OPERATIONS.some(name => state.executingOperations?.has(`${name}_${ticker}`)));

  const bid = priceData?.bid;
  const ask = priceData?.ask;
  const precision = usePricePrecision(ticker, bid, ask);
  const bidTick = useTickDirection(bid);
  const askTick = useTickDirection(ask);

  // Open PnL for this symbol, shown at the right end of the bar.
  const positions = useTradeStore((state) => state.positions) ?? NO_POSITIONS;
  const tickerPositions = useMemo(() => positions.filter(p => p.epic === ticker), [positions, ticker]);
  const unrealizedPnL = useMemo(() => {
    if (bid === undefined || ask === undefined) return 0;
    return tickerPositions.reduce((total, pos) => {
      const current = pos.direction === 'BUY' ? bid : ask;
      const perUnit = pos.direction === 'BUY' ? current - pos.entryPrice : pos.entryPrice - current;
      return total + perUnit * pos.size;
    }, 0);
  }, [tickerPositions, bid, ask]);

  // Sync level with price when switching to LIMIT if level is 0
  const handleTypeChange = (type: OrderType) => {
    setOrderType(type);
    if (type !== 'MARKET' && level === 0) {
      setLevel(type === 'LIMIT' ? (ask || 0) : (bid || 0));
    }
  };

  const handleOrder = async (direction: 'BUY' | 'SELL') => {
    try {
      const promise = placeOrder({
        epic: ticker,
        size: tradeSize,
        direction,
        type: orderType,
        level: orderType === 'MARKET' ? undefined : level,
        stopDistance: stopDistance || undefined,
        guaranteedStop,
        bid,
        ofr: ask
      });

      toast.promise(promise, {
        loading: `Placing ${orderType} ${direction}...`,
        success: 'Order Submitted',
        error: (err) => err.message || 'Placement Failed'
      });
    } catch (error: any) {
      toast.error(error.message || 'Failed to place order');
    }
  };

  const formatPrice = (p?: number) => (p === undefined || p === null ? '---' : p.toFixed(precision));
  const spread = bid !== undefined && ask !== undefined ? Math.max(0, ask - bid).toFixed(precision) : null;

  const gslId = React.useId();
  const menuId = React.useId();

  // Order type, stop loss and GSL live in a small menu behind the order chip.
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') setMenuOpen(false); };
    window.addEventListener('mousedown', onMouseDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onMouseDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  const TYPE_SHORT: Record<string, string> = { MARKET: 'MKT', LIMIT: 'LMT', STOP: 'STP' };
  const orderSummary = [
    orderType === 'MARKET' ? 'MKT' : `${TYPE_SHORT[orderType] ?? orderType} @ ${level}`,
    stopDistance ? `SL ${stopDistance}` : 'No SL',
    ...(guaranteedStop ? ['GSL'] : []),
  ].join(' · ');

  return (
    <div className={`trade-controls ${isExecuting ? 'is-executing' : ''}`}>
      <div className="trade-ticket">
        <button
          type="button"
          className="trade-btn sell"
          disabled={isExecuting}
          onClick={() => handleOrder('SELL')}
        >
          <span className="trade-btn-label">SELL</span>
          <span key={`b-${bid}`} className={`trade-btn-price price-value bid ${bidTick ? `tick-${bidTick}` : ''}`}>{isExecuting ? '...' : formatPrice(bid)}</span>
        </button>

        {spread !== null && <span className="trade-spread" title="Spread">{spread}</span>}

        <button
          type="button"
          className="trade-btn buy"
          disabled={isExecuting}
          onClick={() => handleOrder('BUY')}
        >
          <span className="trade-btn-label">BUY</span>
          <span key={`a-${ask}`} className={`trade-btn-price price-value ask ${askTick ? `tick-${askTick}` : ''}`}>{isExecuting ? '...' : formatPrice(ask)}</span>
        </button>
      </div>

      <label className="trade-field trade-size" title="Size">
        <span className="trade-field-label">Size</span>
        <input
          type="number"
          value={tradeSize}
          onChange={(e) => setTradeSize(Number(e.target.value))}
          style={{ width: '40px' }}
        />
      </label>

      <div className="order-menu" ref={menuRef}>
        <button
          type="button"
          className={`order-chip ${menuOpen ? 'active' : ''} ${orderType !== 'MARKET' || stopDistance ? 'has-settings' : ''}`}
          aria-haspopup="dialog"
          aria-expanded={menuOpen}
          aria-controls={menuId}
          title="Order settings"
          onClick={() => setMenuOpen(open => !open)}
        >
          <span className="order-chip-text">{orderSummary}</span>
          <ChevronDown size={13} aria-hidden="true" />
        </button>

        <div className="order-popover" id={menuId} role="dialog" aria-label="Order settings" hidden={!menuOpen}>
          <div className="order-type-seg" role="group" aria-label="Order type">
            {(['MARKET', 'LIMIT', 'STOP'] as OrderType[]).map(type => (
              <button
                key={type}
                type="button"
                className={orderType === type ? 'active' : ''}
                aria-pressed={orderType === type}
                onClick={() => handleTypeChange(type)}
              >
                {type.charAt(0) + type.slice(1).toLowerCase()}
              </button>
            ))}
          </div>

          {orderType !== 'MARKET' && (
            <label className="order-field">
              <span>{orderType === 'LIMIT' ? 'Limit price' : 'Stop price'}</span>
              <input
                type="number"
                step="0.00001"
                value={level}
                onChange={(e) => setLevel(Number(e.target.value))}
              />
            </label>
          )}

          <label className="order-field">
            <span>Stop loss distance</span>
            <input
              type="number"
              value={stopDistance || ''}
              onChange={(e) => setStopDistance(Number(e.target.value))}
              placeholder="Points"
            />
          </label>

          <label className="order-toggle" htmlFor={gslId}>
            <input
              type="checkbox"
              id={gslId}
              checked={guaranteedStop}
              onChange={(e) => setGuaranteedStop(e.target.checked)}
            />
            <span className="order-toggle-track" aria-hidden="true"><span className="order-toggle-thumb" /></span>
            Guaranteed stop
          </label>
        </div>
      </div>

      {tickerPositions.length > 0 && (
        <div className={`pnl-chip ${unrealizedPnL >= 0 ? 'positive' : 'negative'}`} title="Unrealized PnL">
          <span className="pnl-chip-label">PnL</span>
          <span className="pnl-chip-value">{unrealizedPnL > 0 ? '+' : ''}{unrealizedPnL.toFixed(2)}</span>
        </div>
      )}
    </div>
  );
}
