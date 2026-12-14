import type { ChildProcess, Serializable } from 'node:child_process';
import { z } from 'zod';
import {
  HostApprovalPolicyListRequestSchema,
  HostPermissionModeLoadRequestSchema,
  HostPermissionModeReplySchema,
  HostSkillSourceOperationSchema,
  HostSkillSourceRequestSchema,
  HostSkillSourceResultSchema,
  type HostSkillSourceResult,
} from '@ohpichamber/agent-service/private-protocol';
import { resolveHostPermissionMode } from '../permission-auto-accept/host-channel.js';
import type { ApprovalPolicyStore } from './approval-policy-store.js';
import type { AgentServicePhase, AgentServiceSupervisorOptions } from './agent-service-supervisor.js';
import type { createServiceRequests } from './agent-service-supervisor-requests.js';

export const IpcMessageHeaderSchema = z.object({
  type: z.string(),
  requestId: z.string().optional(),
});
const ApprovalPolicyCommitRequestSchema = z.object({
  sessionId: z.string(),
  workspaceId: z.string(),
  scope: z.enum(['session', 'workspace']),
  decision: z.enum(['allow', 'deny']),
  target: z.object({ toolName: z.string(), pattern: z.string() }),
});
const ApprovalPolicyCommitMessageSchema = z.object({
  type: z.literal('approval.policy.commit'),
  requestId: z.string(),
  request: ApprovalPolicyCommitRequestSchema,
});
const ApprovalPolicyListMessageSchema = z.object({
  type: z.literal('approval.policy.list'),
  requestId: z.string(),
  request: HostApprovalPolicyListRequestSchema,
});

interface IpcService {
  readonly child: ChildProcess | null;
  readonly accepting: boolean;
  readonly phase: AgentServicePhase;
  readonly policyStore: ApprovalPolicyStore | null;
}

