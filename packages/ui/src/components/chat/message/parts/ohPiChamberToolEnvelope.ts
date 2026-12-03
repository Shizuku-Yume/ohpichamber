import { z } from 'zod';
import { waitArgsSchema } from '@/sync/extension-waits';

import { openRouterSpendSelection } from '@/lib/quota/windowKeys';
import type { JsonValue } from '@ohpichamber/agent-contract';

/** Tool arguments as the model produced them. */
type ToolInput = Record<string, JsonValue>;
import { workflowRunSchema, workflowRunStateSchema } from '@/lib/workflows/model';

/**
 * Reading what OhPiChamber's own agent tools answered, for the chat to show
 * it in their own words. The tools answer one envelope
 * (`packages/web/server/lib/agent-tool/runtime.js`): `{ schemaVersion, ok,
 * action, data }` on success, `error.message` on failure. Behind Code Mode the
 * envelope is what the `execute` script returned, which is usually that text
 * as is, sometimes the same JSON quoted once more, and sometimes something
 * else the script made of it; anything that is not an envelope reads as
 * `null`, and the row shows its plain output.
 */

const envelopeSchema = z.object({
  ok: z.boolean(),
  action: z.string().min(1),
  data: z.unknown().optional(),
  error: z.object({ message: z.string().optional() }).passthrough().optional().catch(undefined),
});

export type OhPiChamberEnvelope = {
  ok: boolean;
  action: string;
  data: unknown;
  errorMessage: string | undefined;
};

const jsonText = z.string().transform((text, context) => {
  try {
    return z.json().parse(JSON.parse(text));
  } catch {
    context.addIssue({ code: 'custom', message: 'not JSON' });
    return z.NEVER;
  }
});

export const parseOhPiChamberEnvelope = (output: string | undefined): OhPiChamberEnvelope | null => {
  const outer = jsonText.safeParse(output?.trim() ?? '');
  if (!outer.success) return null;
  // The envelope as text, or that text quoted once more.
  const inner = jsonText.safeParse(outer.data);
  const parsed = envelopeSchema.safeParse(inner.success ? inner.data : outer.data);
  if (!parsed.success) return null;
  return {
    ok: parsed.data.ok,
    action: parsed.data.action,
    data: parsed.data.data,
    errorMessage: parsed.data.error?.message?.trim() || undefined,
  };
};

const text = z.string().trim().min(1).optional().catch(undefined);

export const linkedSchema = z.object({
  linked: z.object({
    id: text,
    number: z.number().optional().catch(undefined),
    title: text,
    url: z.string().url(),
    kind: text,
  }),
});

export const dispatchedSchema = z.object({
  sessionId: z.string().min(1),
  directory: text,
  title: text,
  agent: text,
  model: z.object({ providerID: text, modelID: text }).optional().catch(undefined),
});

export const movedSchema = z.object({
  sessionId: z.string().min(1),
  directory: text,
  worktree: z.object({ name: text, branch: text, path: text }).optional().catch(undefined),
});

export const knowledgeSavedSchema = z.object({
  todo: z.object({ text: text, completed: z.boolean().optional().catch(undefined) }).optional().catch(undefined),
  note: z.object({ body: text }).optional().catch(undefined),
  plan: z.object({ title: text, path: text }).optional().catch(undefined),
  // A plan saved without its steps checklist.
  warning: text,
}).refine((saved) => Boolean(saved.todo?.text || saved.note?.body || saved.plan?.path), 'nothing to show');

const scheduledTaskSchema = z.object({
  name: text,
  enabled: z.boolean().optional().catch(undefined),
  schedule: z.object({
    kind: z.enum(['daily', 'weekly', 'once', 'cron']),
    times: z.array(z.string()).optional().catch(undefined),
    time: text,
    date: text,
    weekdays: z.array(z.number()).optional().catch(undefined),
    cron: text,
    timezone: text,
  }),
});

export const scheduledSchema = z.object({ task: scheduledTaskSchema });

const notifiedSchema = z.object({ delivered: z.boolean() });

export const projectsListedSchema = z.object({
  projects: z.array(z.object({ id: z.string(), path: text, label: text })),
});

export const sessionsListedSchema = z.object({
  sessions: z.array(z.object({
    id: z.string().min(1),
    title: text,
    parentID: text,
    directory: text,
    // Calls stored before the server trimmed each session to its listed fields.
    location: z.object({ directory: text }).optional().catch(undefined),
  }).transform(({ location, ...session }) => ({ ...session, directory: session.directory ?? location?.directory }))),
});

