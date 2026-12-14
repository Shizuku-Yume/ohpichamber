import { create } from 'zustand';
import { devtools, persist, createJSONStorage } from 'zustand/middleware';
import type { PersistStorage } from 'zustand/middleware';
import { z } from 'zod';
import { getSafeSessionStorage } from '@/stores/utils/safeStorage';
import type { TerminalTab, TerminalTabPurpose } from './terminalTab';
import { isNonNullObject } from '@/lib/guards';
import type { DirectoryTerminalState, TerminalStore } from './terminalStoreModel';
import { createTerminalTabId } from './terminalStoreModel';
import { createTerminalBufferActions } from './terminalStoreBuffers';
import { createTerminalTabActions } from './terminalStoreTabs';
import { createTerminalReconciliation } from './terminalStoreReconciliation';
import { createTerminalExecutionActions } from './terminalStoreExecution';

export type { TerminalTab } from './terminalTab';
export type { TerminalChunk, TerminalChunkSize } from './terminalStoreModel';
export {
  ACTIVE_PROJECT_ACTION_LIFECYCLES,
  createTerminalTabId,
  directoryMayHaveActiveProjectAction,
  isActiveProjectActionTab,
  isProjectActionRunningAtOrigin,
  runningProjectActionPreviewUrls,
} from './terminalStoreModel';

const TERMINAL_STORE_NAME = 'terminal-store';
let hydrationListenerAttached = false;
const persistedProjectActionPurposeSchema = z.object({
  type: z.literal('project-action'),
  actionId: z.string(),
});

type PersistedTerminalTabPurpose =
  | { type: 'terminal' }
  | { type: 'project-action'; actionId: string };

type PersistedTerminalTab = Pick<TerminalTab, 'id' | 'label' | 'iconKey' | 'createdAt'> & {
  purpose?: PersistedTerminalTabPurpose;
  mode?: 'command';
};

type PersistedDirectoryTerminalState = {
  tabs: PersistedTerminalTab[];
  activeTabId: string | null;
};

type PersistedTerminalStoreState = {
  sessions: Array<[string, PersistedDirectoryTerminalState]>;
  nextTabId: number;
};

const tabIdNumber = (tabId: string): number | null => {
  const match = /^tab-(\d+)$/.exec(tabId);
  if (!match) return null;
  const num = Number(match[1]);
  return Number.isFinite(num) ? num : null;
};

let lastPartializeInput: { sessions: unknown; nextTabId: number } | null = null;
let lastPartializeResult: PersistedTerminalStoreState | null = null;

const partializeTerminalStore = (state: TerminalStore): PersistedTerminalStoreState => {
  if (
    lastPartializeResult
    && lastPartializeInput?.sessions === state.sessions
    && lastPartializeInput.nextTabId === state.nextTabId
  ) {
    return lastPartializeResult;
  }

  const result: PersistedTerminalStoreState = {
    sessions: Array.from(state.sessions.entries()).map(([directory, dirState]) => [
      directory,
      {
        activeTabId: dirState.activeTabId,
        tabs: dirState.tabs.map((tab) => ({
          id: tab.id,
          label: tab.label,
          iconKey: tab.iconKey,
          createdAt: tab.createdAt,
          purpose: tab.purpose.type === 'project-action'
            ? { type: 'project-action', actionId: tab.purpose.actionId }
            : { type: 'terminal' },
          mode: tab.purpose.type === 'terminal' && tab.mode === 'command' ? 'command' : undefined,
        })),
      },
    ]),
    nextTabId: state.nextTabId,
  };

  lastPartializeInput = { sessions: state.sessions, nextTabId: state.nextTabId };
  lastPartializeResult = result;
  return result;
};

const createDedupedTerminalStorage = (): PersistStorage<PersistedTerminalStoreState> | undefined => {
  const base = createJSONStorage<PersistedTerminalStoreState>(() => getSafeSessionStorage());
  if (!base) return undefined;

  let lastWrittenState: PersistedTerminalStoreState | null = null;
  return {
    getItem: (name) => base.getItem(name),
    setItem: (name, value) => {
      if (value.state === lastWrittenState) return;
      lastWrittenState = value.state;
      return base.setItem(name, value);
    },
    removeItem: (name) => {
      lastWrittenState = null;
      return base.removeItem(name);
    },
  };
};

