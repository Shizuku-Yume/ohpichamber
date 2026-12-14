import type { TerminalBuffer, TerminalStore, TerminalStoreSlice } from './terminalStoreModel';
import {
  createTerminalTabId,
  normalizeDirectory,
  actionMutationRevisionKey,
  updateActionMutationRevision,
  nextDefaultTabLabel,
  createEmptyTab,
  createEmptyDirectoryState,
  findTabIndex,
} from './terminalStoreModel';
import { bufferKey, dropBufferKeys } from './terminalStoreBuffers';

export const createTerminalTabActions: TerminalStoreSlice<
  | 'ensureDirectory'
  | 'getDirectoryState'
  | 'getActiveTab'
  | 'createTab'
  | 'setActiveTab'
  | 'setTabLabel'
  | 'moveTab'
  | 'setTabIconKey'
  | 'closeTab'
  | 'removeDirectory'
  | 'clearAll'
> = (set, get) => ({
  ensureDirectory: (directory: string) => {
    const key = normalizeDirectory(directory);
    if (!key) return;

    set((state) => {
      if (state.sessions.has(key)) {
        return state;
      }

      const newSessions = new Map(state.sessions);
      const tabId = createTerminalTabId();
      const firstTab = createEmptyTab(tabId, 'Terminal');
      newSessions.set(key, createEmptyDirectoryState(firstTab));

      return { sessions: newSessions, nextTabId: state.nextTabId + 1 };
    });
  },

  getDirectoryState: (directory: string) => {
    const key = normalizeDirectory(directory);
    return get().sessions.get(key);
  },

  getActiveTab: (directory: string) => {
    const key = normalizeDirectory(directory);
    const entry = get().sessions.get(key);
    if (!entry) return undefined;
    const activeId = entry.activeTabId;
    if (!activeId) return entry.tabs[0];
    return entry.tabs.find((t) => t.id === activeId) ?? entry.tabs[0];
  },

  createTab: (directory: string, tabId = createTerminalTabId()) => {
    const key = normalizeDirectory(directory);
    if (!key) {
      return 'tab-invalid';
    }

    set((state) => {
      const newSessions = new Map(state.sessions);
      const existing = newSessions.get(key);

      const nextTabId = state.nextTabId + 1;
      const label = nextDefaultTabLabel(existing?.tabs ?? []);
      const tab = createEmptyTab(tabId, label);

      if (!existing) {
        newSessions.set(key, createEmptyDirectoryState(tab));
      } else {
        newSessions.set(key, {
          ...existing,
          tabs: [...existing.tabs, tab],
        });
      }

      return { sessions: newSessions, nextTabId };
    });

    return tabId;
  },

  setActiveTab: (directory: string, tabId: string) => {
    const key = normalizeDirectory(directory);
    set((state) => {
      const newSessions = new Map(state.sessions);
      const existing = newSessions.get(key);
      if (!existing) {
        return state;
      }
      if (existing.activeTabId === tabId) {
        return state;
      }
      if (findTabIndex(existing, tabId) < 0) {
        return state;
      }

      newSessions.set(key, { ...existing, activeTabId: tabId });
      return { sessions: newSessions };
    });
  },

  setTabLabel: (directory: string, tabId: string, label: string) => {
    const key = normalizeDirectory(directory);
    const normalizedLabel = label.trim();
    if (!normalizedLabel) {
      return;
    }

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

      if (existing.tabs[idx]?.label === normalizedLabel) {
        return state;
      }

      const nextTabs = [...existing.tabs];
      nextTabs[idx] = {
        ...nextTabs[idx],
        label: normalizedLabel,
      };

      newSessions.set(key, {
        ...existing,
        tabs: nextTabs,
      });
      return { sessions: newSessions };
    });
  },

  moveTab: (directory: string, tabId: string, overTabId: string) => {
    const key = normalizeDirectory(directory);
    set((state) => {
      const existing = state.sessions.get(key);
      if (!existing || tabId === overTabId) return state;
      const from = findTabIndex(existing, tabId);
      const to = findTabIndex(existing, overTabId);
      if (from < 0 || to < 0) return state;

      const nextTabs = [...existing.tabs];
      const [moved] = nextTabs.splice(from, 1);
      nextTabs.splice(to, 0, moved);
      const newSessions = new Map(state.sessions);
      newSessions.set(key, { ...existing, tabs: nextTabs });
      return { sessions: newSessions };
    });
  },

  setTabIconKey: (directory: string, tabId: string, iconKey: string | null) => {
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

      const normalizedIconKey = iconKey?.trim() || null;
      if (existing.tabs[idx]?.iconKey === normalizedIconKey) {
        return state;
      }

      const nextTabs = [...existing.tabs];
      nextTabs[idx] = {
        ...nextTabs[idx],
        iconKey: normalizedIconKey,
      };

      newSessions.set(key, {
        ...existing,
        tabs: nextTabs,
      });
      return { sessions: newSessions };
    });
  },

  closeTab: (directory: string, tabId: string) => {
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

      const closedPurpose = existing.tabs[idx].purpose;
      let actionMutationRevisions = state.actionMutationRevisions;
      let nextActionMutationRevision = state.nextActionMutationRevision;
      if (closedPurpose.type === 'project-action') {
        actionMutationRevisions = new Map(actionMutationRevisions);
        updateActionMutationRevision(actionMutationRevisions, key, closedPurpose.actionId, nextActionMutationRevision);
        nextActionMutationRevision += 1;
      }
      const mutationState = { actionMutationRevisions, nextActionMutationRevision };
      const nextTabs = existing.tabs.filter((t) => t.id !== tabId);
      const closedBufferKey = bufferKey(key, tabId);
      const nextBuffers = state.buffers.has(closedBufferKey)
        ? dropBufferKeys(state.buffers, (bufferEntryKey) => bufferEntryKey === closedBufferKey)
        : null;

      if (nextTabs.length === 0) {
        const newTabId = createTerminalTabId();
        const newTab = createEmptyTab(newTabId, 'Terminal');
        newSessions.set(key, createEmptyDirectoryState(newTab));
        const nextState: Pick<TerminalStore, 'sessions' | 'nextTabId'> & { buffers?: Map<string, TerminalBuffer> } = {
          sessions: newSessions,
          nextTabId: state.nextTabId + 1,
        };
        if (nextBuffers) {
          nextState.buffers = nextBuffers;
        }
        return { ...nextState, ...mutationState };
      }

      let nextActive = existing.activeTabId;
      if (existing.activeTabId === tabId) {
        const fallback = nextTabs[Math.min(idx, nextTabs.length - 1)];
        nextActive = fallback?.id ?? nextTabs[0]?.id ?? null;
      }

      newSessions.set(key, {
        ...existing,
        tabs: nextTabs,
        activeTabId: nextActive,
      });

      const nextState: Pick<TerminalStore, 'sessions'> & { buffers?: Map<string, TerminalBuffer> } = {
        sessions: newSessions,
      };
      if (nextBuffers) {
        nextState.buffers = nextBuffers;
      }
      return { ...nextState, ...mutationState };
    });
  },

  removeDirectory: (directory: string) => {
    const key = normalizeDirectory(directory);
    set((state) => {
      const newSessions = new Map(state.sessions);
      newSessions.delete(key);
      const prefix = bufferKey(key, '');
      const nextBuffers = dropBufferKeys(state.buffers, (entryKey) => entryKey.startsWith(prefix));
      const revisionPrefix = actionMutationRevisionKey(key, '');
      let actionMutationRevisions: Map<string, number> | undefined;
      for (const actionKey of state.actionMutationRevisions.keys()) {
        if (!actionKey.startsWith(revisionPrefix)) continue;
        actionMutationRevisions ??= new Map(state.actionMutationRevisions);
        actionMutationRevisions.delete(actionKey);
      }
      const nextState: Pick<TerminalStore, 'sessions'> & {
        buffers?: Map<string, TerminalBuffer>;
        actionMutationRevisions?: Map<string, number>;
      } = {
        sessions: newSessions,
      };
      if (nextBuffers) {
        nextState.buffers = nextBuffers;
      }
      if (actionMutationRevisions) {
        nextState.actionMutationRevisions = actionMutationRevisions;
      }
      return nextState;
    });
  },

  clearAll: () => {
    set({ sessions: new Map(), buffers: new Map(), actionMutationRevisions: new Map(), nextActionMutationRevision: 1, nextChunkId: 1, nextTabId: 1 });
  },
});
