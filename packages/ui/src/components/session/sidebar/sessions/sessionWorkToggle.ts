import { resolveGlobalSessionDirectory } from '@/stores/useGlobalSessionsStore';
import { toast } from '@/components/ui';
import type { useI18n } from '@/lib/i18n';
import { problemMessage } from '@/lib/problemMessage';
import type { Session } from '@ohpichamber/agent-contract';
import { leaveFinishedSessions } from '@/lib/sessionTabs';
import { captureRuntimeInstance } from '@/lib/runtime-switch';
import { setSidebarSessionWorkState } from './pendingSidebarEdits';
import { normalizePath } from '../utils';

export const toggleSessionWork = async (
  sessionId: string,
  directory: string | null,
  inWork: readonly Session[],
  t: ReturnType<typeof useI18n>['t'],
): Promise<void> => {
  try {
    if (inWork.length === 0) {
      await setSidebarSessionWorkState(sessionId, directory, 'open');
      return;
    }
    const current = captureRuntimeInstance();
    const results = await Promise.allSettled(inWork.map((entry) => (
      setSidebarSessionWorkState(entry.sessionId, normalizePath(resolveGlobalSessionDirectory(entry) ?? null) ?? directory, 'done')
    )));
    if (!current()) return;
    const done = results.flatMap((result, index) => (
      result.status === 'fulfilled' && result.value ? [inWork[index].sessionId] : []
    ));
    if (done.length) leaveFinishedSessions(done);
    const failure = results.find((result) => result.status === 'rejected');
    if (failure) throw failure.reason;
  } catch (error) {
    toast.error(problemMessage(error, t('sessions.sidebar.session.work.updateFailed')));
  }
};
