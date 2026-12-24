import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Settings } from 'lucide-react';
import { DEFAULT_SIZING_RULES, useSettingsStore } from '../store/useSettingsStore';
import { useSessionStore } from '../store/useSessionStore';
import { useWorkspaceStore, type BottomBarFigure } from '../store/useWorkspaceStore';
import type { Timeframe } from '../types';
import { timeframeLabel } from '../store/useAlertStore';
import { DEFAULT_ATR_MULTIPLE, DEFAULT_BRACKET_DEFAULTS, type DefaultBrackets } from '../lib/orderTicket';
import { CLOCK_TIME_ZONES } from '../lib/clockTimeZones';
import { EnvToggle } from './EnvToggle';
import { AccountSelector } from './AccountSelector';
import { AutoBreakevenSetting } from './AutoBreakevenSetting';
import { DailyLossSetting } from './DailyLossSetting';

const START_WITH: { value: DefaultBrackets; label: string }[] = [
  { value: 'both', label: 'SL and TP' },
  { value: 'sl', label: 'SL only' },
  { value: 'tp', label: 'TP only' },
  { value: 'none', label: 'None' },
];

const BOTTOM_BAR_FIGURES: { value: BottomBarFigure; label: string }[] = [
  { value: 'equity', label: 'Equity' },
  { value: 'margin', label: 'Margin' },
  { value: 'available', label: 'Available' },
  { value: 'pnl', label: 'PnL' },
];

const THEMES: { value: 'oled' | 'dark' | 'light'; label: string }[] = [
  { value: 'oled', label: 'Black' },
  { value: 'dark', label: 'Dark' },
  { value: 'light', label: 'Light' },
];

/** Price used for the worked example under the stop and target sizes. */
const EXAMPLE_PRICE = 200;
const EXAMPLE_ATR = 1;
const ATR_TIMEFRAMES: Timeframe[] = ['5min', '15min', '30min', '1H', '1D'];
/** Spread used in the settings example, to show it being added to the stop. */
const EXAMPLE_SPREAD = 0.1;

interface SettingsMenuProps {
  login: (params?: { environment: 'DEMO' | 'LIVE' }) => Promise<void>;
  isLoggingIn: boolean;
}

/**
 * Settings button at the bottom of the left bar. The button shows DEMO or LIVE so the mode is always
 * in sight. The menu has three sections: Account (demo or live, which account), Appearance
 * (theme; which account figures the bottom bar shows and the time zone of the clock and chart time axis) and Orders (for now one group: stop loss and take profit).
 */
