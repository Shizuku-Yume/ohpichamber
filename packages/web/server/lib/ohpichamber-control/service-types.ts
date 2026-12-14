import type { CapturedSendOptions, HostToolEnablement, PromptRequest } from '@ohpichamber/agent-contract';
import type { createBrowserControlBroker } from '../browser-control/broker.js';
import type { createUploadStore } from '../browser-control/uploads.js';
import type { createArchiveStore } from '../ohpichamber-sessions/archive-store.js';
import type { SessionMetadata } from '../ohpichamber-sessions/session-metadata-store.js';
import type { SessionFoldersStore } from '../session-folders/contracts.js';
import type { JsonValue } from '../shared/json-values.js';
import type { WorkflowRuntime } from '../workflows/runtime.js';
import type { ControlInput } from './contracts.js';
import type { createFileOpenRequester } from './file-open.js';
import type { ProjectActionsDependencies, ProjectActionsTerminalRuntime } from './project-actions.js';
import type { ProjectKnowledgeDependencies } from './project-knowledge.js';
import type { PageAnswerInput, PageAnswersOptions, RenderPageDependencies } from './render-page.js';
import type { UsageReadDependencies } from './usage-read.js';

export interface ScheduledTaskScheduleInput {
  kind: 'daily' | 'weekly' | 'once' | 'cron';
  times?: string[];
  weekdays?: number[];
  date?: string;
  time?: string;
  cron?: string;
  timezone?: string;
}

export interface ScheduledTaskExecutionInput {
  prompt: string;
  providerID?: string;
  modelID?: string;
  useDefaults?: boolean;
  agent?: string;
  variant?: string;
  goalEnabled?: boolean;
  goalTokenBudget?: number;
}

export interface ScheduledTaskRecord {
  id?: string;
  targetSessionId?: JsonValue | undefined;
  name: string;
  enabled: boolean;
  loopFile?: string;
  schedule: ScheduledTaskScheduleInput;
  execution: ScheduledTaskExecutionInput;
}

export interface ControlScope {
  projectDirectory?: string | undefined;
  sessionId?: string | undefined;
  checkoutRemoved?: boolean | undefined;
  projectId: string;
  hostProjectId?: string | null | undefined;
  workspaceId: string;
  cwd: string;
  agentDirectory: string;
  agentDirectoryId?: string | undefined;
  displayPath?: string | undefined;
  rootSessionId?: string | undefined;
}

export interface ControlSettings {
  agentTerminalToolEnabled?: JsonValue;
  agentUsageToolEnabled?: JsonValue;
  agentActionsToolEnabled?: JsonValue;
  agentScheduleToolEnabled?: JsonValue;
  sessionWorkEnabled?: JsonValue;
  sessionGoalDefaultBudgetEnabled?: JsonValue;
  sessionGoalDefaultBudget?: number | null | undefined;
  hiddenModels?: JsonValue;
  recentModels?: JsonValue;
  favoriteModels?: JsonValue;
}

export interface ControlAgentService {
  request: (pathname: string, init?: RequestInit) => Promise<Response>;
}

export interface ControlHistoryMessage {
  messageId?: string;
  role: string;
  turnId: string;
  createdAt?: number;
  providerId?: string | null | undefined;
  modelId?: string | null | undefined;
  parts?: ReadonlyArray<{ type: string; content?: string }>;
}

export interface ControlHistoryTurn {
  turnId: string;
  finishedAt?: number | undefined;
}

export interface ControlSessionDispatchPayload {
  folder?: { id: string; name: string } | null;
  folderError?: string;
  sessionId?: string | undefined;
  id?: string | undefined;
  session?: { sessionId?: string | undefined; id?: string | undefined; rootSessionId?: string | undefined; title?: string | undefined; runtimeStatus?: string | undefined } | null | undefined;
  run?: { runId?: string | undefined; sessionId?: string | undefined } | null | undefined;
  baselineAssistantMessageId?: string | undefined;
  baselineIdleRecordId?: string | null | undefined;
  promptDispatched?: boolean | undefined;
}

