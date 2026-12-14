import type { StateCreator } from 'zustand';
import type { TerminalReplaySize, TerminalServerSession } from '@/lib/api/types';
import { normalizeTerminalDirectory } from '@/lib/pathNormalization';
import type { TerminalTab, TerminalTabLifecycle, TerminalTabPurpose } from './terminalTab';

export type TerminalChunkSize = { cols: number; rows: number };

export interface TerminalChunk {
  id: number;
  data: string;
  replayData?: string;
  byteLength: number;
  size?: TerminalChunkSize;
  sizes?: readonly TerminalReplaySize[];
}

export type TerminalBuffer = {
  chunks: TerminalChunk[];
  byteLength: number;
  lastSequence: number;
};

export const ACTIVE_PROJECT_ACTION_LIFECYCLES: ReadonlySet<TerminalTabLifecycle> = new Set([
  'starting',
  'running',
  'stopping',
]);

export type DirectoryTerminalState = {
  tabs: TerminalTab[];
  activeTabId: string | null;
};

export const directoryMayHaveActiveProjectAction = (state: DirectoryTerminalState | undefined): boolean =>
  Boolean(state?.tabs.some((tab) => isProjectActionPurpose(tab.purpose) && tab.lifecycle !== 'exited'));

export type TerminalActionMutationRevisions = ReadonlyMap<string, number>;

type ReconcileServerSessionsOptions = {
  startedActionMutationRevisions?: TerminalActionMutationRevisions;
};

export interface TerminalStore {
  sessions: Map<string, DirectoryTerminalState>;
  buffers: Map<string, TerminalBuffer>;
  actionMutationRevisions: Map<string, number>;
  nextActionMutationRevision: number;
  nextChunkId: number;
  nextTabId: number;
  hasHydrated: boolean;

  ensureDirectory: (directory: string) => void;
  getDirectoryState: (directory: string) => DirectoryTerminalState | undefined;
  getActiveTab: (directory: string) => TerminalTab | undefined;
  getBuffer: (directory: string, tabId: string) => TerminalBuffer;
  matchesActionExecution: (directory: string, tabId: string, executionId: string | null | undefined) => boolean;
  captureStartedActionMutationRevisions: (directory: string) => TerminalActionMutationRevisions;

  createTab: (directory: string, tabId?: string) => string;
  reconcileServerSessions: (directory: string, serverSessions: TerminalServerSession[], options?: ReconcileServerSessionsOptions) => void;
  setActiveTab: (directory: string, tabId: string) => void;
  setTabLabel: (directory: string, tabId: string, label: string) => void;
  moveTab: (directory: string, tabId: string, overTabId: string) => void;
  setTabIconKey: (directory: string, tabId: string, iconKey: string | null) => void;
  closeTab: (directory: string, tabId: string) => void;

  setTabPurpose: (directory: string, tabId: string, purpose: TerminalTabPurpose) => void;
  allocateActionExecution: (directory: string, tabId: string, actionId: string) => string | null;
  setTabSessionId: (directory: string, tabId: string, sessionId: string | null, options?: { expectedExecutionId?: string | null; mode?: 'interactive' | 'command' }) => void;
  setTabLifecycle: (directory: string, tabId: string, lifecycle: TerminalTabLifecycle, options?: { expectedExecutionId?: string | null }) => void;
  setConnecting: (directory: string, tabId: string, isConnecting: boolean, options?: { expectedExecutionId?: string | null }) => void;
  replaceBuffer: (directory: string, tabId: string, content: string, sequence: number, size?: TerminalChunkSize, sizes?: readonly TerminalReplaySize[]) => void;
  appendToBuffer: (directory: string, tabId: string, chunk: string, sequence?: number, replayData?: string, size?: TerminalChunkSize) => void;
  setTabPreviewUrl: (directory: string, tabId: string, url: string | null, options?: { locked?: boolean; autoOpened?: boolean; expectedExecutionId?: string | null }) => void;
  markPreviewAutoOpened: (directory: string, tabId: string) => void;