export const SettingsMenu: React.FC<SettingsMenuProps> = ({ login, isLoggingIn }) => {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; bottom: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const environment = useSessionStore((s) => s.environment);
  const bracketDefaults = { ...DEFAULT_BRACKET_DEFAULTS, ...useSettingsStore((s) => s.bracketDefaults) };
  const updateBracketDefaults = useSettingsStore((s) => s.updateBracketDefaults);
  const sizingRules = { ...DEFAULT_SIZING_RULES, ...useSettingsStore((s) => s.sizingRules) };
  const updateSizingRules = useSettingsStore((s) => s.updateSizingRules);
  const theme = useWorkspaceStore((s) => s.theme);
  const setTheme = useWorkspaceStore((s) => s.setTheme);
  const bottomBarFigures = useWorkspaceStore((s) => s.bottomBarFigures);
  const setBottomBarFigure = useWorkspaceStore((s) => s.setBottomBarFigure);
  const clockTimeZone = useWorkspaceStore((s) => s.clockTimeZone);
  const setClockTimeZone = useWorkspaceStore((s) => s.setClockTimeZone);
  const byAtr = bracketDefaults.stopBy === 'atr';
  const atrMultiple = bracketDefaults.atrMultiple ?? DEFAULT_ATR_MULTIPLE;
  const exampleStop = byAtr ? EXAMPLE_ATR * atrMultiple : (EXAMPLE_PRICE * bracketDefaults.stopPercent) / 100;
  const exampleFullStop = exampleStop + EXAMPLE_SPREAD;
  const exampleTarget = exampleFullStop * bracketDefaults.rewardRisk;
  const money = (n: number) => '$' + Number(n.toFixed(2));

  // Rendered on <body> and opened to the right of the left bar, level with the button.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const r = buttonRef.current?.getBoundingClientRect();
      if (r) setPos({ left: r.right + 6, bottom: Math.max(4, window.innerHeight - r.bottom) });
    };
    place();
    window.addEventListener('resize', place);
    return () => window.removeEventListener('resize', place);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (buttonRef.current?.contains(target) || menuRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const isLive = environment === 'LIVE';

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        className={`settings-button ${open ? 'open' : ''}`}
        onClick={() => setOpen((v) => !v)}
        title="Settings"
        aria-label="Settings"
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <span className={`settings-env ${isLive ? 'live' : 'demo'}`}>{environment || 'DEMO'}</span>
        <Settings size={15} aria-hidden="true" />
      </button>
      {open && createPortal(
        <div
          ref={menuRef}
          className="settings-menu"
          role="dialog"
          aria-label="Settings"
          style={pos ? { left: pos.left, bottom: pos.bottom } : undefined}
        >
          <section className="settings-section" aria-labelledby="settings-account">
            <h3 id="settings-account">Account</h3>
            <span className="settings-label">Trading mode</span>
            <div className="settings-env-toggle">
              <EnvToggle login={login} isLoggingIn={isLoggingIn} />
            </div>
            <span className="settings-label">Account in {isLive ? 'Live' : 'Demo'}</span>
            <AccountSelector />
          </section>

          <section className="settings-section" aria-labelledby="settings-appearance">
            <h3 id="settings-appearance">Appearance</h3>
            <div className="settings-group" role="group" aria-labelledby="settings-theme">
              <span className="settings-group-title" id="settings-theme">Theme</span>
              <div className="settings-seg" role="radiogroup" aria-labelledby="settings-theme">
                {THEMES.map((t) => (
                  <button
                    key={t.value}
                    type="button"
                    role="radio"
                    aria-checked={theme === t.value}
                    className={theme === t.value ? 'active' : ''}
                    onClick={() => setTheme(t.value)}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="settings-group" role="group" aria-labelledby="settings-bottom-bar">
              <span className="settings-group-title" id="settings-bottom-bar">Bottom bar</span>
              <span className="settings-label" id="settings-bottom-bar-figures">Figures shown (pick any)</span>
              <div className="settings-multi" role="group" aria-labelledby="settings-bottom-bar-figures">
                {BOTTOM_BAR_FIGURES.map((f) => (
                  <button
                    key={f.value}
                    type="button"
                    aria-pressed={bottomBarFigures[f.value]}
                    className={bottomBarFigures[f.value] ? 'active' : ''}
                    onClick={() => setBottomBarFigure(f.value, !bottomBarFigures[f.value])}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
              <label className="settings-field">
                <span>Time zone (clock and chart time axis)</span>
                <select value={clockTimeZone} onChange={(e) => setClockTimeZone(e.target.value)}>
                  {CLOCK_TIME_ZONES.map((z) => (
                    <option key={z.value} value={z.value}>{z.label}</option>
                  ))}
                </select>
              </label>
              <p className="settings-note">Daily charts keep the exchange's dates, and sessions still follow market hours.</p>
            </div>
          </section>

          <section className="settings-section" aria-labelledby="settings-orders">
            <h3 id="settings-orders">Orders</h3>
            <div className="settings-group" role="group" aria-labelledby="settings-sltp">
              <span className="settings-group-title" id="settings-sltp">Stop loss and take profit</span>
              <p className="settings-note">
                The Buy and Sell buttons on each chart can add a stop loss (SL) and a take profit (TP) to every order.
              </p>
              <span className="settings-label" id="settings-start-with">Turned on for every chart</span>
              <div className="settings-seg" role="radiogroup" aria-labelledby="settings-start-with">
                {START_WITH.map((o) => (
                  <button
                    key={o.value}
                    type="button"
                    role="radio"
                    aria-checked={bracketDefaults.startWith === o.value}
                    className={bracketDefaults.startWith === o.value ? 'active' : ''}
                    onClick={() => updateBracketDefaults({ startWith: o.value })}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
              <p className="settings-note">You can still switch SL or TP on one chart with the buttons beside Buy and Sell.</p>
              <span className="settings-label" id="settings-stop-by">Stop loss sized from</span>
              <div className="settings-seg" role="radiogroup" aria-labelledby="settings-stop-by">
                <button type="button" role="radio" aria-checked={!byAtr} className={!byAtr ? 'active' : ''}
                  onClick={() => updateBracketDefaults({ stopBy: 'percent' })}>% of price</button>
                <button type="button" role="radio" aria-checked={byAtr} className={byAtr ? 'active' : ''}
                  onClick={() => updateBracketDefaults({ stopBy: 'atr' })}>ATR (14)</button>
              </div>
              <div className="settings-row">
                {byAtr ? (
                  <>
                    <label className="settings-field">
                      <span>Stop loss distance (x ATR)</span>
                      <input type="number" min={0} step={0.1} value={atrMultiple}
                        onChange={(e) => updateBracketDefaults({ atrMultiple: Math.max(0, Number(e.target.value) || 0) })} />
                    </label>
                    <label className="settings-field">
                      <span>ATR candles</span>
                      <select value={bracketDefaults.atrTimeframe ?? '5min'} onChange={(e) => updateBracketDefaults({ atrTimeframe: e.target.value as Timeframe })}>
                        {ATR_TIMEFRAMES.map((tf) => <option key={tf} value={tf}>{timeframeLabel(tf)}</option>)}
                      </select>
                    </label>
                  </>
                ) : (
                  <label className="settings-field">
                    <span>Stop loss distance (% of price)</span>
                    <input type="number" min={0} step={0.05} value={bracketDefaults.stopPercent}
                      onChange={(e) => updateBracketDefaults({ stopPercent: Math.max(0, Number(e.target.value) || 0) })} />
                  </label>
                )}
                <label className="settings-field">
                  <span>Take profit distance (x the stop)</span>
                  <input type="number" min={0} step={0.5} value={bracketDefaults.rewardRisk}
                    onChange={(e) => updateBracketDefaults({ rewardRisk: Math.max(0, Number(e.target.value) || 0) })} />
                </label>
              </div>
              <p className="settings-note" data-testid="settings-example">
                Example: {byAtr
                  ? `with an ATR of ${money(EXAMPLE_ATR)}`
                  : `on a ${money(EXAMPLE_PRICE)} stock`} the stop sits {money(exampleStop)} beyond the closing price (the bid for a buy, the ask for a sell).
                The spread is added, so with a {money(EXAMPLE_SPREAD)} spread the stop is {money(exampleFullStop)} from the entry and the target {money(exampleTarget)}.
                Points typed for a symbol in the order panel are used instead.
              </p>
            </div>
            <AutoBreakevenSetting />
            <div className="settings-group" role="group" aria-labelledby="settings-sizing">
              <span className="settings-group-title" id="settings-sizing">Order size</span>
              <div className="settings-seg" role="radiogroup" aria-labelledby="settings-sizing">
                <button type="button" role="radio" aria-checked={!sizingRules.byRisk} className={!sizingRules.byRisk ? 'active' : ''}
                  onClick={() => updateSizingRules({ byRisk: false })}>Fixed shares</button>
                <button type="button" role="radio" aria-checked={sizingRules.byRisk} className={sizingRules.byRisk ? 'active' : ''}
                  onClick={() => updateSizingRules({ byRisk: true })}>Dollar risk</button>
              </div>
              {sizingRules.byRisk && (
                <label className="settings-field">
                  <span>Risk per trade ($)</span>
                  <input type="number" min={0} step={5} value={sizingRules.riskDollars > 0 ? sizingRules.riskDollars : ''} placeholder="Set a dollar risk"
                    onChange={(e) => updateSizingRules({ riskDollars: Math.max(0, Number(e.target.value) || 0) })} />
                </label>
              )}
              <p className="settings-note">
                {sizingRules.byRisk
                  ? 'Shares = risk / stop distance, rounded down. Needs the stop loss on. Example: a $50 risk with a $2.00 stop buys 25 shares.'
                  : 'Every order sends the size set for its symbol in the order panel.'}
              </p>
            </div>
            <div className="settings-group" role="group" aria-labelledby="settings-live-limits">
              <span className="settings-group-title" id="settings-live-limits">LIVE limits per order</span>
              <div className="settings-row">
                <label className="settings-field">
                  <span>Max shares</span>
                  <input type="number" min={0} step={1} value={sizingRules.liveMaxShares > 0 ? sizingRules.liveMaxShares : ''} placeholder="No limit"
                    onChange={(e) => updateSizingRules({ liveMaxShares: Math.max(0, Number(e.target.value) || 0) })} />
                </label>
                <label className="settings-field">
                  <span>Max value ($)</span>
                  <input type="number" min={0} step={100} value={sizingRules.liveMaxValue > 0 ? sizingRules.liveMaxValue : ''} placeholder="No limit"
                    onChange={(e) => updateSizingRules({ liveMaxValue: Math.max(0, Number(e.target.value) || 0) })} />
                </label>
              </div>
              <p className="settings-note">On LIVE, an order over either limit is refused, from the buttons, the order panel and the hotkeys. Leave empty for no limit. DEMO has no limits.</p>
            </div>
            <DailyLossSetting />
          </section>
        </div>,
        document.body,
      )}
    </>
  );
};