const projectActionRunStateSchema = z.object({
  status: text,
  startedBy: text,
  startedAt: z.number().nullable().optional().catch(undefined),
});

export const actionsListedSchema = z.object({
  platform: text,
  actions: z.array(z.object({
    id: z.string().min(1),
    name: text,
    command: text,
    directory: text,
    url: text,
    needsTrust: z.boolean().optional().catch(undefined),
    run: projectActionRunStateSchema.nullable().optional().catch(undefined),
  })),
});

export const actionRunSchema = z.object({
  started: z.boolean(),
  id: text,
  directory: text,
  url: text,
  startedBy: text,
  note: text,
});

export const actionLogsSchema = z.object({
  id: z.string().min(1),
  status: text,
  exitCode: z.number().nullable().optional().catch(undefined),
  startedBy: text,
  text: z.string().optional().catch(undefined),
  truncated: z.boolean().optional().catch(undefined),
});

export const actionStoppedSchema = z.object({
  stopped: z.boolean(),
  id: text,
  note: text,
});

const modelRefSchema = z.object({ providerID: z.string(), modelID: z.string() });

export const modelPreferencesSchema = z.object({
  defaultModel: text,
  defaultVariant: text,
  favoriteModels: z.array(modelRefSchema).catch([]),
  recentModels: z.array(modelRefSchema).catch([]),
});

export const modelsFoundSchema = z.object({
  models: z.array(z.object({ id: z.string().min(1), name: text, provider: text })),
  total: z.number().optional().catch(undefined),
  // Where the next page starts; null on the last page.
  next: z.number().nullable().optional().catch(undefined),
});

export const knowledgeListedSchema = z.object({
  notes: z.array(z.object({ id: z.string(), body: text })).catch([]),
  todos: z.array(z.object({ id: z.string(), text: text, completed: z.boolean().optional().catch(undefined) })).catch([]),
  plans: z.array(z.object({
    id: z.string(),
    title: text,
    path: text,
    progress: z.object({ done: z.number(), total: z.number() }).optional().catch(undefined),
  })).catch([]),
});

export const scheduleListedSchema = z.object({
  tasks: z.array(scheduledTaskSchema.extend({ id: z.string() })),
});

export const pageOpenedSchema = z.object({ url: z.string().url(), title: text });

export const screenshotSchema = z.object({
  path: z.string().trim().min(1),
  url: z.string().url().optional().catch(undefined),
  title: text,
});

const windowSchema = z.object({
  usedPercent: z.number().nullable().catch(null),
  remainingPercent: z.number().nullable().catch(null),
  resetAt: z.number().nullable().catch(null),
  resetAtFormatted: z.string().nullable().optional().catch(null),
  resetAfterFormatted: z.string().nullable().optional().catch(null),
  valueLabel: z.string().nullable().optional().catch(undefined),
  value: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('requests'), count: z.number().finite().nonnegative() }),
    z.object({ kind: z.literal('spend'), spent: z.number().finite().nonnegative().nullable(), limit: z.number().finite().positive().nullable() }),
  ]).optional().catch(undefined),
}).passthrough();

export const usageSchema = z.object({
  providers: z.array(z.object({
    providerId: z.string(),
    providerName: text,
    ok: z.boolean(),
    error: text,
    usage: z.object({ windows: z.record(z.string(), windowSchema).optional().catch(undefined) }).nullable().optional().catch(null),
  })),
});

type UsageProviderRow = z.infer<typeof usageSchema>['providers'][number];
type UsageWindowRow = z.infer<typeof windowSchema>;

/**
 * The window of a provider that is closest to its limit: the one a person
 * glancing at the row needs. Windows without a share (a credit balance) are
 * skipped; a provider with none of them has nothing to draw.
 */
export const tightestWindow = (provider: UsageProviderRow): { key: string; window: UsageWindowRow } | null => {
  let best: { key: string; window: UsageWindowRow } | null = null;
  const windows = provider.usage?.windows ?? {};
  for (const [key, window] of Object.entries(windows)) {
    if (window.usedPercent === null) continue;
    if (!best || window.usedPercent > (best.window.usedPercent ?? -1)) best = { key, window };
  }
  if (best) return best;
  const openRouter = openRouterSpendSelection(provider.providerId, windows);
  if (!openRouter) return null;
  const key = openRouter.capKeys[0] ?? openRouter.fallbackKey;
  return { key, window: windows[key] };
};

