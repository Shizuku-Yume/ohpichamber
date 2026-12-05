import { z } from 'zod';
import type { Message } from '@ohpichamber/agent-contract';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { getRememberedSessionDirectory } from '@/sync/session-selection';
import { hasElectronRuntime } from '@/lib/desktop';
import { useDirectoryStore } from '@/stores/useDirectoryStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { canonicalClient } from '@/api/canonicalClient';
import { hostFilesystem } from '@/lib/host-filesystem';
import { checkIsGitRepository } from '@/lib/gitApi';
import { streamDebugEnabled } from '@/stores/utils/streamDebug';
import { copyTextToClipboard as copyPlainTextToClipboard, type ClipboardCopyResult } from '@/lib/clipboard';
import { getSyncSessions, getSyncMessages, getSyncParts, getAllSyncSessions, getSyncSessionDirectory, getDirectoryState } from '@/sync/sync-refs';
import {
  describeSessionDirectorySources,
  resolveSessionDirectoryFromSources,
  type SessionDirectoryResolution,
  type SessionDirectorySource,
} from '@/sync/session-directory-resolution';
import { useSessionWorktreeStore } from '@/sync/session-worktree-store';
import { getRecentSendFailures, type SendFailureRecord } from '@/sync/send-failure-log';
import { getRecentSessionErrors, type SessionErrorRecord } from '@/sync/session-error-log';
import { buildRuntimeStatusReport } from '@/lib/runtimeStatus';
import { getAttachedSessionDirectory } from '@/sync/session-worktree-contract';
import { useStreamingStore } from '@/sync/streaming';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { getRegisteredRuntimeAPIs } from '@/contexts/runtimeAPIRegistry';
import {
  getLastAssistantMessage,
  truncateString,
  truncateMessages,
  checkLastMessage,
  findEmptyMessages,
  showRetryHelp,
  analyzeMessageCompletionConsistency,
  checkCompletionStatus,
} from '@/lib/debugMessages';

const DebugLocationSchema = z.object({ directory: z.string().optional(), worktree: z.string().optional() });
const DebugHostHealthSchema = z.object({
  status: z.string(),
  ohpichamberVersion: z.string().optional(),
  runtime: z.string().optional(),
  agentService: z.object({ phase: z.string(), pid: z.number().nullable(), port: z.number().nullable() }).optional(),
});
type DebugHostHealthReport =
  | {
    status: number;
    ok: boolean;
    hostStatus: string | null;
    version: string | null;
    runtime: string | null;
    agentService: z.infer<typeof DebugHostHealthSchema>['agentService'] | null;
  }
  | { error: string };

type SessionDirectoryReport = {
  sessionId: string;
  isCurrentSession: boolean;
  routedDirectory: string | null;
  resolvedFrom: SessionDirectorySource;
  conflict: SessionDirectoryResolution['conflict'];
  sources: Array<{ source: SessionDirectorySource; directory: string }>;
  details: {
    owningChildStore: string | null;
    sessionDisplayPath: string | null;
    sessionIndexed: boolean;
    currentSessionDirectory: string | null;
    rememberedForRuntime: string | null;
    persistedAcrossRestarts: string | null;
    activeDirectory: string | null;
    hostDirectory: string | null;
  };
};

type AppStatusReport = {
  runtime: { platform: string | null; isDesktop: boolean; hasRuntimeApis: boolean; desktopServerOrigin: string | null };
  location: { href: string | null; origin: string | null } | null;
  directories: Record<string, unknown>;
  projects: Record<string, unknown>;
  sessions: Record<string, unknown>;
  worktrees: Record<string, unknown>;
  git: { isGitRepo: boolean | null; error?: string };
  localStorage: Record<string, unknown>;
  host: Record<string, unknown>;
  agentService: Record<string, unknown>;
  ohpichamber: Record<string, unknown>;
  recentSendFailures: SendFailureRecord[];
  recentSessionErrors: SessionErrorRecord[];
  currentSessionDirectoryResolution: SessionDirectoryReport | null;
};

