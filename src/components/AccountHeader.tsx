import React, { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { accountApi } from '../services/account';
import { deriveAccountMetrics, formatMoney, type AccountMetrics } from '../lib/accountMetrics';
import { useSessionStore } from '../store/useSessionStore';

type AccountData = AccountMetrics & { currency?: string };

export const AccountHeader: React.FC = () => {
  const isAuthenticated = useSessionStore(state => state.isAuthenticated);
  const isWsConnected = useSessionStore(state => state.isWsConnected);
  const selectedAccountId = useSessionStore(state => state.selectedAccountId);
  const environment = useSessionStore(state => state.environment);

  const [showPnl, setShowPnl] = useState(true);

  const { data, isLoading } = useQuery<AccountData | null>({
    queryKey: ['account', selectedAccountId, environment],
    queryFn: async () => {
      const accounts = await accountApi.fetchAccounts();
      // Before a selection is published, show the account a new session starts on.
      // A selected account that is missing must not borrow another one's figures.
      const account = selectedAccountId
        ? accounts.find(a => a.accountId === selectedAccountId)
        : accounts.find(a => a.preferred) ?? accounts[0];

      if (!account?.balance) return null;
      return { ...deriveAccountMetrics(account.balance), currency: account.currency };
    },
    enabled: isAuthenticated,
    refetchInterval: 10000,
    // No placeholderData/keepPreviousData: the key changes only when the account
    // or environment changes, and the previous account's balance must not be
    // shown under the new one. Same-key background refetches keep their data anyway.
  });

  const money = (value: number | undefined) =>
    value === undefined ? undefined : formatMoney(value, data?.currency);

  /** A figure that cannot be computed is not shown at all. */
  const renderMetric = (label: string, value: string | undefined, valueClass = '') => {
    if (!isLoading && value === undefined) return null;
    return (
      <div className="metric">
        <span className="label">{label}</span>
        <span className={`value ${valueClass}`.trim()}>{isLoading ? '...' : value}</span>
      </div>
    );
  };

  const unavailable = !isLoading && data?.equity === undefined;

  return (
    <div className="account-header">
      <div className="status-indicator">
        <span className={`dot ${(isAuthenticated && isWsConnected) ? 'status-online' : ''}`} data-testid="online-indicator" />
        <span className="status-text">{(isAuthenticated && isWsConnected) ? 'ONLINE' : 'DISCONNECTED'}</span>
      </div>
      
      <div className="metrics">
        {!isAuthenticated ? (
          <div className="metric">
            <span className="label">STATUS</span>
            <span className="value" style={{ color: '#ef5350' }}>No Active Session</span>
          </div>
        ) : unavailable ? (
          <div className="metric">
            <span className="label">STATUS</span>
            <span className="value" style={{ color: '#ef5350' }}>Account data unavailable</span>
          </div>
        ) : (
          <>
            {renderMetric('EQUITY', money(data?.equity))}
            {renderMetric('MARGIN', money(data?.margin))}
            {renderMetric('AVAILABLE', money(data?.available))}
            {renderMetric('MARGIN LVL', data?.marginLevel === undefined ? undefined : `${data.marginLevel.toFixed(2)}%`)}

            <button 
              className={`pnl-toggle ${showPnl ? 'active' : ''}`} 
              onClick={() => setShowPnl(!showPnl)}
            >
              PnL {showPnl ? 'ON' : 'OFF'}
            </button>

            {showPnl && renderMetric('PnL', money(data?.profitLoss), `pnl-value ${(data?.profitLoss ?? 0) >= 0 ? 'pos' : 'neg'}`)}
          </>
        )}
      </div>

      <style>{`
        .account-header {
          display: flex;
          align-items: center;
          flex-wrap: nowrap;
          white-space: nowrap;
          gap: 24px;
          padding: 0 16px;
          color: #ccc;
          font-family: 'JetBrains Mono', monospace;
        }
        .status-indicator {
          display: flex;
          align-items: center;
          gap: 8px;
          font-size: 10px;
          font-weight: 700;
          color: #00f2ff;
        }
        .status-text {
          font-size: 10px;
          font-weight: 700;
          color: #00f2ff;
          white-space: nowrap;
        }
        .dot {
          width: 6px;
          height: 6px;
          background: #666;
          border-radius: 50%;
        }
        .dot.status-online {
          background: #00f2ff;
          box-shadow: 0 0 8px #00f2ff;
          animation: blink 2s infinite;
        }
        @keyframes blink {
          0%, 100% { opacity: 1; }
          50% { opacity: 0.4; }
        }
        .metrics {
          display: flex;
          align-items: center;
          flex-wrap: nowrap;
          gap: 20px;
        }
        .metric {
          display: flex;
          flex-direction: column;
          gap: 2px;
        }
        .label {
          font-size: 9px;
          color: #666;
          letter-spacing: 0.05em;
        }
        .value {
          font-size: 12px;
          font-weight: 500;
          color: #eee;
        }
        .pnl-value.pos {
          color: #00e676;
        }
        .pnl-value.neg {
          color: #ff5252;
        }
        .pnl-toggle {
          background: #222;
          border: 1px solid #444;
          color: #888;
          font-size: 9px;
          padding: 2px 6px;
          cursor: pointer;
          font-family: 'JetBrains Mono', monospace;
          transition: all 0.2s ease;
          border-radius: 2px;
          height: fit-content;
          align-self: center;
          margin-top: 8px;
        }
        .pnl-toggle:hover {
          border-color: #666;
          color: #ccc;
        }
        .pnl-toggle.active {
          border-color: #00f2ff;
          color: #00f2ff;
          box-shadow: 0 0 4px rgba(0, 242, 255, 0.2);
        }
      `}</style>
    </div>
  );
};