const deletedSchema = z.object({ deleted: z.literal(true) });
const knowledgeShownSchema = z.object({ planId: z.string(), shown: z.literal(true) });

export const sessionStatusSchema = z.object({
  sessionId: z.string().min(1),
  directory: text,
  sessionStatus: z.object({ type: z.enum(['idle', 'busy', 'waiting']) }),
});

export const sessionMessagesSchema = z.object({
  sessionId: z.string().min(1),
  directory: text,
  messages: z.array(z.object({
    id: z.string(),
    role: z.enum(['user', 'assistant']),
    createdAt: z.number().nullable().catch(null),
    model: z.string().nullable().catch(null),
    text: z.string(),
  })),
});

export const prWatchedSchema = z.object({
  watching: z.object({
    url: z.string().url(),
    number: z.number().nullable().optional().catch(undefined),
    title: z.string().optional().catch(undefined),
    status: z.enum(['waking', 'unknown', 'pending', 'passed', 'failed', 'open']).optional().catch(undefined),
  }),
});

const waitEntrySchema = z.object({
  waitId: z.string().min(1),
  source: z.string().min(1),
  extension: z.string().nullable().optional().catch(undefined),
  title: z.string().min(1),
  label: z.string().nullable().optional().catch(undefined),
  args: waitArgsSchema.optional().catch(undefined),
  status: z.enum(['waiting', 'waking']).optional().catch(undefined),
});
export type WaitEntry = z.infer<typeof waitEntrySchema>;

export const waitStartedSchema = z.union([prWatchedSchema, z.object({ waiting: waitEntrySchema })]);

export const waitListedSchema = z.object({
  waiting: z.array(waitEntrySchema),
  sources: z.array(z.object({
    source: z.string().min(1),
    extension: z.string().nullable().optional().catch(undefined),
    title: z.string().min(1),
  })),
});

const waitStoppedSchema = z.object({ stopped: z.number() });

const prUnwatchedSchema = z.object({ watching: z.union([z.literal(false), z.array(z.unknown())]), stopped: z.boolean() });

export const workNamedSchema = z.object({
  title: text,
  named: z.boolean(),
  reason: text,
  branch: text,
});

export const fileOpenedSchema = z.object({ path: z.string().trim().min(1), opened: z.literal(true) });

export const scheduleRanSchema = z.object({
  task: scheduledTaskSchema,
  sessionId: z.string().min(1),
  directory: text,
  // The run started but its record was not saved.
  persistError: text,
});

const scheduleDeletedSchema = z.object({ deleted: z.literal(true), tasks: z.array(z.unknown()) });

const pageSchema = z.object({ url: z.string().url().optional().catch(undefined) });

export const browserSnapshotSchema = pageSchema.extend({
  title: text,
  elements: z.array(z.unknown()).catch([]),
  viewport: z.object({ width: z.number().nullable(), height: z.number().nullable() }).optional().catch(undefined),
  consoleProblems: z.array(z.object({ level: z.string(), message: z.string() })).optional().catch(undefined),
});

export const browserClickedSchema = pageSchema.extend({ clicked: text, label: text });
export const browserTypedSchema = pageSchema.extend({ selector: z.string().min(1) });
export const browserSelectedSchema = pageSchema.extend({ selector: z.string().min(1), label: text, value: z.string().optional().catch(undefined) });
export const browserScrolledSchema = z.object({
  scrollY: z.number(),
  maxScrollY: z.number(),
  atTop: z.boolean().optional().catch(undefined),
  atBottom: z.boolean().optional().catch(undefined),
});
export const browserNavigatedSchema = z.object({ title: z.string(), settled: z.boolean().optional().catch(undefined) });
export const browserInspectedSchema = z.object({
  selector: z.string().min(1),
  tag: text,
  label: text,
  styles: z.record(z.string(), z.string()).catch({}),
});
export const browserResizedSchema = z.object({
  viewport: z.object({ width: z.number().nullable(), height: z.number().nullable() }),
});
const browserClosedSchema = z.object({ closed: z.literal(true) });

export const workflowCheckedSchema = z.object({
  name: z.string(),
  description: text,
  phases: z.array(z.string()).catch([]),
});

