import { createPlanSummaryCache } from './plan-progress.js';
import { asNonEmptyString, isString } from '../shared/guards.js';
import {
  hasErrorCode, PROJECT_PLAN_BODY_MAX_LENGTH, PROJECT_PLAN_MAX_ITEMS, PLAN_FILE_PATTERN, type PlanInput,
  type PlanLinks, type ProjectContext, type ProjectContextDependencies, type PublicPlan, type ReadPlan,
  type StoredContext, type StoredPlan,
} from './contracts.js';
import {
  optionalTextInput, clampLength, planTitleInput, parsePlanMarkdown, formatPlanMarkdown, slugifyPlanTitle,
  SHARED_PLAN_ID_PREFIX, mutationError, withProgress, withoutKey, withPlanUnlinked,
} from './context-inputs.js';
import type { ContextStorage } from './context-storage.js';

export const createContextPlans = (deps: ProjectContextDependencies, storage: ContextStorage) => {
  const { fsPromises, path, resolveSharedPlansDir, onChanged } = deps;
  const sharedPlansDirFor = resolveSharedPlansDir ?? (async () => null);
  const planSummaries = createPlanSummaryCache({ fsPromises, parseTitle: (raw) => parsePlanMarkdown(raw).title });
  const {
    idFactory, sanitizeProjectId, plansDirFor, withWriteLock, notesTodosFileFor, readStoredContext, writeContext,
  } = storage;

  const sharedPlanFileOf = (planId: string) => {
    if (!planId.startsWith(SHARED_PLAN_ID_PREFIX)) return null;
    const file = planId.slice(SHARED_PLAN_ID_PREFIX.length);
    return PLAN_FILE_PATTERN.test(file) ? file : null;
  };

  const listSharedPlans = async (projectId: string, claimedFiles = new Set<string>()) => {
    const dir = await sharedPlansDirFor(projectId);
    if (!dir) return { dir: null, plans: [] };
    let entries;
    try {
      entries = await fsPromises.readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (hasErrorCode(error) && error.code === 'ENOENT') return { dir, plans: [] };
      throw error;
    }
    const plans: PublicPlan[] = [];
    for (const entry of entries) {
      if (!entry.isFile() || !PLAN_FILE_PATTERN.test(entry.name)) continue;
      if (claimedFiles.has(entry.name)) continue;
      const summary = await planSummaries.summaryOf(path.join(dir, entry.name));
      if (!summary) continue;
      plans.push(withProgress({
        id: `${SHARED_PLAN_ID_PREFIX}${entry.name}`,
        file: entry.name,
        title: summary.title,
        createdAt: Math.round(summary.mtimeMs),
        pinned: false,
        source: 'shared',
      }, summary.progress));
    }
    plans.sort((left, right) => right.createdAt - left.createdAt);
    return { dir, plans };
  };

  const progressOfLink = async (projectId: string, link: Pick<StoredPlan, 'file'> & { shared: boolean | undefined }, sharedDir: string | null) => {
    const folder = link.shared ? sharedDir : plansDirFor(projectId);
    if (!folder) return null;
    try {
      return (await planSummaries.summaryOf(path.join(folder, link.file)))?.progress ?? null;
    } catch {
      return null;
    }
  };

  const readContext = async (projectId: string): Promise<ProjectContext> => {
    const { planSessions, ...stored } = await readStoredContext(projectId);
    const claimed = new Set(stored.plans.filter((plan) => plan.shared).map((plan) => plan.file));
    let sharedPlansError: string | undefined;
    const shared = await listSharedPlans(projectId, claimed).catch((error) => {
      sharedPlansError = error instanceof Error && error.message ? error.message : 'Could not read repository plans';
      return { dir: null, plans: [] };
    });
    const own = await Promise.all(stored.plans
      .filter((plan) => !plan.shared || shared.dir)
      .map(async ({ shared: isShared, ...plan }) => {
        const progress = await progressOfLink(projectId, { ...plan, shared: isShared }, shared.dir);
        return withProgress({ ...plan, source: isShared ? 'shared' : 'personal' }, progress);
      }));
    const withSession = (plan: PublicPlan): PublicPlan => {
      const session = planSessions[plan.id];
      return session ? { ...plan, session } : plan;
    };
    const context: ProjectContext = {
      ...stored,
      plans: [...own, ...shared.plans].map(withSession),
      sharedPlansDir: shared.dir,
    };
    if (sharedPlansError) context.sharedPlansError = sharedPlansError;
    return context;
  };

  const publicPlanOf = async (projectId: string, planId: string) => {
    const context = await readContext(projectId);
    return { plan: context.plans.find((entry) => entry.id === planId) ?? null, context };
  };

  const folderOfLink = async (projectId: string, link: StoredPlan) => (link.shared ? sharedPlansDirFor(projectId) : plansDirFor(projectId));

  const planExists = async (projectId: string, current: StoredContext, planId: string) => {
    const sharedFile = sharedPlanFileOf(planId);
    if (!sharedFile) return current.plans.some((entry) => entry.id === planId);
    const dir = await sharedPlansDirFor(projectId);
    return dir ? fsPromises.access(path.join(dir, sharedFile)).then(() => true, () => false) : false;
  };

  const readPlan = async (projectId: string, planId: string): Promise<ReadPlan | null> => {
    const id = asNonEmptyString(planId);
    if (!id) {
      throw new Error('planId is required');
    }
    const sharedFile = sharedPlanFileOf(id);
    if (sharedFile) {
      const dir = await sharedPlansDirFor(projectId);
      if (!dir) return null;
      const planPath = path.join(dir, sharedFile);
      let raw;
      try {
        raw = await fsPromises.readFile(planPath, 'utf8');
      } catch (error) {
        if (hasErrorCode(error) && error.code === 'ENOENT') return null;
        throw error;
      }
      const parsed = parsePlanMarkdown(raw);
      return { id, file: sharedFile, path: planPath, createdAt: 0, title: parsed.title, body: parsed.body, raw, source: 'shared' };
    }
    const context = await readStoredContext(projectId);
    const link = context.plans.find((entry) => entry.id === id);
    if (!link) {
      return null;
    }

    const folder = await folderOfLink(projectId, link);
    if (!folder) return null;
    const planPath = path.join(folder, link.file);
    let raw;
    try {
      raw = await fsPromises.readFile(planPath, 'utf8');
    } catch (error) {
      if (hasErrorCode(error) && error.code === 'ENOENT') return null;
      throw error;
    }

    const parsed = parsePlanMarkdown(raw);
    return { id: link.id, file: link.file, path: planPath, createdAt: link.createdAt, title: parsed.title, body: parsed.body, raw, source: link.shared ? 'shared' : 'personal' };
  };

  const updatePlan = async (projectId: string, planId: string, value: PlanInput, options: { expectedRaw?: unknown } = {}) => {
    const id = asNonEmptyString(planId);
    if (!id) {
      throw new Error('planId is required');
    }
    if (!isString(value?.raw)) {
      throw new Error('raw is required');
    }
    const expectedRaw = optionalTextInput.safeParse(options.expectedRaw);
    if (!expectedRaw.success) {
      throw mutationError('expectedRaw must be a string', 400);
    }
    const raw = clampLength(value.raw, PROJECT_PLAN_BODY_MAX_LENGTH);
    const checkExpectedRaw = async (filePath: string) => {
      if (expectedRaw.data !== undefined
        && await fsPromises.readFile(filePath, 'utf8') !== expectedRaw.data) {
        throw mutationError('Plan changed; reload before saving', 409);
      }
    };

    const sharedFile = sharedPlanFileOf(id);
    if (sharedFile) {
      return withWriteLock(projectId, async () => {
        const dir = await sharedPlansDirFor(projectId);
        if (!dir) return null;
        const filePath = path.join(dir, sharedFile);
        try {
          await fsPromises.access(filePath);
        } catch (error) {
          if (hasErrorCode(error) && error.code === 'ENOENT') return null;
          throw error;
        }
        await checkExpectedRaw(filePath);
        await fsPromises.writeFile(filePath, raw, 'utf8');
        onChanged?.(sanitizeProjectId(projectId));
        const parsed = parsePlanMarkdown(raw);
        const context = await readContext(projectId);
        const plan: PublicPlan = context.plans.find((entry) => entry.id === id) ?? { id, file: sharedFile, title: parsed.title, createdAt: Date.now(), pinned: false, source: 'shared' };
        return { plan, context, title: parsed.title, body: parsed.body, raw };
      });
    }

    return withWriteLock(projectId, async () => {
      const current = await readStoredContext(projectId);
      const link = current.plans.find((entry) => entry.id === id);
      if (!link) {
        return null;
      }

      const folder = await folderOfLink(projectId, link);
      if (!folder) return null;
      const filePath = path.join(folder, link.file);
      try {
        await fsPromises.access(filePath);
      } catch (error) {
        if (hasErrorCode(error) && error.code === 'ENOENT') return null;
        throw error;
      }

      await checkExpectedRaw(filePath);
      await fsPromises.writeFile(filePath, raw, 'utf8');

      const parsed = parsePlanMarkdown(raw);
      const nextLink = { ...link, title: parsed.title };
      const next = {
        ...current,
        plans: current.plans.map((entry) => (entry.id === id ? nextLink : entry)),
      };
      await writeContext(projectId, next);

      const { plan, context } = await publicPlanOf(projectId, id);
      const { shared: isShared, ...publicLink } = nextLink;
      return { plan: plan ?? ({ ...publicLink, source: isShared ? 'shared' : 'personal' } satisfies PublicPlan), context, title: parsed.title, body: parsed.body, raw };
    });
  };

  const createPlan = async (projectId: string, value: PlanInput) => {
    const title = planTitleInput.parse(value?.title) || 'Plan';
    const body = clampLength(isString(value?.body) ? value.body : '', PROJECT_PLAN_BODY_MAX_LENGTH);

    return withWriteLock(projectId, async () => {
      const current = await readStoredContext(projectId);
      if (current.plans.length >= PROJECT_PLAN_MAX_ITEMS) {
        throw mutationError(`A project can hold at most ${PROJECT_PLAN_MAX_ITEMS} personal plans`, 400);
      }
      const createdAt = Date.now();
      const plansDir = plansDirFor(projectId);
      await fsPromises.mkdir(plansDir, { recursive: true });

      const baseName = `${createdAt}-${slugifyPlanTitle(title)}`;
      let file = `${baseName}.md`;
      let attempt = 1;
      while (current.plans.some((entry) => !entry.shared && entry.file === file)) {
        file = `${baseName}-${attempt}.md`;
        attempt += 1;
      }

      await fsPromises.writeFile(path.join(plansDir, file), formatPlanMarkdown(title, body), 'utf8');

      const link = { id: idFactory(), file, title, createdAt, pinned: false };
      const next = { ...current, plans: [link, ...current.plans] };
      await writeContext(projectId, next);
      const { plan, context } = await publicPlanOf(projectId, link.id);
      return { plan: plan ?? ({ ...link, source: 'personal' } satisfies PublicPlan), context };
    });
  };

  const setPlanPinned = async (projectId: string, planId: string, pinned: boolean) => {
    const id = asNonEmptyString(planId);
    if (!id) {
      throw new Error('planId is required');
    }

    return withWriteLock(projectId, async () => {
      const current = await readStoredContext(projectId);
      const existing = current.plans.find((entry) => entry.id === id);
      if (!existing) {
        return null;
      }
      const plan = { ...existing, pinned: pinned === true };
      const next = { ...current, plans: current.plans.map((entry) => (entry.id === id ? plan : entry)) };
      await writeContext(projectId, next);
      const committed = await publicPlanOf(projectId, id);
      const { shared: isShared, ...publicPlan } = plan;
      return { plan: committed.plan ?? ({ ...publicPlan, source: isShared ? 'shared' : 'personal' } satisfies PublicPlan), context: committed.context };
    });
  };

  const deletePlan = async (projectId: string, planId: string) => {
    const id = asNonEmptyString(planId);
    if (!id) {
      throw new Error('planId is required');
    }

    const sharedFile = sharedPlanFileOf(id);
    if (sharedFile) {
      return withWriteLock(projectId, async () => {
        const dir = await sharedPlansDirFor(projectId);
        const filePath = dir ? path.join(dir, sharedFile) : null;
        const exists = filePath ? await fsPromises.access(filePath).then(() => true, () => false) : false;
        if (!exists || filePath === null) return { deleted: false, context: await readContext(projectId) };
        const current = await readStoredContext(projectId);
        await fsPromises.rm(filePath, { force: true });
        const next = withPlanUnlinked(current, id);
        if (current.planSessions[id] || next !== current) {
          await writeContext(projectId, { ...next, planSessions: withoutKey(current.planSessions, id) });
        } else {
          onChanged?.(sanitizeProjectId(projectId));
        }
        return { deleted: true, context: await readContext(projectId) };
      });
    }

    return withWriteLock(projectId, async () => {
      const current = await readStoredContext(projectId);
      const link = current.plans.find((entry) => entry.id === id);
      if (!link) {
        return { deleted: false, context: await readContext(projectId) };
      }
      const folder = await folderOfLink(projectId, link);
      const unlinked = withPlanUnlinked(current, id);
      if (unlinked !== current && await notesTodosFileFor(projectId)) {
        await writeContext(projectId, unlinked);
      }
      const next = {
        ...unlinked,
        plans: current.plans.filter((entry) => entry.id !== id),
        planSessions: withoutKey(current.planSessions, id),
      };
      await writeContext(projectId, next);
      if (folder) await fsPromises.rm(path.join(folder, link.file), { force: true });
      return { deleted: true, context: await readContext(projectId) };
    });
  };

  const freeFileNameIn = async (dir: string, wanted: string, taken = new Set<string>()) => {
    const base = wanted.replace(/\.md$/, '');
    let file = wanted;
    let attempt = 1;
    while (taken.has(file) || await fsPromises.access(path.join(dir, file)).then(() => true, () => false)) {
      file = `${base}-${attempt}.md`;
      attempt += 1;
    }
    return file;
  };

  const moveFile = async (from: string, to: string) => {
    try {
      await fsPromises.rename(from, to);
    } catch (error) {
      if (!hasErrorCode(error) || error.code !== 'EXDEV') throw error;
      await fsPromises.copyFile(from, to);
      await fsPromises.rm(from, { force: true });
    }
  };

  const sharePlan = async (projectId: string, planId: string) => {
    const id = asNonEmptyString(planId);
    if (!id) throw new Error('planId is required');
    return withWriteLock(projectId, async () => {
      const dir = await sharedPlansDirFor(projectId);
      if (!dir) throw new Error('shared plans folder is required');
      const current = await readStoredContext(projectId);
      const link = current.plans.find((entry) => entry.id === id);
      if (!link || link.shared) return null;
      const from = path.join(plansDirFor(projectId), link.file);
      const exists = await fsPromises.access(from).then(() => true, () => false);
      if (!exists) return null;
      await fsPromises.mkdir(dir, { recursive: true });
      const file = await freeFileNameIn(dir, link.file);
      await moveFile(from, path.join(dir, file));
      const moved = { ...link, file, shared: true };
      await writeContext(projectId, { ...current, plans: current.plans.map((entry) => (entry.id === id ? moved : entry)) });
      const context = await readContext(projectId);
      return { plan: context.plans.find((entry) => entry.id === id), context };
    });
  };

  const unsharePlan = async (projectId: string, planId: string) => {
    const id = asNonEmptyString(planId);
    if (!id) throw new Error('planId is required');
    return withWriteLock(projectId, async () => {
      const dir = await sharedPlansDirFor(projectId);
      if (!dir) return null;
      const current = await readStoredContext(projectId);
      const ownLink = current.plans.find((entry) => entry.id === id && entry.shared);
      const sharedFile = ownLink ? ownLink.file : sharedPlanFileOf(id);
      if (!sharedFile) return null;
      const from = path.join(dir, sharedFile);
      let raw;
      try {
        raw = await fsPromises.readFile(from, 'utf8');
      } catch (error) {
        if (hasErrorCode(error) && error.code === 'ENOENT') return null;
        throw error;
      }
      const plansDir = plansDirFor(projectId);
      await fsPromises.mkdir(plansDir, { recursive: true });
      const taken = new Set(current.plans.filter((entry) => !entry.shared).map((entry) => entry.file));
      const file = await freeFileNameIn(plansDir, sharedFile, taken);
      await moveFile(from, path.join(plansDir, file));
      const title = parsePlanMarkdown(raw).title;
      const link = ownLink
        ? { ...ownLink, file, title, shared: false }
        : { id: idFactory(), file, title, createdAt: Date.now(), pinned: false, shared: false };
      const plans = ownLink
        ? current.plans.map((entry) => (entry.id === id ? link : entry))
        : [link, ...current.plans];
      const session = current.planSessions[id];
      const planSessions = !ownLink && session
        ? { ...withoutKey(current.planSessions, id), [link.id]: session }
        : current.planSessions;
      const relink = <T extends PlanLinks>(entry: T): T => (!ownLink && entry.planId === id ? { ...entry, planId: link.id } : entry);
      await writeContext(projectId, {
        ...current,
        notes: current.notes.map(relink),
        todos: current.todos.map(relink),
        plans,
        planSessions,
      });
      const { shared: _movedFlag, ...publicLink } = link;
      const committed = await publicPlanOf(projectId, link.id);
      return { plan: committed.plan ?? ({ ...publicLink, source: 'personal' } satisfies PublicPlan), context: committed.context };
    });
  };

  const setPlanSession = async (projectId: string, planId: string, value: { sessionId?: unknown }) => {
    const id = asNonEmptyString(planId);
    if (!id) throw new Error('planId is required');
    const clear = value?.sessionId === null;
    const sessionId = asNonEmptyString(value?.sessionId);
    if (!clear && !sessionId) throw mutationError('sessionId is required', 400);

    return withWriteLock(projectId, async () => {
      const current = await readStoredContext(projectId);
      if (!await planExists(projectId, current, id)) return null;
      if (clear && !current.planSessions[id]) return publicPlanOf(projectId, id);
      await writeContext(projectId, {
        ...current,
        planSessions: clear || sessionId === null
          ? withoutKey(current.planSessions, id)
          : { ...current.planSessions, [id]: { sessionId, linkedAt: Date.now() } },
      });
      return publicPlanOf(projectId, id);
    });
  };


  return {
    readContext, planExists, readPlan, updatePlan, createPlan, setPlanPinned, deletePlan, sharePlan, unsharePlan,
    setPlanSession,
  };
};
