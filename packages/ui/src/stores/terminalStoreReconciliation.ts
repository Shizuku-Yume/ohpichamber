import type { TerminalServerSession } from '@/lib/api/types';
import type { TerminalTab, TerminalTabLifecycle, TerminalTabPurpose } from './terminalTab';
import type { TerminalActionMutationRevisions, TerminalStore, TerminalStoreSlice } from './terminalStoreModel';
import {
  isProjectActionPurpose,
  resetActionPreview,
  normalizeDirectory,
  actionMutationRevisionKey,
  nextDefaultTabLabel,
  createEmptyTab,
} from './terminalStoreModel';
import { bufferKey, dropBufferKeys } from './terminalStoreBuffers';

const toActionLifecycle = (status: TerminalServerSession['status']): TerminalTabLifecycle =>
  status === 'running' ? 'running' : 'exited';

const toActionPurposeFromSession = (
  purpose: Extract<TerminalServerSession['purpose'], { type: 'project-action' }>,
  status: TerminalServerSession['status'],
): Extract<TerminalTabPurpose, { type: 'project-action' }> => (status === 'running'
  ? purpose
  : { type: 'project-action', actionId: purpose.actionId, executionId: null });

const authoritativeTerminalSessions = (sessions: TerminalServerSession[]): TerminalServerSession[] => {
  const actions = new Map<string, TerminalServerSession>();
  const terminals: TerminalServerSession[] = [];
  for (const session of sessions) {
    if (session.purpose?.type !== 'project-action') {
      terminals.push(session);
      continue;
    }
    const previous = actions.get(session.purpose.actionId);
    if (!previous
      || (session.status === 'running' && previous.status !== 'running')
      || (session.status === previous.status && (
        (session.createdAt ?? 0) > (previous.createdAt ?? 0)
        || (session.createdAt === previous.createdAt && session.sessionId > previous.sessionId)
      ))) actions.set(session.purpose.actionId, session);
  }
  return [...terminals, ...actions.values()];
};

const toAdoptedActionLabel = (actionId: string): string => {
  const trimmed = actionId.trim();
  return trimmed || 'Action';
};

const hasActionMutatedSinceRequestStarted = (
  state: Pick<TerminalStore, 'actionMutationRevisions'>,
  directory: string,
  actionId: string,
  startedActionMutationRevisions: TerminalActionMutationRevisions | undefined,
): boolean => {
  if (!startedActionMutationRevisions) {
    return false;
  }
  const revisionKey = actionMutationRevisionKey(directory, actionId);
  const currentRevision = state.actionMutationRevisions.get(revisionKey) ?? 0;
  const startedRevision = startedActionMutationRevisions.get(revisionKey) ?? 0;
  return currentRevision > startedRevision;
};

const isLiveRunningTerminal = (tab: TerminalTab | undefined): boolean =>
  Boolean(tab && tab.terminalSessionId !== null && tab.lifecycle === 'running');