export const workflowListedSchema = z.object({
  workflows: z.array(z.object({ name: z.string(), description: text, error: text })).catch([]),
  runs: z.array(z.object({ runId: z.string(), name: z.string(), state: workflowRunStateSchema.optional().catch(undefined) })).catch([]),
});

export const workflowResultSchema = z.union([
  z.object({ runId: z.string(), agent: z.object({ label: z.string(), state: z.string(), result: z.json().optional().catch(undefined), error: text }) }),
  z.object({ runId: z.string(), state: workflowRunStateSchema, result: z.json().optional().catch(undefined), error: text }),
]);

export const workflowStoppedSchema = z.object({ runId: z.string(), state: z.string(), reused: z.number().optional().catch(undefined) });
export const workflowSavedSchema = z.object({ name: z.string(), path: z.string() });

const secretRunSchema = z.object({
  answer: z.union([
    z.object({
      status: z.literal('ran'),
      outcome: z.enum(['exited', 'timeout', 'killed', 'not-started']).catch('killed'),
      exitCode: z.number().int().nullable().catch(null),
    }),
    z.object({ status: z.literal('declined') }),
    z.object({ answered: z.literal(false) }),
  ]),
  stdout: z.string().optional().catch(undefined),
  stderr: z.string().optional().catch(undefined),
  error: z.string().optional().catch(undefined),
  notSaved: z.array(z.string()).optional().catch(undefined),
});

type SecretRunVerbKey =
  | 'chat.toolPart.ohpichamber.action.secretRun'
  | 'chat.toolPart.ohpichamber.action.secretRunFailed'
  | 'chat.toolPart.ohpichamber.action.secretRunTimedOut'
  | 'chat.toolPart.ohpichamber.action.secretRunNotStarted'
  | 'chat.toolPart.ohpichamber.action.secretRunStopped'
  | 'chat.toolPart.ohpichamber.action.secretRunDeclined'
  | 'chat.toolPart.ohpichamber.action.secretRunNotRun';

export const secretRowView = (
  envelope: Pick<OhPiChamberEnvelope, 'ok' | 'action'> & { data?: unknown } | null,
): { key: SecretRunVerbKey; code?: number; output?: string; file?: string; notSaved?: string[] } | null => {
  if (envelope?.ok !== true) return null;

  if (envelope.action !== 'secret.run') return null;
  const parsed = secretRunSchema.safeParse(envelope.data);
  if (!parsed.success) return null;
  const { answer, stdout = '', stderr = '', error = '', notSaved = [] } = parsed.data;
  const output = [stdout, stderr, error].map((part) => part.trimEnd()).filter(Boolean).join('\n');
  if ('answered' in answer) return { key: 'chat.toolPart.ohpichamber.action.secretRunNotRun', output };
  if (answer.status === 'declined') return { key: 'chat.toolPart.ohpichamber.action.secretRunDeclined', output };
  const saveFailed = notSaved.length > 0 ? { notSaved } : {};
  if (answer.outcome === 'timeout') return { key: 'chat.toolPart.ohpichamber.action.secretRunTimedOut', output, ...saveFailed };
  if (answer.outcome === 'not-started') return { key: 'chat.toolPart.ohpichamber.action.secretRunNotStarted', output, ...saveFailed };
  if (answer.outcome === 'killed' || answer.exitCode === null) return { key: 'chat.toolPart.ohpichamber.action.secretRunStopped', output, ...saveFailed };
  if (answer.exitCode !== 0) return { key: 'chat.toolPart.ohpichamber.action.secretRunFailed', code: answer.exitCode, output, ...saveFailed };
  return { key: 'chat.toolPart.ohpichamber.action.secretRun', output, ...saveFailed };
};


