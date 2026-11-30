import { z } from 'zod';
import { EntityIdSchema, JsonObjectSchema, JsonValueSchema, ProblemCodeSchema } from '@openchamber/agent-contract';

const HostToolActions = {
  openchamber: ['projects.list', 'models.list', 'session.list', 'session.track', 'session.markDone', 'session.create', 'session.send', 'session.fork', 'session.status', 'session.messages', 'session.link', 'pr.watch', 'pr.unwatch', 'wait.list', 'wait.start', 'wait.stop', 'schedule.list', 'schedule.create', 'schedule.update', 'schedule.run', 'schedule.delete', 'schedule.toggle', 'file.open'],
  web: ['browser.open', 'browser.snapshot', 'browser.click', 'browser.type', 'browser.scroll', 'browser.back', 'browser.forward', 'browser.inspect', 'browser.capture', 'browser.resize'],
  openchamber_knowledge: ['knowledge.list', 'knowledge.save', 'knowledge.delete', 'knowledge.show'],
  notify: ['notify.send'],
  openchamber_usage: ['usage.read'],
  openchamber_actions: ['actions.list', 'actions.run', 'actions.logs', 'actions.stop'],
  openchamber_render: ['render.page'],
  openchamber_secret: ['secret.run', 'secret.forget', 'secret.request'],
  openchamber_workflow: ['workflow.check', 'workflow.run', 'workflow.status', 'workflow.result', 'workflow.stop', 'workflow.resume', 'workflow.save', 'workflow.list', 'workflow.answer'],
} as const;
export const HostActionRequestSchema = z.discriminatedUnion('toolName', [
  z.strictObject({ toolName: z.literal('openchamber'), action: z.enum(HostToolActions.openchamber), input: JsonObjectSchema, sessionId: EntityIdSchema }),
  z.strictObject({ toolName: z.literal('web'), action: z.enum(HostToolActions.web), input: JsonObjectSchema, sessionId: EntityIdSchema }),
  z.strictObject({ toolName: z.literal('openchamber_knowledge'), action: z.enum(HostToolActions.openchamber_knowledge), input: JsonObjectSchema, sessionId: EntityIdSchema }),
  z.strictObject({ toolName: z.literal('notify'), action: z.enum(HostToolActions.notify), input: JsonObjectSchema, sessionId: EntityIdSchema }),
  z.strictObject({ toolName: z.literal('openchamber_usage'), action: z.enum(HostToolActions.openchamber_usage), input: JsonObjectSchema, sessionId: EntityIdSchema }),
  z.strictObject({ toolName: z.literal('openchamber_actions'), action: z.enum(HostToolActions.openchamber_actions), input: JsonObjectSchema, sessionId: EntityIdSchema }),
  z.strictObject({ toolName: z.literal('openchamber_render'), action: z.enum(HostToolActions.openchamber_render), input: JsonObjectSchema, sessionId: EntityIdSchema, toolCallId: EntityIdSchema.optional() }),
  z.strictObject({ toolName: z.literal('openchamber_secret'), action: z.enum(HostToolActions.openchamber_secret), input: JsonObjectSchema, sessionId: EntityIdSchema, toolCallId: EntityIdSchema }),
  z.strictObject({ toolName: z.literal('openchamber_workflow'), action: z.enum(HostToolActions.openchamber_workflow), input: JsonObjectSchema, sessionId: EntityIdSchema }),
]);
export type HostActionRequest = z.infer<typeof HostActionRequestSchema>;
export const HostActionResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), value: JsonValueSchema }),
  z.strictObject({ ok: z.literal(false), code: ProblemCodeSchema, status: z.number().int().min(400).max(599), detail: z.string().optional() }),
]);
export type HostActionResult = z.infer<typeof HostActionResultSchema>;