export const createTerminalReconciliation: TerminalStoreSlice<'reconcileServerSessions'> = (set) => ({
  reconcileServerSessions: (directory, serverSessions, options) => {
    const key = normalizeDirectory(directory);
    if (!key) return;

    set((state) => {
      const existing = state.sessions.get(key);
      if (!existing && serverSessions.length === 0) {
        return state;
      }
      const tabs = [...(existing?.tabs ?? [])];
      let buffers = state.buffers;
      let tabsChanged = false;
      let activationCandidate: { tabId: string; createdAt: number; index: number } | null = null;
      const listedActionIds = new Set<string>();
      const matchedTabIds = new Set<string>();
      const placeholder = tabs.length === 1
        && tabs[0].terminalSessionId === null
        && tabs[0].lifecycle === 'idle'
        && tabs[0].purpose.type === 'terminal'
        && !state.buffers.has(bufferKey(key, tabs[0].id))
        ? tabs[0]
        : null;
      if (placeholder && serverSessions.length > 0) tabs.length = 0;

      for (const session of authoritativeTerminalSessions(serverSessions)) {
        let matchIndex = tabs.findIndex((tab) => tab.terminalSessionId === session.sessionId || tab.id === session.sessionId);
        const sessionPurpose = session.purpose;
        const staleActionAuthority = sessionPurpose?.type === 'project-action'
          && hasActionMutatedSinceRequestStarted(state, key, sessionPurpose.actionId, options?.startedActionMutationRevisions);
        if (sessionPurpose?.type === 'project-action') {
          listedActionIds.add(sessionPurpose.actionId);
          const actionMatchIndex = tabs.findIndex((tab) => (
            isProjectActionPurpose(tab.purpose) && tab.purpose.actionId === sessionPurpose.actionId
          ));
          if (staleActionAuthority) {
            if (actionMatchIndex >= 0) {
              matchedTabIds.add(tabs[actionMatchIndex]!.id);
            }
            continue;
          }
          if (matchIndex < 0) {
            matchIndex = actionMatchIndex;
          }
          const target = matchIndex >= 0 ? tabs[matchIndex]! : null;
          if (
            target
            && session.status !== 'running'
            && target.lifecycle === 'starting'
            && isProjectActionPurpose(target.purpose)
            && target.purpose.executionId !== null
            && target.purpose.executionId !== sessionPurpose.executionId
          ) {
            matchedTabIds.add(target.id);
            continue;
          }
        }

        const nextPurpose: TerminalTabPurpose = sessionPurpose?.type === 'project-action'
          ? toActionPurposeFromSession(sessionPurpose, session.status)
          : { type: 'terminal' };

        if (matchIndex >= 0) {
          const current = tabs[matchIndex]!;
          let nextLifecycle = current.purpose.type === 'project-action' || sessionPurpose?.type === 'project-action'
            ? toActionLifecycle(session.status)
            : session.status;
          if (current.lifecycle === 'stopping' && session.status === 'running'
            && current.purpose.type === 'project-action' && nextPurpose.type === 'project-action'
            && current.purpose.executionId === nextPurpose.executionId) nextLifecycle = 'stopping';
          const nextCreatedAt = session.createdAt ?? current.createdAt;
          const executionChanged = sessionPurpose?.type === 'project-action'
            && (current.terminalSessionId !== session.sessionId
              || (nextPurpose.type === 'project-action' && nextPurpose.executionId !== null
                && (current.purpose.type !== 'project-action' || current.purpose.executionId !== nextPurpose.executionId)));
          if (executionChanged) {
            const keyToDrop = bufferKey(key, current.id);
            buffers = dropBufferKeys(buffers, (entry) => entry === keyToDrop) ?? buffers;
          }
          const activatesRunningAction = sessionPurpose?.type === 'project-action'
            && session.status === 'running'
            && (current.terminalSessionId !== session.sessionId || current.lifecycle !== 'running');
          const purposeChanged = current.purpose.type !== nextPurpose.type
            || (current.purpose.type === 'project-action' && nextPurpose.type === 'project-action'
              && (current.purpose.actionId !== nextPurpose.actionId || current.purpose.executionId !== nextPurpose.executionId || current.purpose.agentSessionId !== nextPurpose.agentSessionId));
          if (
            current.terminalSessionId !== session.sessionId
            || current.mode !== session.mode
            || current.lifecycle !== nextLifecycle
            || current.isConnecting !== false
            || current.createdAt !== nextCreatedAt
            || purposeChanged
          ) {
            tabs[matchIndex] = {
              ...current,
              terminalSessionId: session.sessionId,
              mode: session.mode,
              lifecycle: nextLifecycle,
              purpose: nextPurpose,
              isConnecting: false,
              createdAt: nextCreatedAt,
            };
            if (executionChanged) Object.assign(tabs[matchIndex], resetActionPreview);
            tabsChanged = true;
          }
          if (activatesRunningAction) {
            const candidate = { tabId: current.id, createdAt: nextCreatedAt, index: matchIndex };
            if (
              !activationCandidate
              || candidate.createdAt > activationCandidate.createdAt
              || (candidate.createdAt === activationCandidate.createdAt && candidate.index > activationCandidate.index)
            ) {
              activationCandidate = candidate;
            }
          }
          matchedTabIds.add(current.id);
          continue;
        }

        const label = sessionPurpose?.type === 'project-action'
          ? toAdoptedActionLabel(sessionPurpose.actionId)
          : (placeholder && tabs.length === 0 ? placeholder.label : nextDefaultTabLabel(tabs));
        const iconKey = sessionPurpose?.type === 'project-action' ? 'play' : null;
        const tab: TerminalTab = {
          ...createEmptyTab(session.sessionId, label),
          terminalSessionId: session.sessionId,
          mode: session.mode,
          lifecycle: sessionPurpose?.type === 'project-action' ? toActionLifecycle(session.status) : session.status,
          purpose: nextPurpose,
          iconKey,
          createdAt: session.createdAt ?? Date.now(),
        };
        tabs.push(tab);
        tabsChanged = true;
        if (sessionPurpose?.type === 'project-action' && session.status === 'running') {
          const candidate = { tabId: tab.id, createdAt: tab.createdAt, index: tabs.length - 1 };
          if (
            !activationCandidate
            || candidate.createdAt > activationCandidate.createdAt
            || (candidate.createdAt === activationCandidate.createdAt && candidate.index > activationCandidate.index)
          ) {
            activationCandidate = candidate;
          }
        }
        matchedTabIds.add(tab.id);
      }

      let changed = tabsChanged || Boolean(placeholder && serverSessions.length > 0);
      const reconciledTabs: TerminalTab[] = tabs.map((tab) => {
        if (!isProjectActionPurpose(tab.purpose)) return tab;
        if (listedActionIds.has(tab.purpose.actionId) || matchedTabIds.has(tab.id)) return tab;
        if (
          tab.lifecycle === 'starting'
          || hasActionMutatedSinceRequestStarted(state, key, tab.purpose.actionId, options?.startedActionMutationRevisions)
        ) {
          return tab;
        }
        if (tab.lifecycle === 'exited' && !tab.isConnecting) return tab;
        changed = true;
        return {
          ...tab,
          lifecycle: 'exited',
          isConnecting: false,
          purpose: { type: 'project-action', actionId: tab.purpose.actionId, executionId: null },
        };
      });

      const previousActive = existing?.activeTabId ?? null;
      const resolvedActiveTabId = previousActive && reconciledTabs.some((tab) => tab.id === previousActive)
        ? previousActive
        : reconciledTabs[0]?.id ?? null;
      const resolvedActiveTab = resolvedActiveTabId
        ? reconciledTabs.find((tab) => tab.id === resolvedActiveTabId)
        : reconciledTabs[0];
      const activeTabId = activationCandidate && !isLiveRunningTerminal(resolvedActiveTab)
        ? activationCandidate.tabId
        : resolvedActiveTabId;

      if (
        !changed
        && existing
        && activeTabId === existing.activeTabId
        && reconciledTabs.length === existing.tabs.length
        && reconciledTabs.every((tab, index) => tab === existing.tabs[index])
      ) {
        return state;
      }

      const newSessions = new Map(state.sessions);
      newSessions.set(key, { tabs: reconciledTabs, activeTabId });
      return { sessions: newSessions, buffers };
    });
  },
});
