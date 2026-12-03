import { z } from 'zod';
import { EntityIdSchema, JsonObjectSchema, JsonValueSchema, ProblemCodeSchema } from '@ohpichamber/agent-contract';

const HostToolActions = {
  ohpichamber: ['projects.list', 'models.list', 'session.list', 'session.track', 'session.markDone', 'session.create', 'session.send', 'session.fork', 'session.status', 'session.messages', 'session.link', 'pr.watch', 'pr.unwatch', 'wait.list', 'wait.start', 'wait.stop', 'schedule.list', 'schedule.create', 'schedule.update', 'schedule.run', 'schedule.delete', 'schedule.toggle', 'file.open'],
  web: ['browser.open', 'browser.snapshot', 'browser.click', 'browser.type', 'browser.scroll', 'browser.back', 'browser.forward', 'browser.inspect', 'browser.capture', 'browser.resize'],
  ohpichamber_knowledge: ['knowledge.list', 'knowledge.save', 'knowledge.delete', 'knowledge.show'],
  notify: ['notify.send'],
  ohpichamber_usage: ['usage.read'],
  ohpichamber_actions: ['actions.list', 'actions.run', 'actions.logs', 'actions.stop'],
  ohpichamber_render: ['render.page'],
  ohpichamber_secret: ['secret.run', 'secret.forget', 'secret.request'],
  ohpichamber_workflow: ['workflow.check', 'workflow.run', 'workflow.status', 'workflow.result', 'workflow.stop', 'workflow.resume', 'workflow.save', 'workflow.list', 'workflow.answer'],
} as const;
export const HostActionRequestSchema = z.discriminatedUnion('toolName', [
  z.strictObject({ toolName: z.literal('ohpichamber'), action: z.enum(HostToolActions.ohpichamber), input: JsonObjectSchema, sessionId: EntityIdSchema }),
  z.strictObject({ toolName: z.literal('web'), action: z.enum(HostToolActions.web), input: JsonObjectSchema, sessionId: EntityIdSchema }),
  z.strictObject({ toolName: z.literal('ohpichamber_knowledge'), action: z.enum(HostToolActions.ohpichamber_knowledge), input: JsonObjectSchema, sessionId: EntityIdSchema }),
  z.strictObject({ toolName: z.literal('notify'), action: z.enum(HostToolActions.notify), input: JsonObjectSchema, sessionId: EntityIdSchema }),
  z.strictObject({ toolName: z.literal('ohpichamber_usage'), action: z.enum(HostToolActions.ohpichamber_usage), input: JsonObjectSchema, sessionId: EntityIdSchema }),
  z.strictObject({ toolName: z.literal('ohpichamber_actions'), action: z.enum(HostToolActions.ohpichamber_actions), input: JsonObjectSchema, sessionId: EntityIdSchema }),
  z.strictObject({ toolName: z.literal('ohpichamber_render'), action: z.enum(HostToolActions.ohpichamber_render), input: JsonObjectSchema, sessionId: EntityIdSchema, toolCallId: EntityIdSchema.optional() }),
  z.strictObject({ toolName: z.literal('ohpichamber_secret'), action: z.enum(HostToolActions.ohpichamber_secret), input: JsonObjectSchema, sessionId: EntityIdSchema, toolCallId: EntityIdSchema }),
  z.strictObject({ toolName: z.literal('ohpichamber_workflow'), action: z.enum(HostToolActions.ohpichamber_workflow), input: JsonObjectSchema, sessionId: EntityIdSchema }),
]);
export type HostActionRequest = z.infer<typeof HostActionRequestSchema>;
export const HostActionResultSchema = z.discriminatedUnion('ok', [
  z.strictObject({ ok: z.literal(true), value: JsonValueSchema }),
  z.strictObject({ ok: z.literal(false), code: ProblemCodeSchema, status: z.number().int().min(400).max(599), detail: z.string().optional() }),
]);
export type HostActionResult = z.infer<typeof HostActionResultSchema>;
