import React, { useState, useRef, useEffect } from 'react';
import { Maximize2, Minimize2, Minus, Square, Trash2, Settings } from 'lucide-react';
import { BORDER_COLORS, DrawType, GroupColor, Timeframe, nextGroupColor } from '../types';
import { useTradeStore } from '../store/useTradeStore';
import { useWatchlistStore } from '../store/useWatchlistStore';
import { useSettingsStore } from '../store/useSettingsStore';

/** Short TradingView-style label for a timeframe: 1m, 5m, 1h, D. */
export function timeframeLabel(tf: Timeframe): string {
  if (tf === '1D') return 'D';
  if (tf === '1H') return '1h';
  return tf.replace('min', 'm');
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
  /** Buy/sell controls shown in the middle of the header. */
  tradeControls?: React.ReactNode;
}

export function ChartHeader({
  ticker, setTicker, timeframe, setTimeframe, showEth, setShowEth, showVP, setShowVP,
  isDrawingMode, setIsDrawingMode, drawType, setDrawType, groupColor,
  onGroupChange, onTickerChange, onUpdateDrawings, isMaximized, onToggleMaximize,
  onSelect, tradeControls
}: ChartHeaderProps) {
  const [isTickerOpen, setIsTickerOpen] = useState(false);
  const [isTfOpen, setIsTfOpen] = useState(false);
  const [isSettingsOpen, setIsSettingsOpen] = useState(false);
  const [tickerSearch, setTickerSearch] = useState('');
  const historyLookbackDays = useTradeStore((state) => state.historyLookbackDays);
  const setHistoryLookbackDays = useTradeStore((state) => state.setHistoryLookbackDays);
  const watchlistSymbols = useWatchlistStore((state) => state.symbols);
  const priceLinesSetting = useSettingsStore((state) => state.chartSettings[ticker]?.priceLines || 'both');
  const updateChartSettings = useSettingsStore((state) => state.updateChartSettings);
  const showPriorDay = useSettingsStore((state) => state.showPriorDay);
  const showVwap = useSettingsStore((state) => state.showVwap);
  const setShowVwap = useSettingsStore((state) => state.setShowVwap);
  const showAtr = useSettingsStore((state) => state.showAtr);
  const setShowAtr = useSettingsStore((state) => state.setShowAtr);
  const setShowPriorDay = useSettingsStore((state) => state.setShowPriorDay);

  const tickerRef = useRef<HTMLDivElement>(null);
  const tfRef = useRef<HTMLDivElement>(null);
  const settingsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (tickerRef.current && !tickerRef.current.contains(target)) setIsTickerOpen(false);
      if (tfRef.current && !tfRef.current.contains(target)) setIsTfOpen(false);
      if (settingsRef.current && !settingsRef.current.contains(target)) setIsSettingsOpen(false);
    };
    window.addEventListener('mousedown', handleClick);
    return () => window.removeEventListener('mousedown', handleClick);
  }, []);

  const filteredTickers = watchlistSymbols.filter(t => t.toLowerCase().includes(tickerSearch.toLowerCase()));

  return (
    <div className="chart-header" onClick={() => onSelect?.()}>
      <div className="chart-controls">
        
        {/* ZONE A: PRIMARY CONTROLS */}
        <div className="custom-dropdown-container" ref={tickerRef}>
          <div 
            className={`custom-select ${isTickerOpen ? 'active' : ''}`} 
            title="Symbol"
            onClick={() => {
              setIsTickerOpen(!isTickerOpen);
            }}
          >
            <span className="header-ticker">{ticker}</span>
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

        <div className="custom-dropdown-container" ref={tfRef}>
          <div 
            className={`custom-select ${isTfOpen ? 'active' : ''}`} 
            title="Timeframe"
            onClick={() => {
              setIsTfOpen(!isTfOpen);
            }}
          >
            <span className="header-timeframe">{timeframeLabel(timeframe)}</span>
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
                    {timeframeLabel(tf)}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <span className="header-divider" aria-hidden="true" />

        {/* ZONE B: SETTINGS DROPDOWN (ICON ONLY) */}
        <div className="custom-dropdown-container" ref={settingsRef}>
          <div 
            className={`custom-select icon-only ${isSettingsOpen ? 'active' : ''} ${isDrawingMode ? 'active-drawing' : ''}`}
            onClick={() => {
              setIsSettingsOpen(!isSettingsOpen);
            }}
            title="Settings & Tools"
          >
            <Settings size={15} />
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
                <div 
                  className={`dropdown-item ${showPriorDay ? 'active' : ''}`}
                  title="Lines on every chart, and the gap flag in the watchlist"
                  onClick={() => {
                    setShowPriorDay(!showPriorDay);
                    setIsSettingsOpen(false);
                  }}
                >
                  <span>Yesterday's High/Low/Close</span>
                  <div className={`switch-track ${showPriorDay ? 'active' : ''}`} style={{zoom: 0.8}}>
                    <div className="switch-thumb" />
                  </div>
                </div>
                <div 
                  className={`dropdown-item ${showVwap ? 'active' : ''}`}
                  title="Volume-weighted average price on every intraday chart, from 9:30 New York time for US stocks"
                  onClick={() => {
                    setShowVwap(!showVwap);
                    setIsSettingsOpen(false);
                  }}
                >
                  <span>VWAP</span>
                  <div className={`switch-track ${showVwap ? 'active' : ''}`} style={{zoom: 0.8}}>
                    <div className="switch-thumb" />
                  </div>
                </div>
                <div 
                  className={`dropdown-item ${showAtr ? 'active' : ''}`}
                  title="Average true range of the last 14 candles, in the corner of every chart"
                  onClick={() => {
                    setShowAtr(!showAtr);
                    setIsSettingsOpen(false);
                  }}
                >
                  <span>ATR (14)</span>
                  <div className={`switch-track ${showAtr ? 'active' : ''}`} style={{zoom: 0.8}}>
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
      
      {tradeControls && <div className="chart-trade">{tradeControls}</div>}

      {/* ZONE C: WINDOW & ACTION CONTROLS */}
      <div className="chart-actions">
        {/* GROUP: one click moves to the next color (none, red, blue, green, yellow, none). No pop-up. */}
        <div className="custom-dropdown-container">
          <div
            className={`custom-select icon-only group-select ${groupColor !== 'none' ? 'group-active' : ''}`}
            title="Group"
            role="button"
            aria-label={groupColor !== 'none' ? `Group: ${groupColor}` : 'Group: none'}
            onClick={() => {
              onGroupChange && onGroupChange(nextGroupColor(groupColor));
            }}
          >
            <span
              className={`group-dot ${groupColor === 'none' ? 'is-empty' : ''}`}
              style={groupColor !== 'none' ? { backgroundColor: BORDER_COLORS[groupColor] } : undefined}
            />
          </div>
        </div>

        <button className="btn-icon" onClick={onToggleMaximize} title={isMaximized ? "Minimize" : "Maximize"}>
          {isMaximized ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </button>
      </div>
    </div>


  );
}