export interface ControlSessionService {
  open: (sessionId: string) => Promise<{
    session?: { sessionId?: string; rootSessionId?: string; title?: string | null | undefined; runtimeStatus?: string } | null;
  }>;
  getMetadata: (sessionId: string) => Promise<{
    sessionId?: string;
    revision?: string;
    metadata?: SessionMetadata | JsonValue | null;
  }>;
  history: (sessionId: string, query: string) => Promise<{
    turns?: readonly ControlHistoryTurn[];
    messages?: readonly ControlHistoryMessage[];
    nextCursor?: string | null | undefined;
  }>;
  list: (workspaceId: string) => Promise<{
    items?: ReadonlyArray<{ sessionId?: string; id?: string; runtimeStatus?: string }>;
  }>;
  create: (payload: {
    projectId: string;
    workspaceId: string;
    options: CapturedSendOptions;
    title?: string;
  }) => Promise<ControlSessionDispatchPayload>;
  send: (sessionId: string, payload: PromptRequest) => Promise<ControlSessionDispatchPayload>;
  fork: (sessionId: string, payload: { messageId?: string }) => Promise<ControlSessionDispatchPayload>;
  control?: ((sessionId: string, operation: {
    type: 'goal';
    op: 'create';
    objective: string;
    tokenBudget: number | null;
    providerId?: string;
    modelId?: string;
    variant: string | null;
    reasoningEffort: string | null;
  }) => Promise<{ type?: string; mode?: { kind?: string; status?: string } } | { run: { runId: string; sessionId: string } }>) | undefined;
  resolveDirectory: (input: { workspaceId?: string; projectId?: string }) => Promise<string>;
  moveToWorktree?: ((
    sessionId: string,
    payload: {
      worktree: { name?: string; branchName?: string; startRef?: string; existingBranch?: string };
      carry: JsonValue[];
    },
    options: { contextSessionId?: string | null | undefined },
  ) => Promise<JsonValue | object>) | undefined;
}

export interface ControlScheduledTaskService {
  status: () => Promise<JsonValue | object>;
  resolveProjectID: (input: { projectId?: string; workspaceId?: string }) => Promise<string>;
  list: (projectId: string) => Promise<readonly ScheduledTaskRecord[]>;
  upsert: (projectId: string, task: ScheduledTaskRecord) => Promise<{ task: ScheduledTaskRecord; created?: boolean }>;
  run: (projectId: string, taskId: string) => Promise<JsonValue | object>;
  remove: (projectId: string, taskId: string) => Promise<readonly ScheduledTaskRecord[]>;
  setEnabled: (projectId: string, taskId: string, enabled: boolean) => Promise<ScheduledTaskRecord | null | undefined>;
}

export type ControlNotifyResult =
  | { status: 200; body: { delivered: false; reason: 'notifications-disabled' } | { delivered: true }; problem?: undefined }
  | { status: number; problem: { detail: string }; body?: undefined };

export interface ControlProjectsListing {
  items: ReadonlyArray<{ projectId: string; name?: string; workspaceIds?: readonly string[] }>;
  errors: object;
}

export interface ControlWorkspaceScopesListing {
  items: ReadonlyArray<{ workspaceId: string }>;
  errors: object;
}

export interface ControlDispatchResults {
  register: (input: {
    parentSessionId: string;
    sessionId: string;
    dispatchedAt: number;
    afterIdleId?: string | null | undefined;
  }) => Promise<JsonValue | void | undefined>;
}

export interface ControlPrWatch {
  watch: (input: { sessionID: string | null; directory: string | null; url: JsonValue | undefined }) => Promise<JsonValue | object>;
  unwatch: (sessionID: string | null) => Promise<JsonValue | object>;
}

