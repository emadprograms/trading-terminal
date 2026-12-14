import { useAlertStore } from '../store/useAlertStore';
import { useWorkspaceStore, selectEffectiveTicker } from '../store/useWorkspaceStore';

/**
 * The symbol the selected chart shows (chart '0' when none is selected): what the
 * chart reported, else the workspace store's ticker for it. Same rule as AlertsPanel.
 */
export function useSelectedChartEpic(): string {
  const chartId = useWorkspaceStore((s) => s.selectedId) ?? '0';
  const reportedEpic = useAlertStore((s) => s.chartEpics[chartId]);
  const workspaceEpic = useWorkspaceStore((s) => selectEffectiveTicker(s, chartId));
  return reportedEpic || workspaceEpic || '';
}