export const debugUtils = {

  getLastAssistantMessage,

  truncateString,

  truncateMessages,

  getCachedMessageCount(sessionId: string, directory?: string) {
    const state = getDirectoryState(directory);
    return state?.message[sessionId]?.length ?? -1;
  },

  getAllMessages(truncate: boolean = false): Message[] {
    const state = useSessionUIStore.getState();
    const currentSessionId = state.currentSessionId;

    if (!currentSessionId) {
      console.log('[ERROR] No active session');
      return [];
    }

    const messages = getSyncMessages(currentSessionId);
    console.log(`[MESSAGES] Total messages in session: ${messages.length}`);

    messages.forEach((msg, idx) => {
      const msgParts = getSyncParts(msg.messageId);
      console.log(`[${idx}] ${msg.role} - ${msg.messageId} - ${msgParts.length} parts`);
    });

    return truncate ? truncateMessages(messages) : messages;
  },

  async getAppStatus(): Promise<AppStatusReport> {
    const directoryState = useDirectoryStore.getState();
    const sessionState = useSessionUIStore.getState();
    const projectsState = useProjectsStore.getState();
    const currentDirectory = directoryState.currentDirectory || null;
    const hostDirectory = hostFilesystem.getDirectory() ?? null;

    const sessions = getSyncSessions();
    const sessionDirectories = new Set<string>();
    const sessionDirectoryCounts: Record<string, number> = {};

    sessions.forEach((session) => {
      const directory = getSyncSessionDirectory(session.sessionId);
      if (typeof directory === 'string' && directory.trim().length > 0) {
        sessionDirectories.add(directory);
        sessionDirectoryCounts[directory] = (sessionDirectoryCounts[directory] ?? 0) + 1;
      } else {
        sessionDirectoryCounts['(none)'] = (sessionDirectoryCounts['(none)'] ?? 0) + 1;
      }
    });

    const localStorageSnapshot = (() => {
      if (typeof window === 'undefined') {
        return { available: false };
      }
      try {
        return {
          available: true,
          lastDirectory: window.localStorage.getItem('lastDirectory'),
          homeDirectory: window.localStorage.getItem('homeDirectory'),
        };
      } catch (error) {
        return {
          available: false,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    })();

    const runtimeApis = getRegisteredRuntimeAPIs();
    const isDesktopRuntime = hasElectronRuntime();

    const safeJson = async (resp: Response) => {
      try {
        return await resp.json();
      } catch {
        return null;
      }
    };


    const safeFetchJson = async (url: string): Promise<unknown> => {
      try {
        const resp = await runtimeFetch(url);
        return resp.ok ? await safeJson(resp) : { status: resp.status };
      } catch (error) {
        return { error: error instanceof Error ? error.message : String(error) };
      }
    };

    let pathInfo: unknown = null;
    let projectInfo: unknown = null;
    let settingsInfo: unknown = null;
    let hostHealth: DebugHostHealthReport | null = null;
    let agentServiceReadiness: { ready: boolean; error?: string } = { ready: false };

    if (currentDirectory) {
      try {
        const workspace = await canonicalClient.resolveWorkspace(currentDirectory);
        pathInfo = {
          directory: currentDirectory,
          worktree: workspace.displayPath,
          workspaceId: workspace.workspaceId,
          projectId: workspace.projectId,
        };
      } catch (error) {
        pathInfo = { error: error instanceof Error ? error.message : String(error) };
      }
    } else {
      pathInfo = { error: 'No active workspace directory' };
    }
    const locationInfo = DebugLocationSchema.safeParse(pathInfo).data;
    projectInfo = projectsState.getActiveProject();

    settingsInfo = await safeFetchJson('/api/config/settings');

    try {
      const resp = await runtimeFetch('/health');
      const body = await safeJson(resp);
      const health = DebugHostHealthSchema.safeParse(body).data;
      hostHealth = {
        status: resp.status,
        ok: resp.ok,
        hostStatus: health?.status ?? null,
        version: health?.ohpichamberVersion ?? null,
        runtime: health?.runtime ?? null,
        agentService: health?.agentService ?? null,
      };
    } catch (error) {
      hostHealth = { error: error instanceof Error ? error.message : String(error) };
    }

    try {
      agentServiceReadiness = { ready: await canonicalClient.checkReady() };
    } catch {
      agentServiceReadiness = { ready: false, error: 'readiness request failed' };
    }

    let gitCheck: { isGitRepo: boolean | null; error?: string } = { isGitRepo: null };
    if (currentDirectory) {
      try {
        gitCheck.isGitRepo = await checkIsGitRepository(currentDirectory);
      } catch (error) {
        gitCheck = {
          isGitRepo: null,
          error: error instanceof Error ? error.message : String(error),
        };
      }
    }

    const projectSamples = projectsState.projects.map((project) => ({
      id: project.id,
      path: project.path,
      label: project.label,
    }));

    const report = {
      runtime: {
        platform: runtimeApis?.runtime?.platform ?? null,
        isDesktop: isDesktopRuntime,
        hasRuntimeApis: Boolean(runtimeApis),
        desktopServerOrigin: null,
      },
      location: typeof window !== 'undefined'
        ? {
          href: window.location?.href ?? null,
          origin: window.location?.origin ?? null,
        }
        : null,
      directories: {
        currentDirectory,
        hostDirectory: locationInfo?.directory
          || locationInfo?.worktree
          || hostDirectory,
        homeDirectory: directoryState.homeDirectory || null,
        isHomeReady: directoryState.isHomeReady,
        hasPersistedDirectory: directoryState.hasPersistedDirectory,
        isSwitchingDirectory: directoryState.isSwitchingDirectory,
      },
      projects: {
        total: projectsState.projects.length,
        activeProjectId: projectsState.activeProjectId,
        samples: projectSamples,
      },
      sessions: {
        total: sessions.length,
        currentSessionId: sessionState.currentSessionId,
        lastLoadedDirectory: sessionState.lastLoadedDirectory,
        uniqueDirectories: sessionDirectories.size,
        directorySamples: Array.from(sessionDirectories).slice(0, 5),
        directoryCounts: sessionDirectoryCounts,
      },
      worktrees: {
        available: useSessionWorktreeStore.getState().availableWorktrees.length,
        metadataEntries: useSessionWorktreeStore.getState().worktreeMetadata.size,
      },
      git: gitCheck,
      localStorage: localStorageSnapshot,
      host: {
        pathInfo,
        projectInfo,
        health: hostHealth,
      },
      agentService: agentServiceReadiness,
      ohpichamber: {
        settingsInfo,
      },
      recentSendFailures: getRecentSendFailures(),
      recentSessionErrors: getRecentSessionErrors(),
      currentSessionDirectoryResolution: sessionState.currentSessionId
        ? this.diagnoseSessionDirectory(sessionState.currentSessionId)
        : null,
    };

    console.log('[DEBUG] App status snapshot:', report);
    return report;
  },

  /**
   * The same text the Runtime Status dialog shows, for a console or remote
   * session that cannot open the dialog.
   */
  async statusReport(): Promise<string> {
    const text = await buildRuntimeStatusReport();
    console.log(text);
    return text;
  },

  /**
   * Prompt sends that were rejected and rolled back in this app session.
   * Newest first; empty means no send was rejected.
   */
  getRecentSendFailures(): SendFailureRecord[] {
    const failures = getRecentSendFailures();
    if (failures.length === 0) {
      console.log('[OK] No prompt sends were rejected in this session.');
    } else {
      console.warn(`[ALERT] ${failures.length} rejected prompt send(s):`);
      console.table(failures);
    }
    return failures;
  },

  /**
   * Report how a session's directory is resolved, from every source, in
   * precedence order. A send is routed by the winning value, so a disagreement
   * here explains a prompt that vanishes without an error: it was posted
   * against a directory that does not own the session.
   */
  diagnoseSessionDirectory(sessionId?: string): SessionDirectoryReport | null {
    const sessionState = useSessionUIStore.getState();
    const targetSessionId = sessionId ?? sessionState.currentSessionId;

    if (!targetSessionId) {
      console.log('[ERROR] No session selected and no session id passed');
      return null;
    }

    const attachment = getAttachedSessionDirectory(
      useSessionWorktreeStore.getState().getAttachment(targetSessionId),
    );
    const worktreeMetadata = useSessionWorktreeStore.getState().worktreeMetadata.get(targetSessionId)?.path ?? null;
    const owningStoreDirectory = getSyncSessionDirectory(targetSessionId);
    const sessionRecord = getAllSyncSessions().find((session) => session.sessionId === targetSessionId);
    const selected = targetSessionId === sessionState.currentSessionId
      ? sessionState.currentSessionDirectory
      : null;

    const remembered = getRememberedSessionDirectory(targetSessionId);

    const sources = {
      attachment,
      worktreeMetadata,
      // Native routing comes from workspace ownership, not public display paths.
      authoritative: owningStoreDirectory,
      selected,
      remembered: remembered.runtime,
    };

    const resolution = resolveSessionDirectoryFromSources(sources);
    const routedDirectory = sessionState.getDirectoryForSession(targetSessionId);

    const report = {
      sessionId: targetSessionId,
      isCurrentSession: targetSessionId === sessionState.currentSessionId,
      routedDirectory,
      resolvedFrom: resolution.source,
      conflict: resolution.conflict,
      sources: describeSessionDirectorySources(sources),
      details: {
        owningChildStore: owningStoreDirectory,
        sessionDisplayPath: sessionRecord?.displayPath ?? null,
        sessionIndexed: Boolean(sessionRecord),
        currentSessionDirectory: sessionState.currentSessionDirectory,
        rememberedForRuntime: remembered.runtime,
        persistedAcrossRestarts: remembered.persisted,
        activeDirectory: useDirectoryStore.getState().currentDirectory ?? null,
        hostDirectory: hostFilesystem.getDirectory() ?? null,
      },
    };

    console.log('[DEBUG] Session directory resolution:', report);
    if (resolution.conflict) {
      console.warn(
        `[ALERT] Directory sources disagree: using "${resolution.directory}" (${resolution.source}) `
        + `while "${resolution.conflict.directory}" came from ${resolution.conflict.source}.`,
      );
    } else if (!routedDirectory) {
      console.warn('[ALERT] No directory resolved for this session — sends fall back to the active directory.');
    } else {
      console.log('[OK] All known sources agree on the session directory.');
    }

    return report;
  },

  async buildDiagnosticsReport(): Promise<string> {
    const report = await this.getAppStatus();
    return JSON.stringify(report, null, 2);
  },

  async copyTextToClipboard(text: string): Promise<ClipboardCopyResult> {
    return copyPlainTextToClipboard(text);
  },

  async copyDiagnosticsReport(): Promise<ClipboardCopyResult & { report: string }> {
    const report = await this.buildDiagnosticsReport();
    const result = await this.copyTextToClipboard(report);
    return { ...result, report } as const;
  },

  checkLastMessage,

  getStreamingState() {
    const sessionState = useSessionUIStore.getState();
    const streamingState = useStreamingStore.getState();
    const currentStreamingId = sessionState.currentSessionId
      ? streamingState.streamingMessageIds.get(sessionState.currentSessionId) ?? null
      : null;
    console.log('[STREAM] Streaming State:', {
      streamingMessageId: currentStreamingId,
      streamingMessageIds: Array.from(streamingState.streamingMessageIds.entries()),
      messageStreamStates: Array.from(streamingState.messageStreamStates.entries()),
    });
    return {
      streamingMessageId: currentStreamingId,
      streamingMessageIds: streamingState.streamingMessageIds,
      streamStates: streamingState.messageStreamStates,
    };
  },

  findEmptyMessages,

  showRetryHelp,

  analyzeMessageCompletionConsistency,

  checkCompletionStatus,
};

if (typeof window !== 'undefined') {
  Object.assign(window, { __opencodeDebug: debugUtils });
  if (streamDebugEnabled()) {
    console.log('[DEBUG] OpenCode Debug Utils loaded! Use window.__opencodeDebug in console');
    console.log('Available commands:');
    console.log('  __opencodeDebug.getLastAssistantMessage() - Get last assistant message details');
    console.log('  __opencodeDebug.getAllMessages(truncate?) - List all messages (truncate=true for short preview)');
    console.log('  __opencodeDebug.truncateMessages(messages) - Truncate long fields in messages array');
    console.log('  __opencodeDebug.getAppStatus() - Show app status snapshot');
    console.log('  __opencodeDebug.diagnoseSessionDirectory(sessionId?) - Show how the session directory is resolved');
    console.log('  __opencodeDebug.getRecentSendFailures() - List prompt sends that were rejected and rolled back');
    console.log('  __opencodeDebug.checkLastMessage() - Check if last message is problematic');
    console.log('  __opencodeDebug.findEmptyMessages() - Find all empty assistant messages');
    console.log('  __opencodeDebug.showRetryHelp() - Show instructions for handling empty responses');
    console.log('  __opencodeDebug.getStreamingState() - Get streaming state info');
    console.log('  __opencodeDebug.analyzeMessageCompletionConsistency(opts?) - Compare time.completed vs part timings');
    console.log('  __opencodeDebug.checkCompletionStatus() - Check completion status of last message');
  }

  window.addEventListener('error', (event) => {
    try {
      const message = event.message || '';
      const source = event.filename || '';
      if (
        typeof message === 'string' &&
        message.includes("this._renderer.value.dimensions") &&
        /xterm/i.test(String(source))
      ) {
        event.preventDefault();
      }
    } catch { /* ignored */ }
  });
}
