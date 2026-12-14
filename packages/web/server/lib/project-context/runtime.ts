import { asNonEmptyString, isBoolean, isString } from '../shared/guards.js';
import {
  isTodoInput, isNoteSource, PROJECT_NOTE_BODY_MAX_LENGTH, PROJECT_NOTE_MAX_ITEMS, PROJECT_TODO_MAX_ITEMS,
  type PlanLinks, type ProjectContextDependencies, type ProjectNote, type ProjectTodo, type StoredContext,
  type TodoInput, type NoteInput,
} from './contracts.js';
import {
  optionalTextInput, completedInput, clampLength, noteOriginInput, todosInput, mutationError,
  insertTodoBeforeCompleted, todoTextInput, planIdPatch, dependsOnPatch, withLinks, withoutRemovedDependencies,
  assertTodoGraph,
} from './context-inputs.js';
import { createContextStorage } from './context-storage.js';
import { createContextPlans } from './context-plans.js';

export { parsePlanMarkdown } from './context-inputs.js';

export const createProjectContextRuntime = (deps: ProjectContextDependencies) => {
  const storage = createContextStorage(deps);
  const {
    idFactory, contextPathFor, plansDirFor, withWriteLock, readStoredContext, writeContext, switchNotesTodosStorage,
  } = storage;

  const {
    readContext, planExists, readPlan, updatePlan, createPlan, setPlanPinned, deletePlan, sharePlan, unsharePlan,
    setPlanSession,
  } = createContextPlans(deps, storage);

  const assertNewPlanLinksExist = async (projectId: string, current: StoredContext, previous: (PlanLinks & { id: string })[], next: (PlanLinks & { id: string })[]) => {
    const previousById = new Map(previous.map((entry) => [entry.id, entry]));
    const checked = new Set<string>();
    for (const { id, planId } of next) {
      if (!planId || planId === previousById.get(id)?.planId || checked.has(planId)) continue;
      if (!await planExists(projectId, current, planId)) throw mutationError(`Plan ${planId} not found`, 400);
      checked.add(planId);
    }
  };

  const assertTodosWrite = async (projectId: string, current: StoredContext, todos: ProjectTodo[]) => {
    assertTodoGraph(current.todos, todos);
    await assertNewPlanLinksExist(projectId, current, current.todos, todos);
  };

  const saveTodos = async (projectId: string, todos: TodoInput[], { store }: { store?: unknown } = {}) => {
    const entries = Array.isArray(todos) ? todos : [];
    for (const entry of entries) {
      planIdPatch.parse(entry?.planId);
      dependsOnPatch.parse(entry?.dependsOn);
    }
    return withWriteLock(projectId, async () => {
      const now = Date.now();
      const current = await readStoredContext(projectId);
      if (store !== undefined && store !== current.notesTodosStore) {
        throw mutationError('Notes and todos moved to another store; reload the list', 409);
      }
      const stored = new Map(current.todos.map((todo) => [todo.id, todo]));
      const merged = entries.map((entry) => {
        const entryId = isTodoInput(entry) ? asNonEmptyString(entry.id) : null;
        const existing = entryId ? stored.get(entryId) : undefined;
        if (!existing) return entry;
        return {
          ...entry,
          planId: entry.planId === undefined ? existing.planId : entry.planId,
          dependsOn: entry.dependsOn === undefined ? existing.dependsOn : entry.dependsOn,
        };
      });
      const next = { ...current, todos: withoutRemovedDependencies(current.todos, todosInput.parse([merged, now])) };
      await assertTodosWrite(projectId, current, next.todos);
      await writeContext(projectId, next);
      return next;
    });
  };

  const createTodo = async (projectId: string, value: TodoInput) => {
    const text = todoTextInput.parse(value?.text);
    const requestedId = asNonEmptyString(value?.id);
    const links = { planId: planIdPatch.parse(value?.planId), dependsOn: dependsOnPatch.parse(value?.dependsOn) };
    return withWriteLock(projectId, async () => {
      const current = await readStoredContext(projectId);
      if (current.todos.length >= PROJECT_TODO_MAX_ITEMS) {
        throw mutationError(`A project can hold at most ${PROJECT_TODO_MAX_ITEMS} todos`, 400);
      }
      const id = requestedId && !current.todos.some((todo) => todo.id === requestedId) ? requestedId : idFactory();
      const todo = withLinks({ id, text, completed: value?.completed === true, createdAt: Date.now() }, links);
      const next = { ...current, todos: todo.completed ? [...current.todos, todo] : insertTodoBeforeCompleted(current.todos, todo) };
      await assertTodosWrite(projectId, current, next.todos);
      await writeContext(projectId, next);
      return { todo, context: next };
    });
  };

  const updateTodo = async (projectId: string, todoId: string, patch: TodoInput) => {
    const id = asNonEmptyString(todoId);
    if (!id) throw mutationError('todoId is required', 400);
    const hasText = patch?.text !== undefined;
    const hasCompleted = patch?.completed !== undefined;
    const links = { planId: planIdPatch.parse(patch?.planId), dependsOn: dependsOnPatch.parse(patch?.dependsOn) };
    if (!hasText && !hasCompleted && links.planId === undefined && links.dependsOn === undefined) {
      throw mutationError('text, completed, planId or dependsOn is required', 400);
    }
    const text = hasText ? todoTextInput.parse(patch.text) : null;
    const completed = completedInput.safeParse(patch?.completed);
    if (hasCompleted && !completed.success) {
      throw mutationError('completed must be a boolean', 400);
    }
    return withWriteLock(projectId, async () => {
      const current = await readStoredContext(projectId);
      const existing = current.todos.find((todo) => todo.id === id);
      if (!existing) throw mutationError('Todo not found', 404);
      const updated = withLinks({ ...existing }, links);
      if (text !== null) updated.text = text;
      if (hasCompleted && completed.success) updated.completed = completed.data;
      let todos;
      if (updated.completed !== existing.completed) {
        const remaining = current.todos.filter((todo) => todo.id !== id);
        todos = updated.completed ? [...remaining, updated] : insertTodoBeforeCompleted(remaining, updated);
      } else {
        todos = current.todos.map((todo) => todo.id === id ? updated : todo);
      }
      const next = { ...current, todos };
      await assertTodosWrite(projectId, current, todos);
      await writeContext(projectId, next);
      return next;
    });
  };

  const deleteTodo = async (projectId: string, todoId: string) => {
    const id = asNonEmptyString(todoId);
    if (!id) throw mutationError('todoId is required', 400);
    return withWriteLock(projectId, async () => {
      const current = await readStoredContext(projectId);
      if (!current.todos.some((todo) => todo.id === id)) throw mutationError('Todo not found', 404);
      const next = { ...current, todos: withoutRemovedDependencies(current.todos, current.todos.filter((todo) => todo.id !== id)) };
      await writeContext(projectId, next);
      return next;
    });
  };

  const createNote = async (projectId: string, value: NoteInput) => {
    const body = clampLength(isString(value?.body) ? value.body : '', PROJECT_NOTE_BODY_MAX_LENGTH).trim();
    if (!body) {
      throw new Error('body is required');
    }
    const planId = planIdPatch.parse(value?.planId);

    return withWriteLock(projectId, async () => {
      const now = Date.now();
      const current = await readStoredContext(projectId);
      if (current.notes.length >= PROJECT_NOTE_MAX_ITEMS) {
        throw mutationError(`A project can hold at most ${PROJECT_NOTE_MAX_ITEMS} notes`, 400);
      }

      const origin = noteOriginInput.parse(value?.origin);
      const noteValue: ProjectNote = {
        id: idFactory(),
        body,
        createdAt: now,
        updatedAt: now,
        source: isNoteSource(value?.source) ? value.source : 'manual',
        pinned: false,
      };
      if (origin) noteValue.origin = origin;
      const note = withLinks(noteValue, { planId });

      const next = { ...current, notes: [note, ...current.notes] };
      await assertNewPlanLinksExist(projectId, current, current.notes, [note]);
      await writeContext(projectId, next);
      return { note, context: next };
    });
  };

  const updateNote = async (projectId: string, noteId: string, patch: NoteInput, options: { expectedBody?: unknown } = {}) => {
    const id = asNonEmptyString(noteId);
    if (!id) {
      throw new Error('noteId is required');
    }
    const patchBody = patch?.body;
    const patchPinned = patch?.pinned;
    const hasBody = isString(patchBody);
    const hasPinned = isBoolean(patchPinned);
    const planId = planIdPatch.parse(patch?.planId);
    if (!hasBody && !hasPinned && planId === undefined) {
      throw new Error('body, pinned or planId is required');
    }
    const body = hasBody ? clampLength(patchBody, PROJECT_NOTE_BODY_MAX_LENGTH).trim() : null;
    if (hasBody && !body) {
      throw new Error('body is required');
    }
    const expectedBody = optionalTextInput.safeParse(options.expectedBody);
    if (!expectedBody.success) {
      throw mutationError('expectedBody must be a string', 400);
    }

    return withWriteLock(projectId, async () => {
      const now = Date.now();
      const current = await readStoredContext(projectId);
      const existing = current.notes.find((note) => note.id === id);
      if (!existing) {
        return null;
      }
      if (expectedBody.data !== undefined && expectedBody.data !== existing.body) {
        throw mutationError('Project note changed; reload before saving', 409);
      }

      const noteValue = { ...existing };
      if (body !== null) {
        noteValue.body = body;
        noteValue.updatedAt = now;
      }
      if (hasPinned) noteValue.pinned = patchPinned;
      const note = withLinks(noteValue, { planId });
      const next = { ...current, notes: current.notes.map((entry) => (entry.id === id ? note : entry)) };
      await assertNewPlanLinksExist(projectId, current, current.notes, [note]);
      await writeContext(projectId, next);
      return { note, context: next };
    });
  };

  const deleteNote = async (projectId: string, noteId: string) => {
    const id = asNonEmptyString(noteId);
    if (!id) {
      throw new Error('noteId is required');
    }

    return withWriteLock(projectId, async () => {
      const current = await readStoredContext(projectId);
      if (!current.notes.some((note) => note.id === id)) {
        return { deleted: false, context: current };
      }
      const next = { ...current, notes: current.notes.filter((note) => note.id !== id) };
      await writeContext(projectId, next);
      return { deleted: true, context: next };
    });
  };

  return {
    readContext,
    switchNotesTodosStorage,
    setPlanSession,
    saveTodos,
    createTodo,
    updateTodo,
    deleteTodo,
    createNote,
    updateNote,
    deleteNote,
    readPlan,
    updatePlan,
    createPlan,
    setPlanPinned,
    deletePlan,
    sharePlan,
    unsharePlan,
    contextPathFor,
    plansDirFor,
  };
};