export const createServiceIpc = (
  service: IpcService,
  { scopes, forkTickets, workspaceScopes, pendingModeSessions }: ReturnType<typeof createServiceRequests>,
  handleSkillSource: AgentServiceSupervisorOptions['handleSkillSource'],
) => {
  const handlePolicyMessage = (launched: ChildProcess, rawMessage: Serializable): void => {
    const header = IpcMessageHeaderSchema.safeParse(rawMessage);
    if (!header.success) return;
    const messageType = header.data.type;
    const send = (value: Serializable) => { if (launched.connected) launched.send(value, () => { }); };
    if (!['approval.policy.commit', 'approval.policy.list', 'permission.mode.load'].includes(messageType)) return;
    if (messageType === 'permission.mode.load') {
      const parsed = HostPermissionModeLoadRequestSchema.safeParse(rawMessage);
      const sendVerdict = (verdict: Serializable) => { if (launched.connected) launched.send(verdict, () => { }); };
      if (!parsed.success) {
        sendVerdict({ type: 'permission.mode', requestId: header.data.requestId, mode: 'ask' });
        return;
      }
      const parsedRequest = parsed.data;
      const sessionId = parsedRequest.sessionId;
      const captured = scopes.get(sessionId);
      const failClosed = () => sendVerdict({ type: 'permission.mode', requestId: parsedRequest.requestId, mode: 'ask' });
      if (!captured || captured.rootSessionId !== sessionId || service.child !== launched) {
        pendingModeSessions.add(sessionId);
        failClosed();
        return;
      }
      void (async () => {
        const reply = { type: 'permission.mode' as const, requestId: parsedRequest.requestId, mode: await resolveHostPermissionMode(sessionId).catch(() => 'ask' as const) };
        if (service.child !== launched) return;
        if (HostPermissionModeReplySchema.safeParse(reply).success) sendVerdict(reply);
      })();
      return;
    }
    try {
      if (service.child !== launched || !service.policyStore) throw new Error('Approval policy store unavailable');
      if (messageType === 'approval.policy.commit') {
        const parsedCommit = ApprovalPolicyCommitMessageSchema.parse(rawMessage);
        const captured = scopes.get(parsedCommit.request.sessionId);
        if (!captured || captured.workspaceId !== parsedCommit.request.workspaceId) {
          throw new Error('Unauthorized approval policy scope');
        }
        const approvalScope = {
          sessionId: captured.rootSessionId,
          rootSessionId: captured.rootSessionId,
          projectId: captured.projectId,
          workspaceId: captured.workspaceId,
        };
        const committed = service.policyStore.commit({
          scope: parsedCommit.request.scope,
          decision: parsedCommit.request.decision,
          target: parsedCommit.request.target,
          ...approvalScope,
        });
        send({ type: 'approval.policy.committed', requestId: parsedCommit.requestId, policyId: committed.policyId, revision: committed.revision });
        return;
      }
      const parsedList = ApprovalPolicyListMessageSchema.parse(rawMessage);
      let captured = scopes.get(parsedList.request.sessionId);
      if (!captured) {
        const listReq = parsedList.request;
        const ticket = listReq.forkOf !== undefined && listReq.forkTicketId !== undefined
          ? forkTickets.get(listReq.forkOf)?.find((candidate) => (
            candidate.id === listReq.forkTicketId
            && candidate.childId === null
            && candidate.captured.workspaceId === listReq.workspaceId
          ))
          : undefined;
        if (ticket && listReq.sessionId !== ticket.sourceSessionId && !scopes.has(listReq.sessionId)) {
          const childScope = Object.freeze({ ...ticket.captured, rootSessionId: listReq.sessionId });
          scopes.set(listReq.sessionId, childScope);
          ticket.childId = listReq.sessionId;
          ticket.childScope = childScope;
          captured = childScope;
        }
      }
      if (!captured || captured.workspaceId !== parsedList.request.workspaceId) {
        throw new Error('Unauthorized approval policy scope');
      }
      const approvalScope = {
        sessionId: captured.rootSessionId,
        rootSessionId: captured.rootSessionId,
        projectId: captured.projectId,
        workspaceId: captured.workspaceId,
      };
      send({ type: 'approval.policy.listed', requestId: parsedList.requestId, policies: service.policyStore.list(approvalScope) });
    } catch {
      send({ type: 'approval.policy.failed', requestId: header.data.requestId, code: 'APPROVAL_POLICY_WRITE_FAILED' });
    }
  };
  const handleSkillSourceMessage = async (launched: ChildProcess, rawMessage: Serializable): Promise<void> => {
    const header = IpcMessageHeaderSchema.safeParse(rawMessage);
    if (!header.success || header.data.type !== 'host.skill-source.request') return;
    const requestId = HostSkillSourceRequestSchema.pick({ requestId: true }).safeParse({ requestId: header.data.requestId });
    if (!requestId.success) return;
    let result: HostSkillSourceResult = { status: 'failed', code: 'SERVICE_UNAVAILABLE' };
    try {
      const parsedRequest = HostSkillSourceRequestSchema.parse(rawMessage);
      const operation = HostSkillSourceOperationSchema.parse(parsedRequest.operation);
      const captured = workspaceScopes.get(operation.workspaceId)?.scope;
      if (service.child !== launched || !service.accepting || service.phase !== 'ready' || !launched.connected
        || !handleSkillSource || !captured
        || captured.projectId !== operation.projectId || captured.workspaceId !== operation.workspaceId
        || captured.agentDirectoryId !== operation.agentDirectoryId) {
        throw new Error('Skill source scope unavailable');
      }
      const handled = HostSkillSourceResultSchema.parse(await handleSkillSource(operation, captured));
      if (service.child === launched && service.accepting && service.phase === 'ready'
        && workspaceScopes.get(operation.workspaceId)?.scope === captured) {
        result = handled;
      }
    } catch { void 0; }
    try {
      if (launched.connected) launched.send({ type: 'host.skill-source.result', requestId: requestId.data.requestId, result }, () => { });
    } catch { void 0; }
  };

  return { handlePolicyMessage, handleSkillSourceMessage };
};