export interface ControlWaits {
  listWaits: (sessionId: string | null | undefined) => Promise<JsonValue | object>;
  stopWaits: (sessionId: string | null | undefined, waitId: ControlInput['waitId']) => Promise<JsonValue | object>;
  startWait: (input: { sessionID: string | null | undefined; directory: string | null; source: ControlInput['source']; args: ControlInput['args'] }) => Promise<JsonValue | object>;
}

export interface ControlSessionLinks {
  link: (input: { sessionId: string | null; directory: string | null; link: JsonValue | undefined }) => Promise<JsonValue | object>;
}

export interface OhPiChamberControlDependencies {
  onSessionFoldersChanged?: ((updatedAt: number) => void) | undefined;
  sessionFoldersStore?: Pick<SessionFoldersStore, 'get' | 'applyChanges'> | undefined;
  readSettingsFromDiskMigrated: () => Promise<ControlSettings | null | undefined>;
  readHostToolEnablement?: (() => HostToolEnablement) | undefined;
  service: ControlAgentService;
  sessionService: ControlSessionService;
  resolveSessionScope: (sessionId: string) => Promise<ControlScope | null | undefined>;
  resolveWorkspaceScope: (workspaceId: string) => Promise<ControlScope | null | undefined>;
  listWorkspaceScopes: () => Promise<ControlWorkspaceScopesListing>;
  listProjects: () => Promise<ControlProjectsListing>;
  scheduledTaskService: ControlScheduledTaskService;
  browserControl?: Pick<ReturnType<typeof createBrowserControlBroker>, 'request'> | null;
  browserUploads?: Pick<ReturnType<typeof createUploadStore>, 'put'> | null;
  getTerminalRuntime?: (() => ProjectActionsTerminalRuntime | null) | null;
  projectActions?: Omit<ProjectActionsDependencies, 'getTerminalRuntime'> | null;
  loadQuota?: ((scope: ControlScope) => ReturnType<UsageReadDependencies['loadQuota']>) | null;
  updateSessionMetadata?: ((
    sessionId: string,
    decide: (current: SessionMetadata | JsonValue | null) => JsonValue | null,
    options: { directory: string },
  ) => Promise<{ changed: boolean }>) | null;
  isWorktreePinned?: ((directory: string) => Promise<boolean>) | undefined;
  chatRoots?: readonly string[] | undefined;
  fileOpen?: Pick<ReturnType<typeof createFileOpenRequester>, 'request'> | null;
  notifyUser?: ((input: {
    title: JsonValue | undefined;
    body: JsonValue | undefined;
    showWhenFocused: JsonValue | undefined;
    sessionId?: string | undefined;
    directory?: string | undefined;
  }) => Promise<ControlNotifyResult>) | null;
  projectContextRuntime?: ProjectKnowledgeDependencies['projectContextRuntime'];
  resolveProjectContextId?: ProjectKnowledgeDependencies['resolveProjectContextId'];
  showPlan?: ProjectKnowledgeDependencies['showPlan'];
  isKnowledgeToolEnabled?: (() => Promise<boolean>) | undefined;
  sessionLinks?: ControlSessionLinks | null;
  isRenderToolEnabled?: (() => Promise<boolean>) | undefined;
  isSecretToolEnabled?: (() => Promise<boolean>) | undefined;
  hasUnreadChat?: ((sessionId: string) => Promise<boolean>) | undefined;
  onPageWaitChange?: PageAnswersOptions['onWaitChange'];
  dispatchResults?: ControlDispatchResults | null;
  prWatch?: ControlPrWatch | null;
  waits?: ControlWaits | null;
  laterPages?: (RenderPageDependencies['laterPages'] & { answer: (input: PageAnswerInput) => Promise<{ answered: boolean }> }) | null;
  sharePages?: RenderPageDependencies['sharePages'];
  archiveStore?: Pick<ReturnType<typeof createArchiveStore>, 'archivedAt'> | null;
  workflowRuntime?: WorkflowRuntime | null;
  sleep?: ((duration: number) => Promise<void>) | undefined;
  now?: (() => number) | undefined;
}
