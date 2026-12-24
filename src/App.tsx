import React, { useEffect } from 'react';
import { Activity } from 'lucide-react';
import { Toaster } from 'sonner';

// Hooks
import { useDatabase } from './hooks/useDatabase';
import { useSession } from './hooks/useSession';
import { useWorkspace } from './hooks/useWorkspace';
import { useDrawings } from './hooks/useDrawings';

// Components
import { ChartLayoutPicker } from './components/ChartLayoutPicker';
import { ChartWorkspace } from './components/ChartWorkspace';
import { AccountHeader } from './components/AccountHeader';
import { SettingsMenu } from './components/SettingsMenu';
import ErrorBoundary from './components/ErrorBoundary';
import { useSessionStore } from './store/useSessionStore';
import { useWorkspaceStore } from './store/useWorkspaceStore';
import { WatchlistManager } from './components/WatchlistManager';
import { BottomBar } from './components/BottomBar';
import { AlertToast } from './components/AlertToast';
import { RightDock } from './components/RightDock';
import { FeedWarning } from './components/FeedWarning';
import { startJournal } from './store/useJournalStore';
import { startSpreadCosts } from './store/spreadCosts';
import { useAutoBreakeven } from './hooks/useAutoBreakeven';
import { useBreakevenServer } from './hooks/useBreakevenServer';
import { useDailyLossLimit } from './hooks/useDailyLossLimit';

export default function App() {
  const { tickers } = useDatabase();

  const theme = useWorkspaceStore((state) => state.theme);

  useEffect(() => {
    document.body.classList.remove('theme-dark', 'theme-light', 'theme-oled', 'theme-hc');
    if (theme === 'light' || theme === 'dark') {
      document.body.classList.add('theme-dark');
    } else {
      document.body.classList.add('theme-oled');
    }
  }, [theme]);

  const {
    sessionTicker,
    setSessionTicker,
    login,
    isAuthenticated,
    isLoggingIn,
    isLoginError,
    loginError,
    resetLogin
  } = useSession(tickers);


  // The remote watchlist needs a session: syncing before login only produced a
  // 401 that raced the auto-login.
  useEffect(() => {
    if (!isAuthenticated) return;
    import('./store/useWatchlistStore').then(({ useWatchlistStore }) => {
      useWatchlistStore.getState().syncWithRemote().catch(console.error);
    });
  }, [isAuthenticated]);

  const autoLoginAttempted = React.useRef(false);

  useEffect(() => {
    if (!isAuthenticated && !isLoggingIn && !autoLoginAttempted.current) {
      autoLoginAttempted.current = true;
      login().catch((err) => console.error('[App] Auto-login failed:', err));
    }
  }, [isAuthenticated, isLoggingIn, login]);

  useDailyLossLimit();
  useAutoBreakeven();
  useBreakevenServer();
  useEffect(() => startJournal(), []);
  useEffect(() => startSpreadCosts(), []);

  const {
    layoutMode,
    setLayoutMode,
    maximizedId,
    toggleMaximize,
    panelSizes,
    gridSplits,
    activeGutter,
    groupTickers,
    chartGroups,
    workspaceRef,
    handlePointerDown,
    handlePointerMove,
    handlePointerEnd,
    handleTickerChange,
    handleGroupChange,
    handleTimeframeChange,
    handleSelectChart,
    selectedChartId
  } = useWorkspace();

  const {
    drawings,
    handleUpdateDrawings
  } = useDrawings();

  return (
    <div className="app-container">
      {/* No top bar: each chart has its own header. Settings and the chart layout sit at the bottom of the left bar. */}
      <aside className="left-rail" aria-label="Workspace">
        <div className="left-rail-bottom">
          <ChartLayoutPicker layoutMode={layoutMode} setLayoutMode={setLayoutMode} />
          <SettingsMenu login={login} isLoggingIn={isLoggingIn} />
        </div>
      </aside>
      <div className="main-content" style={{ position: 'relative' }}>
        <FeedWarning isLoggingIn={isLoggingIn} />

        <ErrorBoundary>
          {isLoggingIn && !isAuthenticated ? (
            <main className="workspace" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'var(--text-secondary)' }}>
               <Activity className="animate-pulse" size={48} />
            </main>
          ) : (
              <ChartWorkspace 
                layoutMode={layoutMode}
                maximizedId={maximizedId}
                panelSizes={panelSizes}
                gridSplits={gridSplits}
                activeGutter={activeGutter}
                tickers={tickers}
                sessionTicker={sessionTicker}
                drawings={drawings}
              chartGroups={chartGroups}
              groupTickers={groupTickers}
              workspaceRef={workspaceRef}
              selectedChartId={selectedChartId}
              onSelectChart={handleSelectChart}
              onToggleMaximize={toggleMaximize}
              onUpdateDrawings={handleUpdateDrawings}
              onTickerChange={handleTickerChange}
              onTimeframeChange={handleTimeframeChange}
              onGroupChange={handleGroupChange}
              onPointerDown={handlePointerDown}
              onPointerMove={handlePointerMove}
              onPointerEnd={handlePointerEnd}
            />
          )}
        </ErrorBoundary>

        <ErrorBoundary fallback={null}>
          <BottomBar
            account={
              <ErrorBoundary fallback={<div style={{ color: 'var(--accent-red)', fontSize: '10px' }}>Account Error</div>}>
                <AccountHeader />
              </ErrorBoundary>
            }
          />
        </ErrorBoundary>
      </div>
      <ErrorBoundary fallback={null}>
        <RightDock />
      </ErrorBoundary>
      <Toaster theme="dark" position="top-right" richColors />
      <WatchlistManager />
      <AlertToast />
    </div>
  );
}
