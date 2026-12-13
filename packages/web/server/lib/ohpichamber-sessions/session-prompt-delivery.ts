import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { assertRootPromptAdmission } from '../message-queue/prompt-admission.js';
import {
  PromptRequestSchema,
  SteerRequestSchema,
  SteerAckSchema,
  FollowUpRequestSchema,
  FollowUpAckSchema,
  RunSchema,
  EntityIdSchema,
} from '@ohpichamber/agent-contract';
import type {
  FollowUpAck,
  PromptRequest,
  Run,
  SteerAck,
} from '@ohpichamber/agent-contract';
import { OhPiChamberControlError } from '../ohpichamber-control/error.js';
import type { JsonValue } from '../shared/json-values.js';
import { assertWritableScope } from './session-service-types.js';
import type {
  DeliveryIdentity,
  DirectCommandAcknowledgment,
  DirectCommandAdmissionStore,
  HostSessionScope,
  OhPiChamberSessionServiceDependencies,
  PromptAcceptanceCapture,
  PromptAcceptanceReceipt,
  PromptDeliveryCapture,
  DispatchRequestBody,
  ResolvedPromptAttachment,
} from './session-service-types.js';

const SendResponseSchema = z.object({
  run: RunSchema,
  runCreatedAt: z.number().optional(),
});

const DeliverWrapperSchema = z.looseObject({
  sessionId: z.string().optional(),
  request: z.unknown().optional(),
});

const AttachmentErrorSchema = z.object({
  code: z.enum(['PAYLOAD_TOO_LARGE', 'INVALID_REQUEST']),
  message: z.string(),
  statusCode: z.number().int().min(400).max(599).optional(),
});

const COLD_REFUSAL_CODES = new Set<string>(['SESSION_NOT_FOUND', 'SERVICE_UNAVAILABLE', 'SESSION_RESTORE_FAILED']);

const isVerifiedColdRefusal = (cause: unknown): boolean =>
  cause instanceof OhPiChamberControlError
  && cause.refusalVerified === true
  && COLD_REFUSAL_CODES.has(String(cause.code ?? ''))
  && cause.details?.reason !== 'worker_capacity';

export interface SessionPromptDeliveryDependencies {
  resolveAttachments: OhPiChamberSessionServiceDependencies['resolveAttachments'];
  capturePrompt: OhPiChamberSessionServiceDependencies['capturePrompt'];
  beforeDispatch: OhPiChamberSessionServiceDependencies['beforeDispatch'];
  onPromptAccepted: OhPiChamberSessionServiceDependencies['onPromptAccepted'];
  directCommandAdmissionStore: DirectCommandAdmissionStore;
  request: (pathname: string, init?: RequestInit) => Promise<JsonValue | null>;
  scopeFor: (sessionId: string, adopt?: boolean) => Promise<HostSessionScope>;
  reopen: (scope: HostSessionScope) => Promise<void>;
  liveRootSessions: Set<string>;
  rememberLive: (rootSessionId: string) => void;
  forgetLive: (rootSessionId: string) => void;
}

