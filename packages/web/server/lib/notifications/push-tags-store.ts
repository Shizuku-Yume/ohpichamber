import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';

const MAX_TAG_LENGTH = 512;
const MAX_NATIVE_TAG_LENGTH = 576;
const tagSchema = z.object({
  tag: z.string().min(1).max(MAX_TAG_LENGTH),
  nativeTag: z.string().min(1).max(MAX_NATIVE_TAG_LENGTH),
  nid: z.string().min(1).max(64),
  sessionId: z.string().max(128).nullable(),
  at: z.number().finite(),
});
type PushTag = z.infer<typeof tagSchema>;
const clearedEntrySchema = z.object({ tag: z.string().min(1).max(MAX_NATIVE_TAG_LENGTH), entry: z.string().min(1).max(MAX_NATIVE_TAG_LENGTH + 72) });
type ClearedEntry = z.infer<typeof clearedEntrySchema>;
interface PushTagsState { version: 1; tags: PushTag[]; cleared?: ClearedEntry[]; }
export interface PushTagsStore { read(): Promise<PushTagsState>; write(state: PushTagsState): Promise<void>; }
const MAX_TAGS = 500;
const MAX_RECENTLY_CLEARED = 20;
const MAX_PLUGIN_PER_SESSION = 10;
const MAX_PLUGIN_TAGS = 100;
const PLUGIN_TAG_PREFIX = 'plugin-';
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const clearedEntrySchemaLoose = z.object({ tag: z.string().min(1), entry: z.string().min(1) });

export function createPushTagsStore(filePath: string): PushTagsStore {
  return {
    async read() {
      try {
        const state = z.object({ version: z.literal(1), tags: z.array(z.unknown()), cleared: z.array(z.unknown()).optional() }).parse(JSON.parse(await readFile(filePath, 'utf8')));
        const tags = state.tags.flatMap((value) => {
          const parsed = tagSchema.safeParse(value);
          if (parsed.success) return [parsed.data];
          console.warn('[notifications] Ignoring invalid persisted push tag');
          return [];
        });
        const cleared = (state.cleared ?? []).flatMap((value) => {
          const parsed = clearedEntrySchema.safeParse(value);
          if (parsed.success) return [parsed.data];
          console.warn('[notifications] Ignoring invalid persisted cleared push tag');
          return [];
        });
        return { version: 1, tags, cleared };
      }
      catch (error) {
        if (z.object({ code: z.literal('ENOENT') }).safeParse(error).success) return { version: 1, tags: [], cleared: [] };
        throw error;
      }
    },
    async write(state) {
      await mkdir(path.dirname(filePath), { recursive: true, mode: 0o700 });
      const temporary = `${filePath}.${randomUUID()}.tmp`;
      try {
        await writeFile(temporary, JSON.stringify(state), { mode: 0o600, flag: 'wx' });
        await rename(temporary, filePath);
      } finally { await rm(temporary, { force: true }); }
    },
  };
}


