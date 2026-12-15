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
  const shown = useWorkspaceStore(state => state.bottomBarFigures);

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

  /** PnL has no sign: a loss shows as |x| (its size between bars) instead of with a minus. */
  const pnlText = (value: number | undefined) => {
    if (value === undefined) return undefined;
    const size = money(Math.abs(value));
    return value < 0 ? `|${size}|` : size;
  };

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
  const isLive = environment === 'LIVE';

  return (
    <div
      className={`account-header ${isLive ? 'env-live' : 'env-demo'}`}
      title={isAuthenticated ? (isLive ? 'Live account' : 'Demo account') : undefined}
    >
      <div className="metrics">
        {!isAuthenticated ? (
          <div className="metric">
            <span className="label">Status</span>
            <span className="value status-value">No Active Session</span>
          </div>
        ) : unavailable ? (
          <div className="metric">
            <span className="label">Status</span>
            <span className="value status-value">Account data unavailable</span>
          </div>
        ) : (
          <>
            {isLive && <span className="live-badge">LIVE</span>}
            {shown.equity && renderMetric('Equity', money(data?.equity))}
            {shown.margin && renderMetric('Margin', money(data?.margin))}
            {shown.available && renderMetric('Available', money(data?.available))}
            {shown.pnl && renderMetric('PnL', pnlText(data?.profitLoss), 'pnl-value')}
          </>
        )}
      </div>

      <style>{`
        /* Same type as the Orders, Alerts and Log tabs: the app's sans-serif at 0.72rem, a dim label
           then its figure on one line. Figures use even-width digits so they don't jitter as they change. */
        .account-header {
          display: flex;
          align-items: center;
          flex-wrap: nowrap;
          white-space: nowrap;
          gap: 14px;
          padding: 0 4px;
          font-family: inherit;
          font-size: 0.72rem;
          letter-spacing: 0.02em;
          color: var(--text-secondary);
        }
        .metrics {
          display: flex;
          align-items: center;
          flex-wrap: nowrap;
          gap: 14px;
        }
        .metric {
          display: inline-flex;
          align-items: baseline;
          gap: 6px;
        }
        .label {
          font-weight: 400;
          color: var(--text-secondary);
          opacity: 0.75;
        }
        .value {
          font-weight: 500;
          font-variant-numeric: tabular-nums;
          color: var(--text-primary);
        }
        /* Demo figures in a dull blue, live ones in red, so real money is never mistaken for practice. */
        .account-header.env-demo .value {
          color: #7f9cc4;
        }
        .account-header.env-live .value {
          color: var(--accent-red);
        }
        .account-header .status-value,
        .account-header.env-demo .status-value,
        .account-header.env-live .status-value {
          color: var(--accent-red);
        }
        .live-badge {
          font-size: 0.6rem;
          font-weight: 700;
          letter-spacing: 0.06em;
          color: #fff;
          background: #c62828;
          border-radius: 3px;
          padding: 1px 4px;
        }
        /* PnL is plain grey in demo and live alike. */
        .account-header .pnl-value,
        .account-header.env-demo .pnl-value,
        .account-header.env-live .pnl-value {
          color: #9aa0a6;
        }
      `}</style>
    </div>
  );
};
