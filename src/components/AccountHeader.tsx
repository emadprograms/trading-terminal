import React from 'react';
import { useQuery } from '@tanstack/react-query';
import { accountApi } from '../services/account';
import { deriveAccountMetrics, formatMoney, type AccountMetrics } from '../lib/accountMetrics';
import { useSessionStore } from '../store/useSessionStore';
import { useWorkspaceStore } from '../store/useWorkspaceStore';

type AccountData = AccountMetrics & { currency?: string };

export const AccountHeader: React.FC = () => {
  const isAuthenticated = useSessionStore(state => state.isAuthenticated);
  const selectedAccountId = useSessionStore(state => state.selectedAccountId);
  const environment = useSessionStore(state => state.environment);

  // Turned on and off in Settings > Appearance.
  const showPnl = useWorkspaceStore(state => state.showPnl);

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
      `}</style>
    </div>
  );
};