export function createPushTagTracker({ store = null, now = Date.now, logger = console }: { store?: PushTagsStore | null; now?: () => number; logger?: Pick<Console, 'warn'> } = {}) {
  const tags = new Map<string, PushTag>();
  const recentlyCleared = new Map<string, ClearedEntry>();
  let lastNotificationId = 0;
  let readable = true;
  const nextNotificationId = () => {
    lastNotificationId = Math.max(now(), lastNotificationId + 1);
    return String(lastNotificationId);
  };
  const pruneCleared = () => {
    const cutoff = now() - MAX_AGE_MS;
    for (const [key, value] of recentlyCleared) {
      const nid = Number(value.entry.slice(value.entry.lastIndexOf('@') + 1));
      if (Number.isFinite(nid) && nid < cutoff) recentlyCleared.delete(key);
    }
    while (recentlyCleared.size > MAX_RECENTLY_CLEARED) {
      const oldest = recentlyCleared.keys().next().value;
      if (oldest === undefined) break;
      recentlyCleared.delete(oldest);
    }
  };
  const pluginEntries = (excludeTag: string | null) => [...tags.values()].filter((value) => value.tag !== excludeTag && value.tag.startsWith(PLUGIN_TAG_PREFIX));
  const evictOverflow = (keepTag: string) => {
    while (tags.size > MAX_TAGS) {
      const candidate = [...tags.keys()].find((key) => key.startsWith(PLUGIN_TAG_PREFIX) && key !== keepTag)
        ?? [...tags.keys()].find((key) => key !== keepTag);
      if (candidate === undefined) break;
      tags.delete(candidate);
    }
  };
  const prune = (keepTag: string | null = null) => {
    for (const [key, value] of tags) {
      if (key === keepTag) continue;
      if (now() - value.at > MAX_AGE_MS || value.at > now()) tags.delete(key);
    }
    evictOverflow(keepTag ?? '');
    pruneCleared();
  };
  const recordCleared = (value: PushTag) => {
    recentlyCleared.delete(value.tag);
    recentlyCleared.set(value.tag, { tag: value.tag, entry: `${value.nativeTag}@${value.nid}` });
    pruneCleared();
  };
  let queue = Promise.resolve().then(async () => {
    if (!store) return;
    try {
      const state = z.object({ version: z.literal(1), tags: z.array(z.unknown()), cleared: z.array(z.unknown()).optional() }).parse(await store.read());
      const valid = state.tags.flatMap((value) => {
        const parsed = tagSchema.safeParse(value);
        if (parsed.success) return [parsed.data];
        logger.warn('[notifications] Ignoring invalid persisted push tag');
        return [];
      }).sort((left, right) => left.at - right.at);
      for (const value of valid) if (!tags.has(value.tag)) tags.set(value.tag, value);
      const validCleared = (state.cleared ?? []).flatMap((value) => {
        const parsed = clearedEntrySchemaLoose.safeParse(value);
        if (parsed.success) return [parsed.data];
        logger.warn('[notifications] Ignoring invalid persisted cleared push tag');
        return [];
      });
      for (const value of validCleared) if (!recentlyCleared.has(value.tag)) recentlyCleared.set(value.tag, value);
      prune();
    } catch {
      readable = false;
      logger.warn('[notifications] Push tags could not be restored; persistence disabled until restart');
    }
  });
  const snapshot = (): PushTagsState => ({ version: 1, tags: [...tags.values()], cleared: [...recentlyCleared.values()] });
  const mutate = <T>(update: () => T): Promise<T> => {
    const result = queue.then(async () => {
      prune();
      const value = update();
      prune();
      if (store && readable) {
        try { await store.write(snapshot()); }
        catch { logger.warn('[notifications] Push tags could not be persisted'); }
      }
      return value;
    });
    queue = result.then(() => { }, () => { });
    return result;
  };
  return {
    add: (tag: string, nativeTag: string, sessionId: string | null) => mutate(() => {
      const nid = nextNotificationId();
      tags.delete(tag);
      tags.set(tag, { tag, nativeTag, nid, sessionId, at: now() });
      if (sessionId !== null && tag.startsWith(PLUGIN_TAG_PREFIX)) {
        const own = pluginEntries(tag).filter((value) => value.sessionId === sessionId).sort((left, right) => left.at - right.at);
        for (const value of own.slice(0, Math.max(0, own.length + 1 - MAX_PLUGIN_PER_SESSION))) tags.delete(value.tag);
      }
      if (tag.startsWith(PLUGIN_TAG_PREFIX)) {
        const plugin = pluginEntries(tag).sort((left, right) => left.at - right.at);
        for (const value of plugin.slice(0, Math.max(0, plugin.length + 1 - MAX_PLUGIN_TAGS))) tags.delete(value.tag);
      }
      prune(tag);
      return { badge: tags.size, nid };
    }),
    remove: (tag: string) => mutate(() => {
      const value = tags.get(tag);
      if (!value) return;
      tags.delete(tag);
      recordCleared(value);
    }),
    clearSession: (sessionId: string) => mutate(() => {
      const cleared = [...tags.values()].filter((value) => value.sessionId === sessionId);
      for (const value of cleared) {
        tags.delete(value.tag);
        recordCleared(value);
      }
      return { tags: cleared.map((value) => `${value.nativeTag}@${value.nid}`), badge: tags.size };
    }),
    clearAll: () => mutate(() => { tags.clear(); }),
    clearEntriesFor: (excludeTag: string | null) => {
      pruneCleared();
      return [...recentlyCleared.values()].filter((value) => value.tag !== excludeTag).map((value) => value.entry);
    },
    latestDelivery: (tag: string) => {
      const value = tags.get(tag);
      return value ? { nid: value.nid } : null;
    },
  };
}
