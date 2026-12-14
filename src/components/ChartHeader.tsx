import React, { useState, useRef, useEffect } from 'react';
import { Maximize2, Minimize2, Search, ChevronDown, Clock, Minus, Square, Trash2, Settings } from 'lucide-react';
import { BORDER_COLORS, DrawType, GroupColor, Timeframe } from '../types';
import { usePriceStore } from '../store/usePriceStore';
import { useTradeStore } from '../store/useTradeStore';
import { useWatchlistStore } from '../store/useWatchlistStore';
import { useSettingsStore } from '../store/useSettingsStore';
import { usePricePrecision } from '../hooks/usePricePrecision';

/**
 * 'up' or 'down' for the move that produced `value`, so the quote can flash once
 * per tick (the element is re-keyed on each price, restarting its CSS animation).
 */
function useTickDirection(value: number | undefined): 'up' | 'down' | null {
  const previous = useRef<number | undefined>(undefined);
  const direction = useRef<'up' | 'down' | null>(null);
  if (value !== previous.current) {
    if (value !== undefined && previous.current !== undefined) {
      direction.current = value > previous.current ? 'up' : 'down';
    } else {
      direction.current = null;
    }
    previous.current = value;
  }
  return direction.current;
}

interface ChartHeaderProps {
  ticker: string;
  setTicker: (t: string) => void;
  timeframe: Timeframe;
  setTimeframe: (tf: Timeframe) => void;
  showEth: boolean;
  setShowEth: (v: boolean) => void;
  showVP: boolean;
  setShowVP: (v: boolean) => void;
  isDrawingMode: boolean;
  setIsDrawingMode: (v: boolean) => void;
  drawType: DrawType;
  setDrawType: (t: DrawType) => void;
  groupColor: GroupColor;
  onGroupChange?: (color: GroupColor) => void;
  onTickerChange?: (ticker: string) => void;
  onUpdateDrawings: (ticker: string, type: 'rays' | 'rects', items: []) => void;
  isMaximized: boolean;
  onToggleMaximize: () => void;
  onSelect?: () => void;
}

