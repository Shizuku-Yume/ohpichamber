import { z } from 'zod';
import {
  EntityIdSchema,
  JsonObjectSchema,
  JsonValueSchema,
  ProblemCodeSchema,
  resolveAgentToolActions,
} from '@ohpichamber/agent-contract';
import type { HostToolAgentActions } from '@ohpichamber/agent-contract';

const ohpichamberActions = [
  'terminal.list', 'terminal.read', 'projects.list', 'models.search', 'models.list',
  'folder.list', 'folder.create', 'folder.move',
  'session.list', 'session.track', 'session.markDone', 'session.create', 'session.send',
  'session.fork', 'session.status', 'session.messages', 'session.link', 'session.moveToWorktree',
  'pr.watch', 'pr.unwatch', 'wait.list', 'wait.start', 'wait.stop',
  'schedule.list', 'schedule.create', 'schedule.update', 'schedule.run', 'schedule.delete', 'schedule.toggle',
  'file.open',
] satisfies HostToolAgentActions<'ohpichamber'>[];

const ohpichamberVariant = z.strictObject({
  toolName: z.literal('ohpichamber'),
  action: z.enum(ohpichamberActions),
  input: JsonObjectSchema,
  sessionId: EntityIdSchema,
});

const webActions = [
  'browser.open', 'browser.snapshot', 'browser.click', 'browser.type', 'browser.select', 'browser.upload',
  'browser.scroll', 'browser.back', 'browser.forward', 'browser.inspect', 'browser.capture', 'browser.resize', 'browser.close',
] satisfies HostToolAgentActions<'web'>[];

const webVariant = z.strictObject({
  toolName: z.literal('web'),
  action: z.enum(webActions),
  input: JsonObjectSchema,
  sessionId: EntityIdSchema,
});

const knowledgeActions = ['knowledge.list', 'knowledge.save', 'knowledge.delete', 'knowledge.show'] satisfies HostToolAgentActions<'ohpichamber_knowledge'>[];

const knowledgeVariant = z.strictObject({
  toolName: z.literal('ohpichamber_knowledge'),
  action: z.enum(knowledgeActions),
  input: JsonObjectSchema,
  sessionId: EntityIdSchema,
});

const notifyActions = ['notify.send'] satisfies HostToolAgentActions<'notify'>[];

const notifyVariant = z.strictObject({
  toolName: z.literal('notify'),
  action: z.enum(notifyActions),
  input: JsonObjectSchema,
  sessionId: EntityIdSchema,
});

const usageActions = ['usage.read'] satisfies HostToolAgentActions<'ohpichamber_usage'>[];

const usageVariant = z.strictObject({
  toolName: z.literal('ohpichamber_usage'),
  action: z.enum(usageActions),
  input: JsonObjectSchema,
  sessionId: EntityIdSchema,
});

const actionsActions = ['actions.list', 'actions.run', 'actions.logs', 'actions.stop'] satisfies HostToolAgentActions<'ohpichamber_actions'>[];

const actionsVariant = z.strictObject({
  toolName: z.literal('ohpichamber_actions'),
  action: z.enum(actionsActions),
  input: JsonObjectSchema,
  sessionId: EntityIdSchema,
});

const renderActions = ['render.page'] satisfies HostToolAgentActions<'ohpichamber_render'>[];

const renderVariant = z.strictObject({
  toolName: z.literal('ohpichamber_render'),
  action: z.enum(renderActions),
  input: JsonObjectSchema,
  sessionId: EntityIdSchema,
  toolCallId: EntityIdSchema.optional(),
});

const secretActions = ['secret.run', 'secret.forget', 'secret.request'] satisfies HostToolAgentActions<'ohpichamber_secret'>[];

const secretVariant = z.strictObject({
  toolName: z.literal('ohpichamber_secret'),
  action: z.enum(secretActions),
  input: JsonObjectSchema,
  sessionId: EntityIdSchema,
  toolCallId: EntityIdSchema,
});

const workflowActions = [
  'workflow.check', 'workflow.run', 'workflow.status', 'workflow.result',
  'workflow.stop', 'workflow.resume', 'workflow.save', 'workflow.list', 'workflow.answer',
] satisfies HostToolAgentActions<'ohpichamber_workflow'>[];

const workflowVariant = z.strictObject({
  toolName: z.literal('ohpichamber_workflow'),
  action: z.enum(workflowActions),
  input: JsonObjectSchema,
  sessionId: EntityIdSchema,
});

const VARIANTS = [
  ['ohpichamber', ohpichamberActions],
  ['web', webActions],
  ['ohpichamber_knowledge', knowledgeActions],
  ['notify', notifyActions],
  ['ohpichamber_usage', usageActions],
  ['ohpichamber_actions', actionsActions],
  ['ohpichamber_render', renderActions],
  ['ohpichamber_secret', secretActions],
  ['ohpichamber_workflow', workflowActions],
] as const;

for (const [toolName, declaredActions] of VARIANTS) {
  const declared: readonly string[] = declaredActions;
  const tableActions = resolveAgentToolActions(toolName);
  const missing = tableActions.filter((action) => !declared.includes(action));
  const extra = declared.filter((action) => !tableActions.includes(action));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(`host-action-protocol ${toolName} actions drifted from the Host tool table: missing [${missing.join(', ')}], extra [${extra.join(', ')}]`);
  }
}

export const HostActionRequestSchema = z.discriminatedUnion('toolName', [
  ohpichamberVariant,
  webVariant,
  knowledgeVariant,
  notifyVariant,
  usageVariant,
  actionsVariant,
  renderVariant,
  secretVariant,
  workflowVariant,
]);
export type HostActionRequest = z.infer<typeof HostActionRequestSchema>;



export const HostActionResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), value: JsonValueSchema }),
  z.strictObject({ ok: z.literal(false), code: ProblemCodeSchema, status: z.number().int().min(400).max(599), detail: z.string().optional() }),
]);
export type HostActionResult = z.infer<typeof HostActionResultSchema>;
