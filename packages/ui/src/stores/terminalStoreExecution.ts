import type { TerminalTab, TerminalTabLifecycle } from './terminalTab';
import type { TerminalBuffer, TerminalStore, TerminalStoreSlice } from './terminalStoreModel';
import {
  createTerminalTabId,
  isProjectActionPurpose,
  shouldApplyExecutionGuard,
  resetActionPreview,
  normalizeDirectory,
  actionMutationRevisionKey,
  updateActionMutationRevision,
  findTabIndex,
} from './terminalStoreModel';
import { bufferKey, dropBufferKeys } from './terminalStoreBuffers';

const createExecutionId = (): string => createTerminalTabId().replace(/^tab-/, 'exec-');

export const createTerminalExecutionActions: TerminalStoreSlice<
  | 'matchesActionExecution'
  | 'captureStartedActionMutationRevisions'
  | 'setTabPurpose'
  | 'allocateActionExecution'
  | 'setTabSessionId'
  | 'setTabLifecycle'
  | 'setConnecting'
  | 'setTabPreviewUrl'
  | 'markPreviewAutoOpened'
> = (set, get) => ({
  matchesActionExecution: (directory, tabId, executionId) => {
    const tab = get().sessions.get(normalizeDirectory(directory))?.tabs.find((entry) => entry.id === tabId);
    return Boolean(tab && isProjectActionPurpose(tab.purpose) && tab.purpose.executionId === executionId);
  },

  captureStartedActionMutationRevisions: (directory) => {
    const key = normalizeDirectory(directory);
    const prefix = actionMutationRevisionKey(key, '');
    const snapshot = new Map<string, number>();
    for (const [actionKey, revision] of get().actionMutationRevisions.entries()) {
      if (!actionKey.startsWith(prefix)) continue;
      snapshot.set(actionKey, revision);
    }
    return snapshot;
  },

  setTabPurpose: (directory, tabId, purpose) => {
    const key = normalizeDirectory(directory);
    set((state) => {
      const existing = state.sessions.get(key);
      if (!existing) return state;
      const idx = findTabIndex(existing, tabId);
      if (idx < 0) return state;
      const current = existing.tabs[idx]!;
      if (JSON.stringify(current.purpose) === JSON.stringify(purpose)) {
        return state;
      }
      const nextTabs = [...existing.tabs];
      const executionChanged = purpose.type === 'project-action' && purpose.executionId !== null
        && (current.purpose.type !== 'project-action' || current.purpose.executionId !== purpose.executionId);
      nextTabs[idx] = { ...current, purpose };
      if (executionChanged) Object.assign(nextTabs[idx], resetActionPreview);
      const keyToDrop = bufferKey(key, tabId);
      const buffers = executionChanged
        ? dropBufferKeys(state.buffers, (entry) => entry === keyToDrop) ?? state.buffers
        : state.buffers;
      const sessions = new Map(state.sessions);
      sessions.set(key, { ...existing, tabs: nextTabs });
      if (purpose.type !== 'project-action') {
        return { sessions };
      }
      const actionMutationRevisions = new Map(state.actionMutationRevisions);
      updateActionMutationRevision(actionMutationRevisions, key, purpose.actionId, state.nextActionMutationRevision);
      return { sessions, buffers, actionMutationRevisions, nextActionMutationRevision: state.nextActionMutationRevision + 1 };
    });
  },

  allocateActionExecution: (directory, tabId, actionId) => {
    const key = normalizeDirectory(directory);
    const existing = get().sessions.get(key);
    if (!existing || findTabIndex(existing, tabId) < 0) return null;
    const executionId = createExecutionId();
    set((state) => {
      const current = state.sessions.get(key);
      if (!current) return state;
      const idx = findTabIndex(current, tabId);
      if (idx < 0) return state;
      const nextTabs = [...current.tabs];
      nextTabs[idx] = {
        ...nextTabs[idx]!,
        purpose: { type: 'project-action', actionId, executionId },
        lifecycle: 'starting',
        terminalSessionId: null,
        ...resetActionPreview,
        isConnecting: false,
      };
      const sessions = new Map(state.sessions);
      sessions.set(key, { ...current, tabs: nextTabs });
      const actionMutationRevisions = new Map(state.actionMutationRevisions);
      updateActionMutationRevision(actionMutationRevisions, key, actionId, state.nextActionMutationRevision);
      const keyToDrop = bufferKey(key, tabId);
      const buffers = dropBufferKeys(state.buffers, (entry) => entry === keyToDrop) ?? state.buffers;
      return { sessions, buffers, actionMutationRevisions, nextActionMutationRevision: state.nextActionMutationRevision + 1 };
    });
    return executionId;
  },

  setTabSessionId: (directory: string, tabId: string, sessionId: string | null, options) => {
    const key = normalizeDirectory(directory);
    set((state) => {
      const newSessions = new Map(state.sessions);
      const existing = newSessions.get(key);
      if (!existing) {
        return state;
      }

      const idx = findTabIndex(existing, tabId);
      if (idx < 0) {
        return state;
      }

      const tab = existing.tabs[idx];
      if (!shouldApplyExecutionGuard(tab, options?.expectedExecutionId)) {
        return state;
      }
      const shouldResetBuffer = sessionId !== null && tab.terminalSessionId !== sessionId;

      const nextLifecycle = sessionId
        ? 'running'
        : (tab.terminalSessionId ? 'exited' : tab.lifecycle);

      const nextTab: TerminalTab = {
        ...tab,
        terminalSessionId: sessionId,
        mode: options?.mode ?? (sessionId === null || sessionId === tab.terminalSessionId ? tab.mode : undefined),
        lifecycle: nextLifecycle,
        isConnecting: false,
      };

      const resetKey = bufferKey(key, tabId);
      const nextBuffers = shouldResetBuffer && state.buffers.has(resetKey)
        ? dropBufferKeys(state.buffers, (bufferEntryKey) => bufferEntryKey === resetKey)
        : null;

      const nextTabs = [...existing.tabs];
      nextTabs[idx] = nextTab;
      newSessions.set(key, { ...existing, tabs: nextTabs });
      const nextState: Pick<TerminalStore, 'sessions' | 'nextActionMutationRevision'> & {
        buffers?: Map<string, TerminalBuffer>;
        actionMutationRevisions?: Map<string, number>;
      } = {
        sessions: newSessions,
        nextActionMutationRevision: state.nextActionMutationRevision,
      };
      if (isProjectActionPurpose(tab.purpose)) {
        const actionMutationRevisions = new Map(state.actionMutationRevisions);
        updateActionMutationRevision(actionMutationRevisions, key, tab.purpose.actionId, state.nextActionMutationRevision);
        nextState.actionMutationRevisions = actionMutationRevisions;
        nextState.nextActionMutationRevision = state.nextActionMutationRevision + 1;
      }
      if (nextBuffers) {
        nextState.buffers = nextBuffers;
      }
      return nextState;
    });
  },

  setTabLifecycle: (directory: string, tabId: string, lifecycle: TerminalTabLifecycle, options) => {
    const key = normalizeDirectory(directory);
    set((state) => {
      const newSessions = new Map(state.sessions);
      const existing = newSessions.get(key);
      if (!existing) {
        return state;
      }

      const idx = findTabIndex(existing, tabId);
      if (idx < 0) {
        return state;
      }

      if (!shouldApplyExecutionGuard(existing.tabs[idx]!, options?.expectedExecutionId)) {
        return state;
      }

      const current = existing.tabs[idx]!;
      if (current.lifecycle === lifecycle && !current.isConnecting) return state;
      const nextTabs = [...existing.tabs];
      nextTabs[idx] = { ...current, lifecycle, isConnecting: false };
      newSessions.set(key, { ...existing, tabs: nextTabs });
      if (current.purpose.type !== 'project-action' || current.lifecycle === lifecycle) return { sessions: newSessions };
      const actionMutationRevisions = new Map(state.actionMutationRevisions);
      updateActionMutationRevision(actionMutationRevisions, key, current.purpose.actionId, state.nextActionMutationRevision);
      return { sessions: newSessions, actionMutationRevisions, nextActionMutationRevision: state.nextActionMutationRevision + 1 };
    });
  },

  setConnecting: (directory: string, tabId: string, isConnecting: boolean, options) => {
    const key = normalizeDirectory(directory);
    set((state) => {
      const newSessions = new Map(state.sessions);
      const existing = newSessions.get(key);
      if (!existing) {
        return state;
      }

      const idx = findTabIndex(existing, tabId);
      if (idx < 0) {
        return state;
      }

      if (!shouldApplyExecutionGuard(existing.tabs[idx]!, options?.expectedExecutionId)) {
        return state;
      }

      const nextTabs = [...existing.tabs];
      nextTabs[idx] = { ...nextTabs[idx], isConnecting };
      newSessions.set(key, { ...existing, tabs: nextTabs });
      return { sessions: newSessions };
    });
  },

  setTabPreviewUrl: (directory: string, tabId: string, url: string | null, options = {}) => {
    const key = normalizeDirectory(directory);
    set((state) => {
      const newSessions = new Map(state.sessions);
      const existing = newSessions.get(key);
      if (!existing) {
        return state;
      }

      const idx = findTabIndex(existing, tabId);
      if (idx < 0) {
        return state;
      }

      const tab = existing.tabs[idx];
      if (!shouldApplyExecutionGuard(tab, options.expectedExecutionId)) {
        return state;
      }
      const nextPreviewAutoOpened = options.autoOpened ?? tab.previewAutoOpened;
      const nextPreviewUrlLocked = options.locked ?? tab.previewUrlLocked;
      if (tab.previewUrl === url && tab.previewAutoOpened === nextPreviewAutoOpened && tab.previewUrlLocked === nextPreviewUrlLocked) {
        return state;
      }

      const nextTabs = [...existing.tabs];
      nextTabs[idx] = {
        ...tab,
        previewUrl: url,
        previewAutoOpened: nextPreviewAutoOpened,
        previewUrlLocked: nextPreviewUrlLocked,
      };
      newSessions.set(key, { ...existing, tabs: nextTabs });
      return { sessions: newSessions };
    });
  },

  markPreviewAutoOpened: (directory: string, tabId: string) => {
    const key = normalizeDirectory(directory);
    set((state) => {
      const newSessions = new Map(state.sessions);
      const existing = newSessions.get(key);
      if (!existing) {
        return state;
      }

      const idx = findTabIndex(existing, tabId);
      if (idx < 0) {
        return state;
      }

      const tab = existing.tabs[idx];
      if (!tab.previewUrl || tab.previewAutoOpened) {
        return state;
      }

      const nextTabs = [...existing.tabs];
      nextTabs[idx] = { ...tab, previewAutoOpened: true };
      newSessions.set(key, { ...existing, tabs: nextTabs });
      return { sessions: newSessions };
    });
  },
});
