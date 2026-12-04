import express from 'express';
import { z } from 'zod';
import { PERMISSION_MODES, isAutoAnsweringMode, isPermissionMode, toPermissionMode, type PermissionMode } from './modes.js';
import type {
  PermissionAutoAcceptOptions,
  PermissionDirectory,
  PermissionPolicy,
  PermissionPolicySnapshot,
} from './contracts.js';
import { isString } from '../shared/guards.js';
import { problem } from '../shared/http-problem.js';
import type { Application } from '../shared/http-contracts.js';
import type { JsonValue } from '../shared/json-values.js';

const SETTINGS_KEY = 'permissionAutoAccept';
const DEFAULT_MODE_SETTINGS_KEY = 'permissionDefaultMode';

const storedEntrySchema = z.union([z.boolean(), z.string()]).nullable().catch(null);
const storedPolicySchema = z.object({
  sessions: z.record(z.string().min(1), storedEntrySchema).catch({}).default({}),
  revision: z.number().int().nonnegative().catch(0).default(0),
}).catch({ sessions: {}, revision: 0 });

const SetSessionPolicyBodySchema = z.object({
  directory: z.string().optional().catch(undefined),
  mode: z.union([z.enum(PERMISSION_MODES), z.string(), z.boolean()]).optional(),
  enabled: z.union([z.enum(PERMISSION_MODES), z.string(), z.boolean()]).optional(),
});

type StoredPolicy = z.output<typeof storedPolicySchema>;

const readStoredPolicy = (value: Parameters<typeof storedPolicySchema.parse>[0]): StoredPolicy =>
  storedPolicySchema.parse(value ?? {});

const hasLegacyEntries = (stored: StoredPolicy): boolean =>
  Object.values(stored.sessions).some((entry) => entry === true || entry === false);

interface NormalizedPermissionPolicy {
  policy: PermissionPolicy;
  hadLegacy: boolean;
}

const normalizePolicy = (
  value?: Parameters<typeof storedPolicySchema.parse>[0],
  legacyEnabledMode: PermissionMode = 'auto',
): NormalizedPermissionPolicy => {
  const stored = readStoredPolicy(value);
  const sessions: PermissionPolicy['sessions'] = {};
  for (const [sessionId, entry] of Object.entries(stored.sessions)) {
    const mode = toPermissionMode(entry, legacyEnabledMode);
    if (mode) sessions[sessionId] = mode;
  }
  return { policy: { sessions, revision: stored.revision }, hadLegacy: hasLegacyEntries(stored) };
};

const policyToJson = (policy: PermissionPolicy): JsonValue => ({
  sessions: Object.fromEntries(
    Object.entries(policy.sessions).filter((entry): entry is [string, PermissionMode] => entry[1] !== undefined),
  ),
  revision: policy.revision,
});

export interface ObservedPermissionSession {
  sessionId: string;
  parentSessionId?: string | null | undefined;
  rootSessionId?: string | undefined;
}

export interface PermissionAutoAcceptRoutesRuntime {
  load: () => Promise<PermissionPolicySnapshot>;
  setSessionPolicy: (sessionId: string, mode: PermissionMode | boolean | string | null | undefined, directory?: PermissionDirectory) => Promise<PermissionPolicySnapshot>;
}

export interface PermissionAutoAcceptRuntime extends PermissionAutoAcceptRoutesRuntime {
  snapshot: () => PermissionPolicySnapshot;
  observeSession: (session: ObservedPermissionSession | null | undefined) => void;
  resolveSessionMode: (sessionId: string, directory?: PermissionDirectory) => Promise<PermissionMode>;
  isSessionAutoAccepting: (sessionId: string, directory?: PermissionDirectory) => Promise<boolean>;
  isPermissionAutoAnswered: (
    sessionId: string,
    permissionId?: string | null,
    directory?: PermissionDirectory,
  ) => Promise<boolean>;
}

