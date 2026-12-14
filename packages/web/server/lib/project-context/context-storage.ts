import { projectConfigFileStemOf } from '../projects/project-id.js';
import { asNonEmptyString } from '../shared/guards.js';
import {
  isContextInput, isPlanInput, isTimestamp, hasErrorCode, hasRandomUuid, PROJECT_CONTEXT_VERSION,
  PROJECT_NOTE_MAX_ITEMS, PROJECT_TODO_MAX_ITEMS, NOTES_TODOS_STORE_LOCAL, NOTES_TODOS_STORE_REPOSITORY,
  MALFORMED_NOTES_TODOS_FILE, PROJECT_ID_PATTERN, PLAN_FILE_PATTERN, type NotesTodos,
  type ProjectContextDependencies, type StorageSwitch, type StoredContext, type StoredContextInput,
} from './contracts.js';
import {
  notesInput, todosInput, parsePlanMarkdown, planLinksInput, planSessionsInput, createEmptyContext, mutationError,
} from './context-inputs.js';

export const createContextStorage = (deps: ProjectContextDependencies) => {
  const { fsPromises, path, projectsDirPath, createId, resolveNotesTodosFile, onChanged } = deps;
  const resolveNotesTodosFileFor = resolveNotesTodosFile ?? (async () => null);

  const idFactory = createId ?? (() => (hasRandomUuid(globalThis.crypto)
    ? crypto.randomUUID()
    : `plan_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`));

  const writeLocks = new Map<string, Promise<void>>();
  const lockedNotesTodosFiles = new Map<string, string | null>();
  const notesTodosSwitches = new Map<string, number>();
  const runPrefix = Math.random().toString(36).slice(2, 10);
  const notesTodosStoreToken = (projectId: string, store: 'local' | 'repository') => `${store}:${runPrefix}.${notesTodosSwitches.get(sanitizeProjectId(projectId)) ?? 0}`;

  const sanitizeProjectId = (projectId: string) => {
    const value = asNonEmptyString(projectId);
    if (!value) {
      throw new Error('projectId is required');
    }
    if (value === '.' || value === '..') {
      throw new Error('Invalid project id');
    }
    if (!PROJECT_ID_PATTERN.test(value)) {
      throw new Error('projectId contains unsupported characters');
    }
    return value;
  };

  const storageStemFor = (projectId: string): string => projectConfigFileStemOf(sanitizeProjectId(projectId));
  const storageDirFor = (projectId: string) => path.join(projectsDirPath, storageStemFor(projectId));
  const contextPathFor = (projectId: string) => path.join(storageDirFor(projectId), 'context.json');
  const plansDirFor = (projectId: string) => path.join(storageDirFor(projectId), 'plans');
  const legacyConfigPathFor = (projectId: string) => path.join(projectsDirPath, `${storageStemFor(projectId)}.json`);

  const readJson = async (filePath: string): Promise<{ missing: true; value: null } | { missing: false; value: StoredContextInput | null }> => {
    let raw;
    try {
      raw = await fsPromises.readFile(filePath, 'utf8');
    } catch (error) {
      if (hasErrorCode(error) && error.code === 'ENOENT') return { missing: true, value: null };
      throw error;
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      return { missing: false, value: isContextInput(parsed) ? parsed : null };
    } catch {
      return { missing: false, value: null };
    }
  };

  const writeJsonAtomic = async (filePath: string, value: StoredContextInput) => {
    const temporaryPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`;
    await fsPromises.mkdir(path.dirname(filePath), { recursive: true });
    try {
      await fsPromises.writeFile(temporaryPath, JSON.stringify(value, null, 2), 'utf8');
      await fsPromises.rename(temporaryPath, filePath);
    } catch (error) {
      await fsPromises.rm(temporaryPath, { force: true }).catch(() => { });
      throw error;
    }
  };

  const withWriteLock = async <T>(projectId: string, mutate: () => Promise<T>): Promise<T> => {
    const key = sanitizeProjectId(projectId);
    const previous = writeLocks.get(key) || Promise.resolve();
    let release = () => { };
    const next = new Promise<void>((resolve) => { release = resolve; });
    const chained = previous.finally(() => next);
    writeLocks.set(key, chained);

    await previous;
    try {
      lockedNotesTodosFiles.set(key, await resolveNotesTodosFileFor(key));
      return await mutate();
    } finally {
      lockedNotesTodosFiles.delete(key);
      release();
      if (writeLocks.get(key) === chained) {
        writeLocks.delete(key);
      }
    }
  };

  const migrateFromLegacyConfig = async (projectId: string, now: number) => {
    const legacyPath = legacyConfigPathFor(projectId);
    const legacy = await readJson(legacyPath);
    if (!legacy.value) {
      return null;
    }

    const hasLegacyKeys = legacy.value.projectNotes !== undefined
      || legacy.value.projectTodos !== undefined
      || legacy.value.projectPlanFiles !== undefined;
    if (!hasLegacyKeys) {
      return null;
    }

    const plansDir = plansDirFor(projectId);
    const links: { id: string; file: string; title: string; createdAt: number }[] = [];
    const rawLinks = Array.isArray(legacy.value.projectPlanFiles) ? legacy.value.projectPlanFiles : [];
    for (const entry of rawLinks) {
      if (!isPlanInput(entry)) continue;
      const id = asNonEmptyString(entry.id);
      const absolutePath = asNonEmptyString(entry.path);
      if (!id || !absolutePath) continue;

      const file = path.basename(absolutePath);
      if (!PLAN_FILE_PATTERN.test(file)) continue;
      const targetPath = path.join(plansDir, file);

      let raw = null;
      try {
        raw = await fsPromises.readFile(targetPath, 'utf8');
      } catch (error) {
        if (!hasErrorCode(error) || error.code !== 'ENOENT') throw error;
        try {
          raw = await fsPromises.readFile(absolutePath, 'utf8');
        } catch (recoverError) {
          if (!hasErrorCode(recoverError) || recoverError.code !== 'ENOENT') throw recoverError;
          continue;
        }
        await fsPromises.mkdir(plansDir, { recursive: true });
        await fsPromises.writeFile(targetPath, raw, 'utf8');
      }

      links.push({
        id,
        file,
        title: parsePlanMarkdown(raw).title,
        createdAt: isTimestamp(entry.createdAt) ? entry.createdAt : now,
      });
    }

    const migrated = {
      version: PROJECT_CONTEXT_VERSION,
      notes: notesInput.parse([legacy.value.projectNotes, now]),
      todos: todosInput.parse([legacy.value.projectTodos, now]),
      plans: planLinksInput.parse([links, now]),
    };

    await writeJsonAtomic(contextPathFor(projectId), migrated);

    const remaining = { ...legacy.value };
    delete remaining.projectNotes;
    delete remaining.projectTodos;
    delete remaining.projectPlanFiles;
    await writeJsonAtomic(legacyPath, remaining);

    return migrated;
  };

  const notesTodosFileFor = async (projectId: string) => {
    const key = sanitizeProjectId(projectId);
    return lockedNotesTodosFiles.has(key) ? lockedNotesTodosFiles.get(key) : resolveNotesTodosFileFor(key);
  };

  const readNotesTodosFile = async (filePath: string, now: number): Promise<NotesTodos> => {
    const stored = await readJson(filePath);
    if (stored.missing) return { notes: [], todos: [] };
    const isList = (value: unknown): value is unknown[] | undefined => value === undefined || Array.isArray(value);
    if (!stored.value || !isList(stored.value.notes) || !isList(stored.value.todos)) {
      throw Object.assign(new Error(`Notes and todos file ${filePath} is malformed`), { code: MALFORMED_NOTES_TODOS_FILE });
    }
    return { notes: notesInput.parse([stored.value.notes, now]), todos: todosInput.parse([stored.value.todos, now]) };
  };

  const readLocalContext = async (projectId: string): Promise<StoredContext> => {
    const now = Date.now();
    const stored = await readJson(contextPathFor(projectId));

    if (!stored.missing && !stored.value) {
      throw new Error('Stored project context is malformed');
    }

    if (stored.missing) {
      const migrated = await migrateFromLegacyConfig(projectId, now);
      if (migrated) {
        return {
          version: PROJECT_CONTEXT_VERSION,
          notes: notesInput.parse([migrated.notes, now]),
          todos: todosInput.parse([migrated.todos, now]),
          plans: planLinksInput.parse([migrated.plans, now]),
          planSessions: {},
        };
      }
      return createEmptyContext();
    }

    return {
      version: PROJECT_CONTEXT_VERSION,
      notes: notesInput.parse([stored.value?.notes, now]),
      todos: todosInput.parse([stored.value?.todos, now]),
      plans: planLinksInput.parse([stored.value?.plans, now]),
      planSessions: planSessionsInput.parse(stored.value?.planSessions),
    };
  };

  const readStoredContext = async (projectId: string) => {
    const local = await readLocalContext(projectId);
    const notesTodosFile = await notesTodosFileFor(projectId);
    if (!notesTodosFile) return { ...local, notesTodosStore: notesTodosStoreToken(projectId, NOTES_TODOS_STORE_LOCAL) };
    return {
      ...local,
      ...(await readNotesTodosFile(notesTodosFile, Date.now())),
      notesTodosStore: notesTodosStoreToken(projectId, NOTES_TODOS_STORE_REPOSITORY),
    };
  };

  const writeContext = async (projectId: string, context: StoredContext) => {
    const local = {
      version: PROJECT_CONTEXT_VERSION,
      notes: context.notes,
      todos: context.todos,
      plans: context.plans,
      planSessions: context.planSessions ?? {},
    };
    const notesTodosFile = await notesTodosFileFor(projectId);
    if (!notesTodosFile) {
      await writeJsonAtomic(contextPathFor(projectId), local);
      onChanged?.(sanitizeProjectId(projectId));
      return;
    }
    const now = Date.now();
    const kept = (await readJson(contextPathFor(projectId))).value ?? {};
    const keptPlans = { plans: planLinksInput.parse([kept.plans, now]), planSessions: planSessionsInput.parse(kept.planSessions) };
    if (JSON.stringify(keptPlans) !== JSON.stringify({ plans: local.plans, planSessions: local.planSessions })) {
      await writeJsonAtomic(contextPathFor(projectId), { ...local, notes: kept.notes ?? [], todos: kept.todos ?? [] });
    }
    const next = { notes: context.notes, todos: context.todos };
    if (JSON.stringify(await readNotesTodosFile(notesTodosFile, now)) !== JSON.stringify(next)) {
      await writeJsonAtomic(notesTodosFile, { version: 1, ...next });
    }
    onChanged?.(sanitizeProjectId(projectId));
  };

  const mergeById = <T extends { id: string }>(into: T[], from: T[]) => {
    const fromById = new Map(from.map((entry) => [entry.id, entry]));
    const ids = new Set(into.map((entry) => entry.id));
    return [...into.map((entry) => fromById.get(entry.id) ?? entry), ...from.filter((entry) => !ids.has(entry.id))];
  };

  const switchNotesTodosStorage = async (projectId: string, { enabled, file, commit }: StorageSwitch) => withWriteLock(projectId, async () => {
    const key = sanitizeProjectId(projectId);
    if (enabled && !file) throw new Error('project checkout not found');
    if (Boolean(lockedNotesTodosFiles.get(key)) === enabled) {
      await commit();
      return;
    }
    const now = Date.now();
    const local = await readLocalContext(projectId);
    const empty = { notes: [], todos: [] };
    const repository = !file ? empty : await readNotesTodosFile(file, now).catch((error) => {
      if (!enabled && hasErrorCode(error) && error.code === MALFORMED_NOTES_TODOS_FILE) return empty;
      throw error;
    });
    const [from, into]: [NotesTodos, NotesTodos] = enabled ? [local, repository] : [repository, local];
    const merged = { notes: mergeById(into.notes, from.notes), todos: mergeById(into.todos, from.todos) };
    if (merged.notes.length > PROJECT_NOTE_MAX_ITEMS || merged.todos.length > PROJECT_TODO_MAX_ITEMS) {
      throw mutationError(`Together they exceed ${PROJECT_NOTE_MAX_ITEMS} notes or ${PROJECT_TODO_MAX_ITEMS} todos`, 400);
    }
    const writeLocal = (entries: NotesTodos) => writeJsonAtomic(contextPathFor(projectId), {
      version: PROJECT_CONTEXT_VERSION,
      ...entries,
      plans: local.plans,
      planSessions: local.planSessions ?? {},
    });
    const commitSwitch = async () => {
      await commit();
      notesTodosSwitches.set(key, (notesTodosSwitches.get(key) ?? 0) + 1);
    };
    if (!enabled) {
      await writeLocal(merged);
      await commitSwitch();
      onChanged?.(key);
      return;
    }
    if (file !== null && JSON.stringify(repository) !== JSON.stringify(merged)) {
      await writeJsonAtomic(file, { version: 1, ...merged });
    }
    await commitSwitch();
    try {
      if (local.notes.length > 0 || local.todos.length > 0) await writeLocal({ notes: [], todos: [] });
    } finally {
      onChanged?.(key);
    }
  });


  return {
    idFactory, sanitizeProjectId, contextPathFor, plansDirFor, withWriteLock, notesTodosFileFor, readStoredContext,
    writeContext, switchNotesTodosStorage,
  };
};

export type ContextStorage = ReturnType<typeof createContextStorage>;