export function ChartHeader({
  ticker, setTicker, timeframe, setTimeframe, showEth, setShowEth, showVP, setShowVP,
  isDrawingMode, setIsDrawingMode, drawType, setDrawType, groupColor,
  onGroupChange, onTickerChange, onUpdateDrawings, isMaximized, onToggleMaximize,
  onSelect
}: ChartHeaderProps) {
  const [isTickerOpen, setIsTickerOpen] = useState(false);
  const [isTfOpen, setIsTfOpen] = useState(false);
  const [isGroupOpen, setIsGroupOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [tickerSearch, setTickerSearch] = useState('');
  const price = usePriceStore((state) => state.prices[ticker]);
  const precision = usePricePrecision(ticker, price?.bid, price?.ask);
  const bidTick = useTickDirection(price?.bid);
  const askTick = useTickDirection(price?.ask);
  const positions = useTradeStore((state) => state.positions);
  const historyLookbackDays = useTradeStore((state) => state.historyLookbackDays);
  const setHistoryLookbackDays = useTradeStore((state) => state.setHistoryLookbackDays);
  const watchlistSymbols = useWatchlistStore((state) => state.symbols);
  const priceLinesSetting = useSettingsStore((state) => state.chartSettings[ticker]?.priceLines || 'both');
  const updateChartSettings = useSettingsStore((state) => state.updateChartSettings);

  const tickerPositions = positions.filter(p => p.epic === ticker);
  const unrealizedPnL = React.useMemo(() => {
    if (!price) return 0;
    return tickerPositions.reduce((total, pos) => {
      const currentPrice = pos.direction === 'BUY' ? price.bid : price.ask;
      const pnlPerUnit = pos.direction === 'BUY' 
        ? currentPrice - pos.entryPrice 
        : pos.entryPrice - currentPrice;
      return total + (pnlPerUnit * pos.size);
    }, 0);
  }, [tickerPositions, price]);

  const tickerRef = useRef<HTMLDivElement>(null);
  const tfRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (tickerRef.current && !tickerRef.current.contains(target)) setIsTickerOpen(false);
      if (tfRef.current && !tfRef.current.contains(target)) setIsTfOpen(false);
      if (groupRef.current && !groupRef.current.contains(target)) setIsGroupOpen(false);
      if (settingsRef.current && !settingsRef.current.contains(target)) setIsSettingsOpen(false);
    };
    window.addEventListener('mousedown', handleClick);
    return () => window.removeEventListener('mousedown', handleClick);
  }, []);

  const filteredTickers = watchlistSymbols.filter(t => t.toLowerCase().includes(tickerSearch.toLowerCase()));

  const GROUP_RGB: Record<Exclude<GroupColor, 'none'>, string> = {
    red: '239, 83, 80',
    blue: '66, 165, 245',
    green: '38, 166, 154',
    yellow: '255, 202, 40'
  };

  return (
    <div className="chart-header" onClick={() => onSelect?.()}>
      <div className="chart-controls">
        
        {/* ZONE A: PRIMARY CONTROLS */}
        <div className="custom-dropdown-container" ref={tickerRef}>
          <div 
            className={`custom-select ${isTickerOpen ? 'active' : ''}`} 
            onClick={() => {
              setIsTickerOpen(!isTickerOpen);
            }}
          >
            <Search size={14} className="text-secondary" />
            <span style={{fontWeight: '700'}}>{ticker}</span>
            <ChevronDown size={14} className="text-secondary" />
          </div>
          
          {isTickerOpen && (
            <div className="dropdown-menu">
              <div className="dropdown-search">
                <input 
                  autoFocus 
                  placeholder="Search symbols..." 
                  value={tickerSearch} 
                  onChange={(e) => setTickerSearch(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && filteredTickers.length > 0) {
                      if (onTickerChange) onTickerChange(filteredTickers[0]);
                      setIsTickerOpen(false);
                      setTickerSearch('');
                    }
                  }}
                />
              </div>
              <div className="dropdown-items">
                {filteredTickers.map(t => (
                  <div 
                    key={t} 
                    className={`dropdown-item ${t === ticker ? 'selected' : ''}`}
                    onClick={() => {
                      setTicker(t);
                      if (onTickerChange) {
                        onTickerChange(t);
                      }
                      setIsTickerOpen(false);
                      setTickerSearch('');
                    }}
                  >
                    {t}
                  </div>
                ))}
                {filteredTickers.length === 0 && <div className="dropdown-item" style={{opacity: 0.5}}>No results</div>}
              </div>
            </div>
          )}
        </div>

        {/* LIVE PRICE DISPLAY */}
        <div className="live-price-display">
          {!price ? (
            <span className="quote-connecting">Connecting…</span>
          ) : (
            <div className="quote-pill" title="Bid / spread / ask">
              <div className="quote-side">
                <span className="price-label">BID</span>
                <span key={`b-${price.bid}`} className={`price-value bid ${bidTick ? `tick-${bidTick}` : ''}`}>{price.bid.toFixed(precision)}</span>
              </div>
              <span className="quote-spread" title="Spread">{Math.max(0, price.ask - price.bid).toFixed(precision)}</span>
              <div className="quote-side">
                <span className="price-label">ASK</span>
                <span key={`a-${price.ask}`} className={`price-value ask ${askTick ? `tick-${askTick}` : ''}`}>{price.ask.toFixed(precision)}</span>
              </div>
            </div>
          )}

          {tickerPositions.length > 0 && (
            <div className={`pnl-chip ${unrealizedPnL >= 0 ? 'positive' : 'negative'}`} title="Unrealized PnL">
              <span className="pnl-chip-label">PnL</span>
              <span className="pnl-chip-value">{unrealizedPnL > 0 ? '+' : ''}{unrealizedPnL.toFixed(2)}</span>
            </div>
          )}
        </div>

        <div className="custom-dropdown-container" ref={tfRef}>
          <div 
            className={`custom-select ${isTfOpen ? 'active' : ''}`} 
            onClick={() => {
              setIsTfOpen(!isTfOpen);
            }}
          >
            <Clock size={14} className="text-secondary" />
            <span>{timeframe.replace('min', 'm')}</span>
            <ChevronDown size={14} className="text-secondary" />
          </div>
          
          {isTfOpen && (
            <div className="dropdown-menu" style={{minWidth: '100px'}}>
              <div className="dropdown-items">
                {(['1min', '5min', '15min', '30min', '1H', '1D'] as Timeframe[]).map(tf => (
                  <div 
                    key={tf} 
                    className={`dropdown-item ${tf === timeframe ? 'selected' : ''}`}
                    onClick={() => {
                      setTimeframe(tf);
                      setIsTfOpen(false);
                    }}
                  >
                    {tf.replace('min', 'm')}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* ZONE B: SETTINGS DROPDOWN (ICON ONLY) */}
        <div className="custom-dropdown-container" ref={settingsRef}>
          <div 
            className={`custom-select icon-only ${isSettingsOpen ? 'active' : ''} ${isDrawingMode ? 'active-drawing' : ''}`}
            onClick={() => {
              setIsSettingsOpen(!isSettingsOpen);
            }}
            title="Settings & Tools"
          >
            <Settings size={16} className={isSettingsOpen || isDrawingMode ? 'text-primary' : 'text-secondary'} />
            <ChevronDown size={12} className="text-secondary" style={{marginLeft: '-2px'}} />
          </div>

          {isSettingsOpen && (
            <div className="dropdown-menu" style={{minWidth: '200px'}}>
              <div className="dropdown-section">
                <div className="dropdown-section-label">Analysis</div>
                <div 
                  className={`dropdown-item ${showEth ? 'active' : ''}`}
                  onClick={() => {
                    setShowEth(!showEth);
                    setIsSettingsOpen(false);
                  }}
                >
                  <span>Extended Hours (ETH)</span>
                  <div className={`switch-track ${showEth ? 'active' : ''}`} style={{zoom: 0.8}}>
                    <div className="switch-thumb" />
                  </div>
                </div>
                <div 
                  className={`dropdown-item ${showVP ? 'active' : ''}`}
                  onClick={() => {
                    setShowVP(!showVP);
                    setIsSettingsOpen(false);
                  }}
                >
                  <span>Volume Profile (VP)</span>
                  <div className={`switch-track ${showVP ? 'active' : ''}`} style={{zoom: 0.8}}>
                    <div className="switch-thumb" />
                  </div>
                </div>
              </div>

              <div className="dropdown-divider" />

              <div className="dropdown-section">
                <div className="dropdown-section-label">Price Lines</div>
                {(['both', 'bid', 'ask', 'none'] as const).map(option => (
                  <div 
                    key={option}
                    className={`dropdown-item ${priceLinesSetting === option ? 'active' : ''}`}
                    onClick={() => {
                      updateChartSettings(ticker, { priceLines: option });
                      // Don't close settings immediately so user can see it updated, or do close it?
                      setIsSettingsOpen(false);
                    }}
                  >
                    <span>{option.charAt(0).toUpperCase() + option.slice(1)}</span>
                  </div>
                ))}
              </div>

              <div className="dropdown-divider" />

              <div className="dropdown-section">
                <div className="dropdown-section-label">History Lookback</div>
                <div style={{ padding: '4px 12px', display: 'flex', gap: '8px', alignItems: 'center' }}>
                   <select 
                     value={historyLookbackDays} 
                     onChange={(e) => {
                       setHistoryLookbackDays(Number(e.target.value));
                       setIsSettingsOpen(false);
                     }}
                     style={{
                       background: 'var(--bg-primary)',
                       color: 'var(--text-primary)',
                       border: '1px solid var(--border-color)',
                       borderRadius: '4px',
                       padding: '4px 8px',
                       fontSize: '12px',
                       width: '100%',
                       outline: 'none'
                     }}
                   >
                     <option value={7}>7 Days</option>
                     <option value={14}>14 Days</option>
                     <option value={30}>30 Days</option>
                   </select>
                </div>
              </div>

              <div className="dropdown-divider" />

              <div className="dropdown-section">
                <div className="dropdown-section-label">Tools</div>
                <div 
                  className={`dropdown-item ${isDrawingMode && drawType === 'ray' ? 'active' : ''}`}
                  onClick={() => {
                    if (isDrawingMode && drawType === 'ray') {
                      setIsDrawingMode(false);
                    } else {
                      setIsDrawingMode(true);
                      setDrawType('ray');
                    }
                    setIsSettingsOpen(false);
                  }}
                >
                  <div style={{display: 'flex', alignItems: 'center', gap: '8px'}}>
                    <Minus size={14} />
                    <span>Horizontal Ray</span>
                  </div>
                  <span className="shortcut-hint">Alt+J</span>
                </div>
                <div 
                  className={`dropdown-item ${isDrawingMode && drawType === 'rect' ? 'active' : ''}`}
                  onClick={() => {
                    if (isDrawingMode && drawType === 'rect') {
                      setIsDrawingMode(false);
                    } else {
                      setIsDrawingMode(true);
                      setDrawType('rect');
                    }
                    setIsSettingsOpen(false);
                  }}
                >
                  <div style={{display: 'flex', alignItems: 'center', gap: '8px'}}>
                    <Square size={12} />
                    <span>Rectangle</span>
                  </div>
                  <span className="shortcut-hint">Alt+Shift+R</span>
                </div>
              </div>

              <div className="dropdown-divider" />

              <div className="dropdown-section">
                <div 
                  className="dropdown-item danger"
                  onClick={() => {
                    if (window.confirm('Clear all drawings for ' + ticker + '?')) {
                      onUpdateDrawings(ticker, 'rays', []);
                      onUpdateDrawings(ticker, 'rects', []);
                      setIsSettingsOpen(false);
                    }
                  }}
                >
                  <div style={{display: 'flex', alignItems: 'center', gap: '8px'}}>
                    <Trash2 size={14} />
                    <span>Clear All Drawings</span>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
      
      {/* ZONE C: WINDOW & ACTION CONTROLS */}
      <div className="chart-actions" style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
        {/* REFACTORED GROUP PICKER (DROPDOWN) - MOVED TO RIGHT */}
        <div className="custom-dropdown-container" ref={groupRef}>
          <div 
            className={`custom-select ${isGroupOpen ? 'active' : ''} ${groupColor !== 'none' ? 'group-active' : ''}`}
            onClick={() => {
              setIsGroupOpen(!isGroupOpen);
            }}
            style={{
              // @ts-ignore
              '--group-color': groupColor !== 'none' ? BORDER_COLORS[groupColor] : 'transparent',
              // @ts-ignore
              '--group-rgb': groupColor !== 'none' ? GROUP_RGB[groupColor] : '0,0,0'
            }}
          >
            <div 
              style={{ 
                width: '8px', 
                height: '8px', 
                borderRadius: '50%', 
                backgroundColor: groupColor !== 'none' ? BORDER_COLORS[groupColor] : '#555' 
              }} 
            />
            <span style={{fontWeight: '600'}}>Group</span>
            <ChevronDown size={14} className="text-secondary" />
          </div>

          {isGroupOpen && (
            <div className="dropdown-menu" style={{minWidth: '120px', left: 'auto', right: 0}}>
              <div className="dropdown-items">
                {(['red', 'blue', 'green', 'yellow', 'none'] as GroupColor[]).map(color => (
                  <div 
                    key={color} 
                    className={`dropdown-item ${color === groupColor ? 'selected' : ''}`}
                    onClick={() => {
                      onGroupChange && onGroupChange(color);
                      setIsGroupOpen(false);
                    }}
                  >
                    <div style={{display: 'flex', alignItems: 'center', gap: '10px'}}>
                      <div 
                        style={{ 
                          width: '10px', 
                          height: '10px', 
                          borderRadius: '50%', 
                          backgroundColor: color === 'none' ? '#555' : BORDER_COLORS[color as Exclude<GroupColor, 'none'>] 
                        }} 
                      />
                      <span>{color.charAt(0).toUpperCase() + color.slice(1)}</span>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

         <button className="btn-icon" onClick={onToggleMaximize} title={isMaximized ? "Minimize" : "Maximize"}>
           {isMaximized ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
         </button>
      </div>
    </div>


  );
}