export const createSessionPromptDelivery = (dependencies: SessionPromptDeliveryDependencies) => {
  const {
    resolveAttachments,
    capturePrompt,
    beforeDispatch,
    onPromptAccepted,
    directCommandAdmissionStore,
    request,
    scopeFor,
    reopen,
    liveRootSessions,
    rememberLive,
    forgetLive,
  } = dependencies;

  const prepareDelivery = async (
    scope: HostSessionScope,
    requestBody: PromptRequest,
    identity: DeliveryIdentity,
  ): Promise<PromptDeliveryCapture & { attachments: ResolvedPromptAttachment[] }> => {
    const isRoot = scope.parentSessionId === undefined;
    const captured = await capturePrompt(scope, requestBody);
    const admitted = isRoot ? assertRootPromptAdmission(captured) : captured;
    const capture: PromptDeliveryCapture = { ...identity, request: admitted };
    await beforeDispatch(scope, capture);
    try {
      const attachments = await resolveAttachments(scope, admitted.input.attachments);
      return { ...capture, attachments };
    } catch (error) {
      const parsedError = AttachmentErrorSchema.safeParse(error);
      if (parsedError.success) {
        throw new OhPiChamberControlError(
          parsedError.data.message,
          parsedError.data.statusCode ?? (parsedError.data.code === 'PAYLOAD_TOO_LARGE' ? 413 : 400),
          { code: parsedError.data.code, retryable: false },
        );
      }
      throw error;
    }
  };

  async function deliver(operation: 'send', sessionId: string, payload?: JsonValue | PromptRequest, commandId?: string): Promise<{ run: Run }>;
  async function deliver(operation: 'steer', sessionId: string, payload?: JsonValue, commandId?: string): Promise<SteerAck>;
  async function deliver(operation: 'followUp', sessionId: string, payload?: JsonValue, commandId?: string): Promise<FollowUpAck>;
  async function deliver(
    operation: 'send' | 'steer' | 'followUp',
    sessionId: string,
    payload?: JsonValue | PromptRequest,
    commandId?: string,
  ): Promise<DirectCommandAcknowledgment> {
    const scope = await scopeFor(sessionId);
    assertWritableScope(scope);
    if (scope.checkoutRemoved) {
      throw new OhPiChamberControlError("This chat's worktree was deleted, so it is read-only", 409, {
        code: 'SESSION_READ_ONLY',
        retryable: false,
      });
    }
    const wrapped = DeliverWrapperSchema.safeParse(payload);
    const wrappedSessionId = wrapped.success ? wrapped.data.sessionId : undefined;
    const rawPrompt = operation === 'send'
      ? payload
      : (wrapped.success && wrapped.data.request !== undefined ? wrapped.data.request : payload);
    const parsed = PromptRequestSchema.safeParse(rawPrompt);
    if (!parsed.success || (operation !== 'send' && wrappedSessionId !== undefined && wrappedSessionId !== sessionId)) {
      throw new OhPiChamberControlError('Prompt request is invalid', 400, { code: 'INVALID_REQUEST' });
    }
    const requestBody = operation === 'steer'
      ? SteerRequestSchema.parse({ sessionId, request: parsed.data }).request
      : operation === 'followUp'
        ? FollowUpRequestSchema.parse({ sessionId, request: parsed.data }).request
        : parsed.data;
    const isRoot = scope.parentSessionId === undefined;
    if (isRoot) assertRootPromptAdmission(requestBody);
    if (commandId !== undefined && !EntityIdSchema.safeParse(commandId).success) {
      throw new OhPiChamberControlError('Command key is invalid', 400, { code: 'INVALID_REQUEST' });
    }
    const claim = commandId === undefined
      ? null
      : await directCommandAdmissionStore.claim(scope, commandId, operation, requestBody);
    if (claim?.state === 'accepted') return claim.acknowledgment;
    let deliveryRunId: string;
    let capture: Awaited<ReturnType<typeof prepareDelivery>>;
    try {
      deliveryRunId = randomUUID();
      const deliveryIdentity: DeliveryIdentity = { deliveryRunId };
      if (operation === 'send') deliveryIdentity.runId = deliveryRunId;
      if (commandId !== undefined) deliveryIdentity.commandId = commandId;
      capture = await prepareDelivery(scope, requestBody, deliveryIdentity);
      if (operation === 'send' && !liveRootSessions.has(scope.rootSessionId)) await reopen(scope);
    } catch (error) {
      if (claim && commandId !== undefined) await directCommandAdmissionStore.release(scope, commandId);
      throw error;
    }
    let acknowledgment: DirectCommandAcknowledgment;
    let receipt: PromptAcceptanceReceipt;
    try {
      const pathname = operation === 'send' ? 'runs' : operation === 'steer' ? 'steer' : 'follow-up';
      const body: DispatchRequestBody = operation === 'send'
        ? { type: 'prompt', runId: deliveryRunId, request: capture.request, attachments: capture.attachments }
        : { request: capture.request, attachments: capture.attachments };
      if (commandId !== undefined) body.correlationId = commandId;
      const dispatch = () => request(`/internal/sessions/${encodeURIComponent(sessionId)}/${pathname}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      let response: JsonValue | null;
      try {
        response = await dispatch();
      } catch (error) {
        if (operation !== 'send' || !isVerifiedColdRefusal(error)) throw error;
        await reopen(scope);
        response = await dispatch();
      }
      if (operation === 'send') {
        const parsedResponse = SendResponseSchema.parse(response);
        const run = parsedResponse.run;
        const admissionStamp = parsedResponse.runCreatedAt;
        const replayed = run.runId !== deliveryRunId
          && commandId !== undefined
          && admissionStamp !== undefined
          && run.createdAt < admissionStamp;
        if (run.sessionId !== sessionId || (run.runId !== deliveryRunId && !replayed)) {
          throw new Error('Native run acknowledgement does not match the admitted command');
        }
        acknowledgment = { run };
        receipt = { runId: run.runId, deliveryRunId, run };
        rememberLive(scope.rootSessionId);
      } else if (operation === 'steer') {
        const steerAck = SteerAckSchema.parse(response);
        if (steerAck.sessionId !== sessionId) throw new Error('Native acknowledgement does not match the admitted session');
        acknowledgment = steerAck;
        receipt = { runId: steerAck.runId, deliveryRunId, ack: steerAck };
      } else {
        const followUpAck = FollowUpAckSchema.parse(response);
        if (followUpAck.sessionId !== sessionId) throw new Error('Native acknowledgement does not match the admitted session');
        acknowledgment = followUpAck;
        receipt = { deliveryRunId, followUpId: followUpAck.followUpId, ack: followUpAck };
      }
    } catch (error) {
      if (operation === 'send') forgetLive(scope.rootSessionId);
      if (claim && !(error instanceof OhPiChamberControlError && error.refusalVerified === true)) {
        throw new OhPiChamberControlError('Command acceptance is uncertain; it will not be dispatched again', 409, {
          code: 'COMMAND_IN_FLIGHT',
          retryable: false,
        });
      }
      if (claim && commandId !== undefined) await directCommandAdmissionStore.release(scope, commandId);
      throw error;
    }
    try {
      const acceptedCapture: PromptAcceptanceCapture = { ...capture, receipt };
      if ('runId' in receipt && receipt.runId) acceptedCapture.runId = receipt.runId;
      await onPromptAccepted(scope, acceptedCapture, receipt);
    } catch (error) {
      if (claim) {
        throw new OhPiChamberControlError('Command was accepted but its delivery receipt is incomplete', 409, {
          code: 'COMMAND_IN_FLIGHT',
          retryable: false,
        });
      }
      throw error;
    }
    if (claim && commandId !== undefined) {
      await directCommandAdmissionStore.accept(scope, commandId, claim.claimId, acknowledgment);
    }
    return acknowledgment;
  }

  const send = (sessionId: string, payload: JsonValue | PromptRequest | undefined = {}, commandId?: string): Promise<{ run: Run }> =>
    deliver('send', sessionId, payload, commandId);

  const steer = (sessionId: string, payload: JsonValue | undefined = {}, commandId?: string): Promise<SteerAck> =>
    deliver('steer', sessionId, payload, commandId);

  const followUp = (
    sessionId: string,
    payload: JsonValue | undefined = {},
    commandId?: string,
  ): Promise<FollowUpAck> => deliver('followUp', sessionId, payload, commandId);

  return { send, steer, followUp };
};
