import { isAbsolute } from 'node:path';
import { z } from 'zod';
import { ApprovalRequestSchema, CounterSchema, DisplayPathSchema, EntityIdSchema, JsonValueSchema, RuntimeSessionSchema } from '@ohpichamber/agent-contract';
import { WorkerBootstrapSchema } from '../protocol.ts';
export { WorkerBootstrapSchema } from '../protocol.ts';

const PrivatePathSchema = z.string().min(1).refine(isAbsolute);
import { HostActionRequestSchema, HostActionResultSchema, type HostActionRequest } from '../host-action-protocol.ts';
export { HostActionRequestSchema, HostActionResultSchema } from '../host-action-protocol.ts';
export type { HostActionRequest, HostActionResult } from '../host-action-protocol.ts';
export const hostActionTimeoutMs = (request: HostActionRequest): number | undefined =>
  request.toolName === 'ohpichamber_secret' && request.action === 'secret.run' ? undefined : 120_000;
export const CapturedHostBootstrapScopeSchema = z.strictObject({
  rootSessionId: EntityIdSchema, projectId: EntityIdSchema, workspaceId: EntityIdSchema,
  cwd: PrivatePathSchema, agentDirectory: PrivatePathSchema, agentDirectoryId: EntityIdSchema.optional(),
});
export type CapturedHostBootstrapScope = z.infer<typeof CapturedHostBootstrapScopeSchema>;
export const HostAuthorizationScopeSchema = CapturedHostBootstrapScopeSchema.extend({ workerGeneration: EntityIdSchema });
export type HostAuthorizationScope = z.infer<typeof HostAuthorizationScopeSchema>;
export const HostSessionBootstrapSchema = WorkerBootstrapSchema.extend({ displayPath: DisplayPathSchema, deferred: z.boolean().optional() });
export const HostWorkspaceBootstrapSchema = z.strictObject({ projectId: EntityIdSchema, cwd: PrivatePathSchema, agentDirectory: PrivatePathSchema, agentDirectoryId: EntityIdSchema, env: z.record(z.string(), z.string()).optional(), hostTools: z.record(z.string(), z.boolean()).optional(), ompSettings: z.record(z.string(), JsonValueSchema).optional() });
export const HostWorkspaceRegisteredSchema = z.strictObject({ workspaceId: EntityIdSchema, projectId: EntityIdSchema, agentDirectoryId: EntityIdSchema, authorizationRootId: EntityIdSchema, catalogRevision: CounterSchema });
export const HostSessionRelocationPrepareSchema = z.strictObject({
  transactionId: EntityIdSchema, sourceWorkspaceId: EntityIdSchema,
  destination: HostSessionBootstrapSchema.omit({ sessionFile: true, sessionsDirectory: true }),
});
export type HostSessionRelocationPrepare = z.infer<typeof HostSessionRelocationPrepareSchema>;
export const HostSessionRelocationPreparedSchema = z.strictObject({ transactionId: EntityIdSchema, session: RuntimeSessionSchema });
export const HostSessionRelocationFinalizeSchema = z.strictObject({ transactionId: EntityIdSchema, action: z.enum(['commit', 'rollback']) });
export const HostSessionRelocationFinalizedSchema = z.strictObject({ session: RuntimeSessionSchema });
export const HostSessionRelocationPendingSchema = z.strictObject({
  relocation: z.strictObject({
    transactionId: EntityIdSchema, sourceWorkspaceId: EntityIdSchema, destinationWorkspaceId: EntityIdSchema,
  }).nullable()
});
export const HostApprovalPolicyListRequestSchema = z.strictObject({
  sessionId: EntityIdSchema, workspaceId: EntityIdSchema, forkOf: EntityIdSchema.optional(), forkTicketId: EntityIdSchema.optional(),
});
export const HostSessionForkAckSchema = z.strictObject({
  sessionId: EntityIdSchema, rootSessionId: EntityIdSchema, sessionFile: z.string().min(1),
  sourceSessionId: EntityIdSchema, entryId: EntityIdSchema.nullable(), mode: z.enum(['selected', 'full']),
});
const PERMISSION_MODES = ['ask', 'safety', 'auto'] as const;
const PermissionModeSchema = z.enum(PERMISSION_MODES);
export type PermissionMode = z.infer<typeof PermissionModeSchema>;
export const HostSessionPermissionModeSchema = z.strictObject({ mode: PermissionModeSchema });
export const HostPermissionEvaluateRequestSchema = z.strictObject({
  type: z.literal('permission.evaluate'), requestId: EntityIdSchema,
  sessionId: EntityIdSchema, approval: ApprovalRequestSchema,
});
export type HostPermissionEvaluateRequest = z.infer<typeof HostPermissionEvaluateRequestSchema>;
export const HostPermissionVerdictSchema = z.strictObject({
  type: z.literal('permission.verdict'), requestId: EntityIdSchema,
  verdict: z.enum(['accept', 'hold', 'unavailable']),
});
export const HostPermissionModeLoadRequestSchema = z.strictObject({
  type: z.literal('permission.mode.load'), requestId: EntityIdSchema, sessionId: EntityIdSchema,
  directory: z.string().min(1).optional(),
});
export type HostPermissionModeLoadRequest = z.infer<typeof HostPermissionModeLoadRequestSchema>;
export const HostPermissionModeReplySchema = z.strictObject({
  type: z.literal('permission.mode'), requestId: EntityIdSchema, mode: PermissionModeSchema,
});
export const HostWorkerActionRequestSchema = z.strictObject({ type: z.literal('worker.action.request'), requestId: EntityIdSchema, scope: HostAuthorizationScopeSchema, request: HostActionRequestSchema });
export const HostWorkerActionReplySchema = z.strictObject({ type: z.literal('worker.action.result'), requestId: EntityIdSchema, result: HostActionResultSchema });
export const HostWorkerActionCancelSchema = z.strictObject({ type: z.literal('worker.action.cancel'), requestId: EntityIdSchema });
export * from '../catalogs/private-credentials.ts';
export * from './file-resources-host-protocol.ts';