  removeDirectory: (directory: string) => void;
  clearAll: () => void;
}

export type TerminalStoreSlice<Keys extends keyof TerminalStore> = StateCreator<TerminalStore, [], [], Pick<TerminalStore, Keys>>;

let fallbackTabId = 0;
export const createTerminalTabId = (): string => {
  if (typeof globalThis.crypto?.randomUUID === 'function') return `tab-${globalThis.crypto.randomUUID()}`;
  fallbackTabId += 1;
  return `tab-${Date.now().toString(36)}-${fallbackTabId.toString(36)}`;
};

export const isProjectActionPurpose = (purpose: TerminalTabPurpose): purpose is Extract<TerminalTabPurpose, { type: 'project-action' }> =>
  purpose.type === 'project-action';

export const shouldApplyExecutionGuard = (tab: TerminalTab, expectedExecutionId: string | null | undefined): boolean => {
  if (!isProjectActionPurpose(tab.purpose)) {
    return expectedExecutionId == null;
  }
  if (expectedExecutionId === undefined) {
    return true;
  }
  return tab.purpose.executionId === expectedExecutionId;
};

export const resetActionPreview = { previewUrl: null, previewAutoOpened: false, previewUrlLocked: false };

export const normalizeDirectory = normalizeTerminalDirectory;

export const actionMutationRevisionKey = (directory: string, actionId: string): string => `${directory}\u0000${actionId}`;

export const updateActionMutationRevision = (
  revisions: Map<string, number>,
  directory: string,
  actionId: string,
  revision: number,
) => {
  revisions.set(actionMutationRevisionKey(directory, actionId), revision);
};

const DEFAULT_TAB_LABEL_PATTERN = /^Terminal(?: (\d+))?$/;

export const nextDefaultTabLabel = (tabs: readonly TerminalTab[]): string => {
  let highest = 0;
  for (const tab of tabs) {
    const match = DEFAULT_TAB_LABEL_PATTERN.exec(tab.label);
    if (!match) continue;
    const value = match[1] ? Number.parseInt(match[1], 10) : 1;
    if (Number.isSafeInteger(value)) highest = Math.max(highest, value);
  }
  return highest === 0 ? 'Terminal' : `Terminal ${highest + 1}`;
};

export const isActiveProjectActionTab = (tab: TerminalTab): boolean =>
  tab.purpose.type === 'project-action'
  && tab.purpose.executionId !== null
  && ACTIVE_PROJECT_ACTION_LIFECYCLES.has(tab.lifecycle);

const originOf = (url: string): string | null => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

export const runningProjectActionPreviewUrls = (
  sessions: ReadonlyMap<string, DirectoryTerminalState>,
): string[] => (
  [...sessions].flatMap(([, state]) => (
    state.tabs.flatMap((tab) => (
      tab.previewUrl !== null && tab.lifecycle !== 'stopping' && isActiveProjectActionTab(tab) ? [tab.previewUrl] : []
    ))
  ))
);

export const isProjectActionRunningAtOrigin = (
  sessions: ReadonlyMap<string, DirectoryTerminalState>,
  url: string,
): boolean => {
  const origin = originOf(url);
  return origin !== null && runningProjectActionPreviewUrls(sessions).some((previewUrl) => originOf(previewUrl) === origin);
};

export const createEmptyTab = (id: string, label: string): TerminalTab => ({
  id,
  terminalSessionId: null,
  lifecycle: 'idle',
  purpose: { type: 'terminal' },
  label,
  iconKey: null,
  isConnecting: false,
  createdAt: Date.now(),
  previewUrl: null,
  previewAutoOpened: false,
  previewUrlLocked: false,
});

export const createEmptyDirectoryState = (firstTab: TerminalTab): DirectoryTerminalState => ({
  tabs: [firstTab],
  activeTabId: firstTab.id,
});

export const findTabIndex = (state: DirectoryTerminalState, tabId: string): number =>
  state.tabs.findIndex((t) => t.id === tabId);
