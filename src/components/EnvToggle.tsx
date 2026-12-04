import React, { useEffect, useState } from 'react';
import { Globe, FlaskConical, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { useSessionStore } from '../store/useSessionStore';
import { api } from '../services/client';

interface EnvToggleProps {
  login: (params?: { environment: 'DEMO' | 'LIVE' }) => Promise<void>;
  isLoggingIn: boolean;
}

export const EnvToggle: React.FC<EnvToggleProps> = ({ login, isLoggingIn }) => {
  const { environment } = useSessionStore();
  const [isLiveAllowed, setIsLiveAllowed] = useState(false);

  // LIVE stays disabled unless the local server says it will accept it
  // (ALLOW_LIVE_TRADING=true). The server enforces this; the button only reflects it.
  useEffect(() => {
    api.get('config').json<{ liveTradingAllowed?: boolean }>()
      .then(data => setIsLiveAllowed(data?.liveTradingAllowed === true))
      .catch(err => console.error('[EnvToggle] Failed to read the server config:', err));
  }, []);

  const handleToggle = async (env: 'DEMO' | 'LIVE') => {
    if (env === environment) return;
    console.log(`[UAT] Switching environment to: ${env}`);
    try {
      await login({ environment: env });
    } catch (error) {
      // The current session is kept (login happens before anything is replaced).
      console.error('[UAT] Failed to switch environment:', error);
      const message = error instanceof Error ? error.message : String(error);
      toast.error(`Could not switch to ${env}: ${message}. Still on ${environment}.`);
    }
  };

  const isLiveDisabled = isLoggingIn || !isLiveAllowed;

  return (
    <div className="env-toggle-container">
      <button 
        className={`env-btn ${environment === 'DEMO' ? 'active' : ''} ${isLoggingIn ? 'loading' : ''}`}
        onClick={() => handleToggle('DEMO')}
        disabled={isLoggingIn}
        data-active={String(environment === 'DEMO')}
      >
        {isLoggingIn && environment === 'DEMO' ? <Loader2 size={14} className="spin" data-testid="loading-spinner" /> : <FlaskConical size={14} />}
        <span>DEMO</span>
      </button>
      <button 
        className={`env-btn ${environment === 'LIVE' ? 'active' : ''} ${isLoggingIn ? 'loading' : ''} ${isLiveDisabled && !isLoggingIn ? 'disabled-live' : ''}`}
        onClick={() => handleToggle('LIVE')}
        disabled={isLiveDisabled}
        data-active={String(environment === 'LIVE')}
        title={isLiveDisabled && !isLoggingIn ? "LIVE trading is disabled on the server (set ALLOW_LIVE_TRADING=true)" : ""}
      >
        {isLoggingIn && environment === 'LIVE' ? <Loader2 size={14} className="spin" data-testid="loading-spinner" /> : <Globe size={14} />}
        <span>LIVE</span>
      </button>
      <style>{`
        .env-toggle-container {
          display: inline-flex;
          background: #1a1a1a;
          border: 1px solid #333;
          border-radius: 20px;
          padding: 2px;
          gap: 2px;
        }
        .env-btn {
          display: flex;
          align-items: center;
          gap: 6px;
          padding: 4px 12px;
          border-radius: 18px;
          border: none;
          background: transparent;
          color: #888;
          cursor: pointer;
          font-size: 11px;
          font-weight: 600;
          transition: all 0.2s ease;
        }
        .env-btn.active {
          background: #333;
          color: #fff;
          box-shadow: 0 2px 4px rgba(0,0,0,0.2);
        }
        .env-btn:hover:not(.active):not(.loading) {
          color: #bbb;
        }
        .env-btn.loading {
          opacity: 0.6;
          cursor: wait;
        }
        .env-btn.disabled-live {
          opacity: 0.3;
          cursor: not-allowed;
        }
        .spin {
          animation: spin 1s linear infinite;
        }
        @keyframes spin {
          from { transform: rotate(0deg); }
          to { transform: rotate(360deg); }
        }
      `}</style>
    </div>
  );
};