const VIEW_SCHEMAS: ReadonlyMap<string, z.ZodType> = new Map<string, z.ZodType>([
  ['session.link', linkedSchema],
  ['session.create', dispatchedSchema],
  ['session.send', dispatchedSchema],
  ['session.fork', dispatchedSchema],
  ['session.moveToWorktree', movedSchema],
  ['session.markDone', dispatchedSchema],
  ['session.track', dispatchedSchema],
  ['knowledge.save', knowledgeSavedSchema],
  ['schedule.create', scheduledSchema],
  ['schedule.update', scheduledSchema],
  ['notify.send', notifiedSchema],
  ['usage.read', usageSchema],
  ['projects.list', projectsListedSchema],
  ['session.list', sessionsListedSchema],
  ['models.list', modelPreferencesSchema],
  ['models.search', modelsFoundSchema],
  ['knowledge.list', knowledgeListedSchema],
  ['schedule.list', scheduleListedSchema],
  ['browser.open', pageOpenedSchema],
  ['browser.capture', screenshotSchema],
  ['knowledge.show', knowledgeShownSchema],
  ['knowledge.delete', deletedSchema],
  ['session.status', sessionStatusSchema],
  ['session.messages', sessionMessagesSchema],
  ['pr.watch', prWatchedSchema],
  ['pr.unwatch', prUnwatchedSchema],
  ['wait.start', waitStartedSchema],
  ['wait.list', waitListedSchema],
  ['wait.stop', waitStoppedSchema],
  ['work.name', workNamedSchema],
  ['file.open', fileOpenedSchema],
  ['schedule.run', scheduleRanSchema],
  ['schedule.delete', scheduleDeletedSchema],
  ['schedule.toggle', scheduledSchema],
  ['browser.snapshot', browserSnapshotSchema],
  ['browser.click', browserClickedSchema],
  ['browser.type', browserTypedSchema],
  ['browser.select', browserSelectedSchema],
  ['browser.scroll', browserScrolledSchema],
  ['browser.back', browserNavigatedSchema],
  ['browser.forward', browserNavigatedSchema],
  ['browser.inspect', browserInspectedSchema],
  ['browser.resize', browserResizedSchema],
  ['browser.close', browserClosedSchema],
  ['workflow.check', workflowCheckedSchema],
  ['workflow.status', workflowRunSchema],
  ['workflow.result', workflowResultSchema],
  ['workflow.list', workflowListedSchema],
  ['workflow.stop', workflowStoppedSchema],
  ['workflow.resume', workflowStoppedSchema],
  ['workflow.save', workflowSavedSchema],
  ['secret.run', secretRunSchema],
  ['actions.list', actionsListedSchema],
  ['actions.run', actionRunSchema],
  ['actions.logs', actionLogsSchema],
  ['actions.stop', actionStoppedSchema],
]);

/**
 * Whether the chat has a view of its own for this answer: a successful action
 * it knows, with the data that view reads. Anything else keeps the plain
 * output, so a changed answer never leaves the row empty.
 */