export function createPermissionAutoAcceptRuntime({
  readSettingsFromDiskMigrated,
  persistSettings,
  broadcastGlobalUiEvent,
  resolveSessionParent = async () => null,
  onSessionPolicyChanged = null,
}: PermissionAutoAcceptOptions): PermissionAutoAcceptRuntime {
  let policy = normalizePolicy().policy;
  let loaded = false;
  let loadPromise: Promise<PermissionPolicySnapshot> | null = null;
  let writePromise: Promise<void> = Promise.resolve();
  const lineage = new Map<string, string | null>();

  const snapshot = (): PermissionPolicySnapshot => {
    const legacySessions: Record<string, boolean> = {};
    for (const [sessionId, mode] of Object.entries(policy.sessions)) legacySessions[sessionId] = isAutoAnsweringMode(mode);
    return { sessions: legacySessions, modes: { ...policy.sessions }, revision: policy.revision };
  };

  const readPolicy = async (): Promise<PermissionPolicy> => {
    const settings = await readSettingsFromDiskMigrated();
    const stored = settings?.[SETTINGS_KEY];
    const { policy: next, hadLegacy } = normalizePolicy(stored);
    if (hadLegacy) await persistSettings({ permissionAutoAccept: policyToJson(next) });
    return next;
  };

  const load = async (): Promise<PermissionPolicySnapshot> => {
    if (loaded) return snapshot();
    if (!loadPromise) {
      loadPromise = readPolicy()
        .then((next) => {
          policy = next;
          loaded = true;
          return snapshot();
        })
        .finally(() => { loadPromise = null; });
    }
    return loadPromise;
  };

  const persistUpdate = (update: (current: PermissionPolicy) => PermissionPolicy): Promise<PermissionPolicySnapshot> => {
    const result = writePromise.then(async () => {
      const next = update(policy);
      await persistSettings({ permissionAutoAccept: policyToJson(next) });
      policy = next;
      loaded = true;
      broadcastGlobalUiEvent?.({
        type: 'ohpichamber:permission-auto-accept.updated',
        properties: snapshot(),
      });
      return snapshot();
    });
    writePromise = result.then(() => undefined, () => undefined);
    return result;
  };

  const setSessionPolicy = async (
    sessionId: string,
    mode: PermissionMode | boolean | string | null | undefined,
    directory?: PermissionDirectory,
  ): Promise<PermissionPolicySnapshot> => {
    if (!sessionId.trim()) throw new TypeError('sessionId is required');
    const parsedMode = isPermissionMode(mode) || mode === 'safety' || mode === true || mode === false ? mode : null;
    const next = toPermissionMode(parsedMode);
    if (!next) throw new TypeError('mode must be ask or auto');
    await load();
    const trimmed = sessionId.trim();
    const result = await persistUpdate((current) => ({
      ...current,
      sessions: { ...current.sessions, [trimmed]: next },
      revision: current.revision + 1,
    }));
    try { await onSessionPolicyChanged?.(trimmed, next, directory); } catch { void 0; }
    return result;
  };

  const observeSession = (session: ObservedPermissionSession | null | undefined): void => {
    if (!session || !session.sessionId) return;
    const parent = isString(session.parentSessionId) && session.parentSessionId && session.parentSessionId !== session.sessionId
      ? session.parentSessionId
      : (session.rootSessionId === session.sessionId ? null : undefined);
    if (parent === null || isString(parent)) {
      lineage.delete(session.sessionId);
      lineage.set(session.sessionId, parent);
      while (lineage.size > 10_000) {
        const oldest = lineage.keys().next().value;
        if (oldest === undefined) break;
        lineage.delete(oldest);
      }
    }
  };

  const readDefaultMode = async (): Promise<PermissionMode> => {
    const mode = (await readSettingsFromDiskMigrated())?.[DEFAULT_MODE_SETTINGS_KEY];
    // SAFETY: the disjunction narrows `mode` to PermissionMode | 'safety', both of which toPermissionMode accepts.
    return toPermissionMode(isPermissionMode(mode) || mode === 'safety' ? (mode as PermissionMode) : null) ?? 'ask';
  };

  const resolveSessionMode = async (sessionId: string, directory?: PermissionDirectory): Promise<PermissionMode> => {
    try {
      await load();
      await writePromise.catch(() => undefined);
      const seen = new Set<string>();
      let current = sessionId;
      while (current && !seen.has(current)) {
        const explicit = Object.hasOwn(policy.sessions, current) ? policy.sessions[current] : undefined;
        if (explicit !== undefined) return explicit;
        seen.add(current);
        let parent: string | null | undefined = lineage.get(current);
        if (parent === undefined) {
          parent = await resolveSessionParent(current, directory);
          if (isString(parent) && (!parent || parent === current)) parent = undefined;
          if (parent === null) lineage.set(current, null);
          else if (isString(parent)) {
            lineage.delete(current);
            lineage.set(current, parent);
          }
        }
        if (parent === null) return await readDefaultMode();
        if (parent === undefined) return 'ask';
        current = parent;
      }
      return 'ask';
    } catch {
      return 'ask';
    }
  };

  const isSessionAutoAccepting = async (sessionId: string, directory?: PermissionDirectory): Promise<boolean> =>
    isAutoAnsweringMode(await resolveSessionMode(sessionId, directory));

  const isPermissionAutoAnswered = async (
    sessionId: string,
    permissionId?: string | null,
    directory?: PermissionDirectory,
  ): Promise<boolean> => {
    void permissionId;
    return (await resolveSessionMode(sessionId, directory)) === 'auto';
  };

  return {
    snapshot,
    load,
    setSessionPolicy,
    observeSession,
    resolveSessionMode,
    isSessionAutoAccepting,
    isPermissionAutoAnswered,
  };
}

const json16Strict = express.json({ limit: '16kb', strict: true });

export function registerPermissionAutoAcceptRoutes(app: Application, runtime: PermissionAutoAcceptRoutesRuntime): void {
  app.get('/api/permission-auto-accept', async (_req, res) => {
    try {
      res.json(await runtime.load());
    } catch (error) {
      console.error('Failed to load permission auto-accept policy:', error);
      problem(res, 500, 'OPERATION_FAILED', 'Failed to load permission auto-accept policy', { title: 'Host operation failed' });
    }
  });

  app.put<JsonValue | undefined>('/api/permission-auto-accept/sessions/:sessionId', json16Strict, async (req, res) => {
    try {
      const parsed = SetSessionPolicyBodySchema.safeParse(req.body ?? {});
      const directory = parsed.success ? parsed.data.directory : undefined;
      const mode = parsed.success ? (parsed.data.mode ?? parsed.data.enabled) : undefined;
      res.json(await runtime.setSessionPolicy(req.params.sessionId ?? '', mode, directory));
    } catch (error) {
      if (error instanceof TypeError) {
        problem(res, 400, 'INVALID_REQUEST', error.message);
      } else {
        console.error('Failed to update permission auto-accept policy:', error);
        problem(res, 500, 'OPERATION_FAILED', 'Failed to update permission auto-accept policy', { title: 'Host operation failed' });
      }
    }
  });
}
