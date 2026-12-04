import { create } from 'zustand';
import { z } from 'zod';
import { runtimeFetch, type RuntimeFetchOptions } from '@/lib/runtime-fetch';
import { getRuntimeKey } from '@/lib/runtime-switch';

const runSchema = z.object({
  originalSessionID: z.string().min(1),
  reviewSessionID: z.string().min(1),
  directory: z.string().min(1),
  status: z.enum(['running', 'clean', 'disputed', 'limit', 'failed', 'stopped']),
  step: z.enum(['handoff', 'review', 'implement']),
  round: z.number(),
  maxRounds: z.number(),
  startedAt: z.number(),
  updatedAt: z.number(),
  error: z.string().optional(),
  dispute: z.string().optional(),
});

export type AutoReviewRun = z.infer<typeof runSchema>;

const snapshotSchema = z.object({ revision: z.number(), runs: z.array(runSchema) });
const mutationSchema = z.object({ revision: z.number(), run: runSchema.nullable() });
const errorBodySchema = z.object({ error: z.string() });

export const autoReviewUpdatedEventSchema = z.object({
  type: z.literal('ohpichamber:auto-review.updated'),
  properties: z.object({
    revision: z.number(),
    originalSessionID: z.string().min(1),
    directory: z.string().min(1),
    run: runSchema.nullable(),
  }),
});

export type AutoReviewUpdatedEvent = z.infer<typeof autoReviewUpdatedEventSchema>;

type AutoReviewStartInput = {
  originalSessionID: string;
  reviewSessionID: string;
  directory: string;
  handoff?: { text: string; instructions: string };
  prompts: {
    reviewStart: string;
    reviewRules: string;
    feedbackToImplementer: string;
    responseToReviewer: string;
  };
};

const requestJson = async <T,>(schema: z.ZodType<T>, path: string, init?: RuntimeFetchOptions): Promise<T> => {
  const response = await runtimeFetch(path, init);
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(errorBodySchema.safeParse(body).data?.error ?? `Auto-review request failed (${response.status})`);
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new Error('Invalid auto-review response');
  return parsed.data;
};

const runPath = (originalSessionID: string) => `/api/auto-review/runs/${encodeURIComponent(originalSessionID)}`;

const appliedRevisions = new Map<string, number>();
let snapshotRevision = -1;
let hydrateInFlight: Promise<void> | null = null;
let hydrateGeneration = 0;

interface AutoReviewState {
  runs: Record<string, AutoReviewRun>;
  status: 'idle' | 'loading' | 'ready' | 'error';
  hydrate: () => Promise<void>;
  applyUpdate: (update: AutoReviewUpdatedEvent['properties'], expectedRuntimeKey: string) => void;
  startRun: (input: AutoReviewStartInput) => Promise<void>;
  removeRun: (originalSessionID: string, directory: string) => Promise<void>;
  resetForRuntimeSwitch: () => void;
}

export const useAutoReviewStore = create<AutoReviewState>()((set, get) => {
  const applyRun = (revision: number, originalSessionID: string, run: AutoReviewRun | null) => {
    if (run && run.originalSessionID !== originalSessionID) return;
    if (snapshotRevision > revision) return;
    const key = originalSessionID;
    if ((appliedRevisions.get(key) ?? -1) > revision) return;
    appliedRevisions.set(key, revision);
    set((state) => {
      const runs = { ...state.runs };
      if (run) runs[key] = run;
      else delete runs[key];
      return { runs };
    });
  };

  const applySnapshot = (snapshot: z.infer<typeof snapshotSchema>, runtimeKey: string) => {
    if (runtimeKey !== getRuntimeKey()) return;
    if (snapshotRevision > snapshot.revision) return;
    snapshotRevision = snapshot.revision;
    const isNewer = (key: string) => (appliedRevisions.get(key) ?? -1) > snapshot.revision;
    set((state) => {
      const runs: Record<string, AutoReviewRun> = {};
      for (const [key, run] of Object.entries(state.runs)) {
        if (isNewer(key)) runs[key] = run;
      }
      for (const run of snapshot.runs) {
        const key = run.originalSessionID;
        if (isNewer(key)) continue;
        appliedRevisions.set(key, snapshot.revision);
        runs[key] = run;
      }
      return { runs };
    });
  };

  const readSnapshot = async () => {
    const runtimeKey = getRuntimeKey();
    const snapshot = await requestJson(snapshotSchema, '/api/auto-review', {
      signal: AbortSignal.timeout(15_000),
    });
    applySnapshot(snapshot, runtimeKey);
  };

  return {
    runs: {},
    status: 'idle',

    hydrate: () => {
      if (hydrateInFlight) return hydrateInFlight;
      const runtimeKey = getRuntimeKey();
      const generation = hydrateGeneration;
      const current = () => runtimeKey === getRuntimeKey() && generation === hydrateGeneration;
      set({ status: 'loading' });
      const pending = (async () => {
        try {
          await readSnapshot();
          if (current()) set({ status: 'ready' });
        } catch (error) {
          if (current()) set({ status: 'error' });
          throw error;
        }
      })();
      hydrateInFlight = pending;
      const clear = () => {
        if (hydrateInFlight === pending) hydrateInFlight = null;
      };
      pending.then(clear, clear);
      return pending;
    },

    applyUpdate: (update, expectedRuntimeKey) => {
      if (expectedRuntimeKey !== getRuntimeKey()) return;
      applyRun(update.revision, update.originalSessionID, update.run);
    },

    startRun: async (input) => {
      const runtimeKey = getRuntimeKey();
      const result = await requestJson(mutationSchema, '/api/auto-review/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
        directory: input.directory,
      });
      if (runtimeKey !== getRuntimeKey()) return;
      applyRun(result.revision, input.originalSessionID, result.run);
    },

    removeRun: async (originalSessionID, directory) => {
      const runtimeKey = getRuntimeKey();
      const key = originalSessionID;
      const previous = get().runs[key];
      set((state) => {
        const runs = { ...state.runs };
        delete runs[key];
        return { runs };
      });
      try {
        const result = await requestJson(mutationSchema, runPath(originalSessionID), { method: 'DELETE', directory });
        if (runtimeKey !== getRuntimeKey()) return;
        applyRun(result.revision, originalSessionID, result.run);
      } catch (error) {
        if (runtimeKey !== getRuntimeKey()) return;
        if (previous) set((state) => ({ runs: { ...state.runs, [key]: previous } }));
        await readSnapshot().catch(() => undefined);
        throw error;
      }
    },

    resetForRuntimeSwitch: () => {
      appliedRevisions.clear();
      snapshotRevision = -1;
      hydrateGeneration += 1;
      hydrateInFlight = null;
      set({ runs: {}, status: 'idle' });
    },
  };
});

export const selectAutoReviewRun = (sessionID: string | null | undefined) => (
  (state: AutoReviewState): AutoReviewRun | null => (sessionID ? state.runs[sessionID] ?? null : null)
);

export const selectAutoReviewRunning = (sessionID: string | null | undefined) => {
  const selectRun = selectAutoReviewRun(sessionID);
  return (state: AutoReviewState): boolean => selectRun(state)?.status === 'running';
};

export const applyAutoReviewUpdatedEvent = (event: AutoReviewUpdatedEvent, expectedRuntimeKey: string): void => {
  useAutoReviewStore.getState().applyUpdate(event.properties, expectedRuntimeKey);
};