export const hasOhPiChamberView = (envelope: OhPiChamberEnvelope): boolean => {
  if (!envelope.ok) return false;
  const schema = VIEW_SCHEMAS.get(envelope.action);
  return schema ? schema.safeParse(envelope.data).success : false;
};
/** The verb key of each OhPiChamber tool action, for the row's subtitle once the action succeeded. */
export const OHPICHAMBER_ACTION_VERB_KEYS = {
  'projects.list': 'chat.toolPart.ohpichamber.action.projectsList',
  'models.list': 'chat.toolPart.ohpichamber.action.modelsList',
  'models.search': 'chat.toolPart.ohpichamber.action.modelsSearch',
  'session.list': 'chat.toolPart.ohpichamber.action.sessionList',
  'session.create': 'chat.toolPart.ohpichamber.action.sessionCreate',
  'session.send': 'chat.toolPart.ohpichamber.action.sessionSend',
  'session.fork': 'chat.toolPart.ohpichamber.action.sessionFork',
  'session.status': 'chat.toolPart.ohpichamber.action.sessionStatus',
  'session.messages': 'chat.toolPart.ohpichamber.action.sessionMessages',
  'session.moveToWorktree': 'chat.toolPart.ohpichamber.action.sessionMoveToWorktree',
  'session.link': 'chat.toolPart.ohpichamber.action.sessionLink',
  'session.markDone': 'chat.toolPart.ohpichamber.action.sessionMarkDone',
  'session.track': 'chat.toolPart.ohpichamber.action.sessionTrack',
  'pr.watch': 'chat.toolPart.ohpichamber.action.prWatch',
  'pr.unwatch': 'chat.toolPart.ohpichamber.action.prUnwatch',
  'wait.list': 'chat.toolPart.ohpichamber.action.waitList',
  'wait.start': 'chat.toolPart.ohpichamber.action.waitStart',
  'wait.stop': 'chat.toolPart.ohpichamber.action.waitStop',
  'work.name': 'chat.toolPart.ohpichamber.action.workName',
  'file.open': 'chat.toolPart.ohpichamber.action.fileOpen',
  'schedule.list': 'chat.toolPart.ohpichamber.action.scheduleList',
  'schedule.create': 'chat.toolPart.ohpichamber.action.scheduleCreate',
  'schedule.update': 'chat.toolPart.ohpichamber.action.scheduleUpdate',
  'schedule.run': 'chat.toolPart.ohpichamber.action.scheduleRun',
  'schedule.delete': 'chat.toolPart.ohpichamber.action.scheduleDelete',
  'schedule.toggle': 'chat.toolPart.ohpichamber.action.scheduleToggle',
  'knowledge.list': 'chat.toolPart.ohpichamber.action.knowledgeList',
  'knowledge.save': 'chat.toolPart.ohpichamber.action.knowledgeSave',
  'knowledge.delete': 'chat.toolPart.ohpichamber.action.knowledgeDelete',
  'knowledge.show': 'chat.toolPart.ohpichamber.action.knowledgeShow',
  'notify.send': 'chat.toolPart.ohpichamber.action.notifySend',
  'usage.read': 'chat.toolPart.ohpichamber.action.usageRead',
  'browser.open': 'chat.toolPart.ohpichamber.action.browserOpen',
  'browser.snapshot': 'chat.toolPart.ohpichamber.action.browserSnapshot',
  'browser.click': 'chat.toolPart.ohpichamber.action.browserClick',
  'browser.type': 'chat.toolPart.ohpichamber.action.browserType',
  'browser.select': 'chat.toolPart.ohpichamber.action.browserSelect',
  'browser.scroll': 'chat.toolPart.ohpichamber.action.browserScroll',
  'browser.back': 'chat.toolPart.ohpichamber.action.browserBack',
  'browser.forward': 'chat.toolPart.ohpichamber.action.browserForward',
  'browser.inspect': 'chat.toolPart.ohpichamber.action.browserInspect',
  'browser.capture': 'chat.toolPart.ohpichamber.action.browserCapture',
  'browser.resize': 'chat.toolPart.ohpichamber.action.browserResize',
  'browser.close': 'chat.toolPart.ohpichamber.action.browserClose',
  'image.generate': 'chat.toolPart.ohpichamber.action.imageGenerate',
  'render.page': 'chat.toolPart.ohpichamber.action.renderPage',
  'secret.request': 'chat.toolPart.ohpichamber.action.secretRequest',
  'secret.forget': 'chat.toolPart.ohpichamber.action.secretForget',
  'workflow.check': 'chat.toolPart.ohpichamber.action.workflowCheck',
  'workflow.run': 'chat.toolPart.ohpichamber.action.workflowRun',
  'workflow.status': 'chat.toolPart.ohpichamber.action.workflowStatus',
  'workflow.result': 'chat.toolPart.ohpichamber.action.workflowResult',
  'workflow.stop': 'chat.toolPart.ohpichamber.action.workflowStop',
  'workflow.resume': 'chat.toolPart.ohpichamber.action.workflowResume',
  'workflow.save': 'chat.toolPart.ohpichamber.action.workflowSave',
  'workflow.list': 'chat.toolPart.ohpichamber.action.workflowList',
  'actions.list': 'chat.toolPart.ohpichamber.action.actionsList',
  'actions.run': 'chat.toolPart.ohpichamber.action.actionsRun',
  'actions.logs': 'chat.toolPart.ohpichamber.action.actionsLogs',
  'actions.stop': 'chat.toolPart.ohpichamber.action.actionsStop',
} as const;
/** What the views read from a call's input, inside `parameters` or beside `action`, as the plugin reads it. */
const callFields = z.object({
  projectId: text,
  directory: text,
  title: text,
  body: text,
  carry: z.array(z.string()).optional().catch(undefined),
  // What `knowledge.delete` removed.
  kind: z.enum(['note', 'todo', 'plan']).optional().catch(undefined),
});
const callInputSchema = callFields.extend({ parameters: callFields.optional().catch(undefined) }).catch({});

export type OhPiChamberCallInput = z.infer<typeof callFields>;

export const readOhPiChamberCallInput = (input: ToolInput | undefined): OhPiChamberCallInput => {
  const parsed = callInputSchema.parse(input ?? {});
  return {
    projectId: parsed.parameters?.projectId ?? parsed.projectId,
    directory: parsed.parameters?.directory ?? parsed.directory,
    title: parsed.parameters?.title ?? parsed.title,
    body: parsed.parameters?.body ?? parsed.body,
    carry: parsed.parameters?.carry ?? parsed.carry,
    kind: parsed.parameters?.kind ?? parsed.kind,
  };
};
