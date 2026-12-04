import { z } from 'zod';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { normalizePath } from '@/lib/pathNormalization';
import { getPinnedSessionKey, isSessionPinnedInMetadata } from '@/lib/sessionPins';
import { resolveGlobalSessionDirectory, useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { readPinnedSessionIds, setPendingPin } from '@/stores/useSessionPinnedStore';
import { getDeferredSafeStorage } from '@/stores/utils/safeStorage';
import { setSessionPinned } from './session-actions';

export type PinTarget = { directory: string; sessionId: string };

const pinQueues = new Map<string, { tail: Promise<void>; count: number }>();

export function toggleSessionPin(target: PinTarget): Promise<void> {
  const key = getPinnedSessionKey(getRuntimeKey(), target.directory, target.sessionId);
  if (!key) return Promise.resolve();
  const pinned = !readPinnedSessionIds().has(key);
  return writeSessionPin(key, target, pinned);
}

function writeSessionPin(key: string, target: PinTarget, pinned: boolean, list: string | null = null): Promise<void> {
  setPendingPin(key, pinned);

  const queue = pinQueues.get(key) ?? { tail: Promise.resolve(), count: 0 };
  queue.count += 1;
  pinQueues.set(key, queue);
  const run = queue.tail.then(async () => {
    try {
      await setSessionPinned(target.sessionId, target.directory, pinned, list);
    } finally {
      queue.count -= 1;
      if (queue.count === 0) {
        pinQueues.delete(key);
        setPendingPin(key, null);
      }
    }
  });
  queue.tail = run.catch(() => undefined);
  return run;
}

export function setSessionPinList(target: PinTarget, pinned: boolean, list: string | null): Promise<void> {
  const key = getPinnedSessionKey(getRuntimeKey(), target.directory, target.sessionId);
  if (!key) return Promise.resolve();
  return writeSessionPin(key, target, pinned, list);
}

type LegacyPin = { key: string; runtimeKey: string; directory: string; sessionId: string };

const STORAGE_KEY = 'oc.sessions.pinned.v2';
const LEGACY_STORAGE_KEY = 'oc.sessions.pinned';

const pinKeySchema = z.tuple([z.string(), z.string(), z.string()]);

const parsePinnedSessionKey = (key: string): LegacyPin | null => {
  try {
    const parsed = pinKeySchema.safeParse(JSON.parse(key));
    if (!parsed.success) return null;
    const [runtimeKey, directory, sessionId] = parsed.data;
    const normalizedDirectory = normalizePath(directory);
    if (!runtimeKey || !normalizedDirectory || normalizedDirectory !== directory || !sessionId) return null;
    return { key, runtimeKey, directory: normalizedDirectory, sessionId };
  } catch {
    return null;
  }
};

const legacyStorageSchema = z.object({ version: z.literal(2), sessions: z.record(z.string(), z.number()) });

const readLegacyPins = (): Map<string, LegacyPin> => {
  const storage = getDeferredSafeStorage();
  storage.removeItem(LEGACY_STORAGE_KEY);
  const raw = storage.getItem(STORAGE_KEY);
  if (raw === null) return new Map();
  try {
    const parsed = legacyStorageSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return new Map();
    const pins = Object.keys(parsed.data.sessions).flatMap((key) => {
      const pin = parsePinnedSessionKey(key);
      return pin ? [[key, pin] as const] : [];
    });
    return new Map(pins);
  } catch {
    storage.removeItem(STORAGE_KEY);
    return new Map();
  }
};

export const getLegacyPins = (runtimeKey: string): LegacyPin[] => (
  [...readLegacyPins().values()].filter((pin) => pin.runtimeKey === runtimeKey)
);

export const forgetLegacyPins = (keys: readonly string[]): void => {
  const storage = getDeferredSafeStorage();
  const current = readLegacyPins();
  let changed = false;
  for (const key of keys) changed = current.delete(key) || changed;
  if (!changed) return;
  if (current.size === 0) storage.removeItem(STORAGE_KEY);
  else storage.setItem(STORAGE_KEY, JSON.stringify({ version: 2, sessions: Object.fromEntries([...current.keys()].map((key) => [key, 0])) }));
};

const migratedRuntimes = new Set<string>();
const migratingRuntimes = new Set<string>();

/**
 * Pins used to live on each device only. Once per runtime boot, this device's
 * old pins for that server move into session metadata; a pin whose session is
 * gone is dropped, and one that fails to write stays local for the next boot.
 */
export async function migrateLegacyPins(): Promise<void> {
  const state = useGlobalSessionsStore.getState();
  if (!state.hasLoaded || state.status !== 'ready') return;
  const runtimeKey = getRuntimeKey();
  if (migratedRuntimes.has(runtimeKey) || migratingRuntimes.has(runtimeKey)) return;
  const pins = getLegacyPins(runtimeKey);
  if (pins.length === 0) {
    migratedRuntimes.add(runtimeKey);
    return;
  }
  migratingRuntimes.add(runtimeKey);
  try {
    for (const pin of pins) {
      if (getRuntimeKey() !== runtimeKey) return;
      const session = useGlobalSessionsStore.getState().entityById.get(pin.sessionId);
      if (!session || isSessionPinnedInMetadata(session)) {
        forgetLegacyPins([pin.key]);
        continue;
      }
      try {
        const directory = resolveGlobalSessionDirectory(session) ?? pin.directory;
        if (await setSessionPinned(pin.sessionId, directory, true)) {
          forgetLegacyPins([pin.key]);
        }
      } catch (error) {
        console.warn('[session-pins] could not move a local pin to the server', error);
      }
    }
    if (getLegacyPins(runtimeKey).length === 0) migratedRuntimes.add(runtimeKey);
  } finally {
    migratingRuntimes.delete(runtimeKey);
  }
}

export const resetLegacyPinMigrationForRuntimeSwitch = (): void => {
  migratedRuntimes.clear();
  migratingRuntimes.clear();
};
