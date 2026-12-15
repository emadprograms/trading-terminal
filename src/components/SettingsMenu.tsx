import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Settings } from 'lucide-react';
import { useSettingsStore } from '../store/useSettingsStore';
import { useSessionStore } from '../store/useSessionStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';
import { DEFAULT_BRACKET_DEFAULTS, type DefaultBrackets } from '../lib/orderTicket';
import { EnvToggle } from './EnvToggle';
import { AccountSelector } from './AccountSelector';

const START_WITH: { value: DefaultBrackets; label: string }[] = [
  { value: 'both', label: 'SL and TP' },
  { value: 'sl', label: 'SL only' },
  { value: 'tp', label: 'TP only' },
  { value: 'none', label: 'None' },
];

const THEMES: { value: 'oled' | 'dark'; label: string }[] = [
  { value: 'oled', label: 'Black' },
  { value: 'dark', label: 'Dark' },
];

interface SettingsMenuProps {
  login: (params?: { environment: 'DEMO' | 'LIVE' }) => Promise<void>;
  isLoggingIn: boolean;
}

/**
 * Settings button at the right of the top bar. The button shows DEMO or LIVE so the mode is always
 * in sight; the menu holds the SL / TP default, demo or live, the account and the theme.
 */
export const SettingsMenu: React.FC<SettingsMenuProps> = ({ login, isLoggingIn }) => {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; right: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const environment = useSessionStore((s) => s.environment);
  const bracketDefaults = { ...DEFAULT_BRACKET_DEFAULTS, ...useSettingsStore((s) => s.bracketDefaults) };
  const updateBracketDefaults = useSettingsStore((s) => s.updateBracketDefaults);
  const theme = useWorkspaceStore((s) => s.theme);
  const setTheme = useWorkspaceStore((s) => s.setTheme);
  // 'light' has no style of its own and looks like Dark.
  const shownTheme = theme === 'oled' ? 'oled' : 'dark';

  // The top bar clips anything taller than itself, so the menu is rendered on <body>.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const r = buttonRef.current?.getBoundingClientRect();
      if (r) setPos({ top: r.bottom + 6, right: Math.max(4, window.innerWidth - r.right) });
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
          style={pos ? { top: pos.top, right: pos.right } : undefined}
        >
          <section className="settings-section">
            <h3>Stop loss and take profit</h3>
            <span className="settings-label" id="settings-start-with">Every chart starts with</span>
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
            <div className="settings-row">
              <label className="settings-field">
                <span>Auto stop (% of price)</span>
                <input type="number" min={0} step={0.05} value={bracketDefaults.stopPercent}
                  onChange={(e) => updateBracketDefaults({ stopPercent: Math.max(0, Number(e.target.value) || 0) })} />
              </label>
              <label className="settings-field">
                <span>Auto target (x stop)</span>
                <input type="number" min={0} step={0.5} value={bracketDefaults.rewardRisk}
                  onChange={(e) => updateBracketDefaults({ rewardRisk: Math.max(0, Number(e.target.value) || 0) })} />
              </label>
            </div>
            <p className="settings-note">Points typed for a symbol in the order panel take priority over the auto sizes.</p>
          </section>

          <section className="settings-section">
            <h3>Account</h3>
            <span className="settings-label">Mode</span>
            <EnvToggle login={login} isLoggingIn={isLoggingIn} />
            <span className="settings-label">Account in this mode</span>
            <AccountSelector />
          </section>

          <section className="settings-section">
            <h3>Appearance</h3>
            <span className="settings-label" id="settings-theme">Theme</span>
            <div className="settings-seg" role="radiogroup" aria-labelledby="settings-theme">
              {THEMES.map((t) => (
                <button
                  key={t.value}
                  type="button"
                  role="radio"
                  aria-checked={shownTheme === t.value}
                  className={shownTheme === t.value ? 'active' : ''}
                  onClick={() => setTheme(t.value)}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </section>
        </div>,
        document.body,
      )}
    </>
  );
};