export const useTerminalStore = create<TerminalStore>()(
  devtools(
    persist(
      (set, get, store) => ({
        sessions: new Map(),
        buffers: new Map(),
        actionMutationRevisions: new Map(),
        nextActionMutationRevision: 1,
        nextChunkId: 1,
        nextTabId: 1,
        hasHydrated: typeof window === 'undefined',

        ...createTerminalTabActions(set, get, store),
        ...createTerminalReconciliation(set, get, store),
        ...createTerminalExecutionActions(set, get, store),
        ...createTerminalBufferActions(set, get, store),
      }),
      {
        name: TERMINAL_STORE_NAME,
        storage: createDedupedTerminalStorage(),
        partialize: partializeTerminalStore,
        merge: (persistedState, currentState) => {
          if (!isNonNullObject(persistedState)) {
            return currentState;
          }

          const rawSessions = Array.isArray(persistedState.sessions)
            ? (persistedState.sessions as PersistedTerminalStoreState['sessions'])
            : [];

          const sessions = new Map<string, DirectoryTerminalState>();
          let maxTabNum = 0;

          for (const entry of rawSessions) {
            if (!Array.isArray(entry) || entry.length !== 2) {
              continue;
            }

            const [directory, rawState] = entry as [unknown, unknown];
            if (typeof directory !== 'string' || !isNonNullObject(rawState)) {
              continue;
            }

            const rawTabs = Array.isArray(rawState.tabs) ? (rawState.tabs as unknown[]) : [];
            const tabs: TerminalTab[] = [];
            const migratedTabIds = new Map<string, string>();

            for (const rawTab of rawTabs) {
              if (!isNonNullObject(rawTab)) {
                continue;
              }

              const persistedId = typeof rawTab.id === 'string' ? rawTab.id : null;
              if (!persistedId) {
                continue;
              }

              const num = tabIdNumber(persistedId);
              if (num !== null) {
                maxTabNum = Math.max(maxTabNum, num);
              }
              const id = num === null ? persistedId : createTerminalTabId();
              migratedTabIds.set(persistedId, id);
              const persistedPurpose = persistedProjectActionPurposeSchema.safeParse(rawTab.purpose).data;
              const purpose: TerminalTabPurpose = persistedPurpose
                ? { type: 'project-action', actionId: persistedPurpose.actionId, executionId: null }
                : { type: 'terminal' };
              const commandTab = purpose.type === 'terminal' && rawTab.mode === 'command';

              tabs.push({
                id,
                label: typeof rawTab.label === 'string' ? rawTab.label : 'Terminal',
                iconKey: typeof rawTab.iconKey === 'string' ? rawTab.iconKey : null,
                terminalSessionId: null,
                mode: commandTab ? 'command' : undefined,
                lifecycle: commandTab ? 'exited' : 'idle',
                purpose,
                createdAt: typeof rawTab.createdAt === 'number' ? rawTab.createdAt : Date.now(),
                isConnecting: false,
                previewUrl: null,
                previewAutoOpened: false,
                previewUrlLocked: false,
              });
            }

            if (tabs.length === 0) {
              continue;
            }

            const activeTabId =
              typeof rawState.activeTabId === 'string' ? (rawState.activeTabId as string) : null;
            const migratedActiveTabId = activeTabId ? (migratedTabIds.get(activeTabId) ?? activeTabId) : null;
            const activeExists = migratedActiveTabId ? tabs.some((t) => t.id === migratedActiveTabId) : false;

            sessions.set(directory, {
              tabs,
              activeTabId: activeExists ? migratedActiveTabId : tabs[0].id,
            });
          }

          const persistedNextTabId =
            typeof persistedState.nextTabId === 'number' && Number.isFinite(persistedState.nextTabId)
              ? (persistedState.nextTabId as number)
              : 1;

          const nextTabId = Math.max(currentState.nextTabId, persistedNextTabId, maxTabNum + 1);

          return {
            ...currentState,
            sessions,
            buffers: new Map(),
            actionMutationRevisions: new Map(),
            nextActionMutationRevision: 1,
            nextChunkId: 1,
            nextTabId,
            hasHydrated: true,
          };
        },
      }
    )
  )
);

if (typeof window !== 'undefined' && !hydrationListenerAttached) {
  hydrationListenerAttached = true;
  const persistApi = (
    useTerminalStore as unknown as {
      persist?: {
        hasHydrated?: () => boolean;
        onFinishHydration?: (cb: () => void) => (() => void) | void;
      };
    }
  ).persist;

  const markHydrated = () => {
    if (!useTerminalStore.getState().hasHydrated) {
      useTerminalStore.setState({ hasHydrated: true });
    }
  };

  if (persistApi?.hasHydrated?.()) {
    markHydrated();
  } else if (persistApi?.onFinishHydration) {
    persistApi.onFinishHydration(markHydrated);
  } else {
    markHydrated();
  }
}
