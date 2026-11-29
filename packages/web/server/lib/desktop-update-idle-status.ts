import { readSessionActivity, type SessionStateReader, type DesktopUpdateIdle } from './desktop-update-idle.js';

type DesktopUpdateTerminal = { status: string; mode?: string | null };

type LiveWork = {
  load: () => Promise<void> | undefined;
  hasLiveWork: () => boolean;
};

export type DesktopUpdateIdleParts = {
  canReadSessions: () => boolean | Promise<boolean>;
  sessionRuntime: SessionStateReader;
  terminalRuntime: { listTerminals: () => readonly DesktopUpdateTerminal[] } | null;
  scheduledTasksRuntime: {
    getStatus: () => { runningScheduledTasksCount: number; queuedScheduledTasksCount?: number };
  };
  workflowRuntime: { hasLiveRun: () => boolean } | null;
  messageQueueRuntime: LiveWork | null;
  autoReviewRuntime: LiveWork | null;
};

export const collectDesktopUpdateIdle = async (parts: DesktopUpdateIdleParts): Promise<DesktopUpdateIdle> => {
  const unreadable: DesktopUpdateIdle = { state: 'unknown' };
  try {
    const catalogs = [parts.messageQueueRuntime, parts.autoReviewRuntime].filter((owner): owner is LiveWork => owner !== null);
    await Promise.all(catalogs.map((owner) => owner.load?.()));
    if (!(await parts.canReadSessions())) return unreadable;
    const sessions = readSessionActivity(parts.sessionRuntime);
    if (sessions !== 'idle') return { state: sessions };
    const terminals = parts.terminalRuntime?.listTerminals();
    if (!terminals) return unreadable;
    const running = terminals.filter((terminal) => terminal.status === 'running');
    if (running.some(({ mode }) => mode && mode !== 'command' && mode !== 'interactive')) return unreadable;
    if (running.length) return { state: 'busy' };
    const scheduled = parts.scheduledTasksRuntime.getStatus();
    const counts = [scheduled.runningScheduledTasksCount, scheduled.queuedScheduledTasksCount ?? 0];
    if (!counts.every(Number.isFinite)) return unreadable;
    const background = [
      parts.workflowRuntime?.hasLiveRun() ?? false,
      parts.messageQueueRuntime?.hasLiveWork() ?? false,
      parts.autoReviewRuntime?.hasLiveWork() ?? false,
    ];
    if (counts.some((count) => count > 0) || background.some(Boolean)) return { state: 'busy' };
    return { state: 'idle' };
  } catch {
    return unreadable;
  }
};
