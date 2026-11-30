import type { Serializable } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import {
  hostActionTimeoutMs,
  CapturedHostBootstrapScopeSchema,
  HostAuthorizationScopeSchema,
  HostWorkerActionRequestSchema,
  HostWorkerActionReplySchema,
  HostWorkerActionCancelSchema,
  HostActionResultSchema,
  type CapturedHostBootstrapScope,
  type HostActionRequest,
  type HostActionResult,
  type HostAuthorizationScope,
} from '@openchamber/agent-service/private-protocol';
import type { JsonValue } from '../shared/json-values.js';

const actionUnavailable: HostActionResult = { ok: false, code: 'SERVICE_UNAVAILABLE', status: 503 };
const actionUnauthorized: HostActionResult = { ok: false, code: 'UNAUTHORIZED', status: 403 };

const RawMessageHeaderSchema = z.object({
  type: z.string().optional(),
  requestId: z.string().optional(),
});

const ActionHttpErrorSchema = z.object({
  status: z.number().int().min(400).max(599),
  code: z.string().optional(),
  message: z.union([z.string(), z.number(), z.boolean()]).optional(),
});

export interface HostActionChild {
  readonly connected: boolean;
  send(
    message: z.infer<typeof HostWorkerActionReplySchema>,
    callback?: (error: Error | null) => void,
  ): boolean | void;
}

export interface HostActionChannelOptions {
  isCurrentChild: (child: HostActionChild) => boolean;
  capturedScope: (rootSessionId: string) => CapturedHostBootstrapScope | undefined;
  readLiveScope: (
    child: HostActionChild,
    rootSessionId: string,
    signal: AbortSignal,
  ) => Promise<HostAuthorizationScope | JsonValue | undefined>;
  invokeHostAction?: ((
    scope: HostAuthorizationScope,
    request: HostActionRequest,
    signal: AbortSignal,
  ) => Promise<HostActionResult>) | undefined;
}
interface ActionFailurePayload {
  ok: false;
  code: string;
  status: number;
  detail?: string;
}

interface PendingChannelHandle {
  child: HostActionChild;
  controller: AbortController;
  timer: ReturnType<typeof setTimeout> | null;
}

export const createHostActionChannel = ({
  isCurrentChild,
  capturedScope,
  readLiveScope,
  invokeHostAction,
}: HostActionChannelOptions) => {
  const pending = new Map<string, PendingChannelHandle>();

  const send = (
    child: HostActionChild,
    requestId: string,
    result: HostActionResult,
  ) => {
    if (!isCurrentChild(child) || !child.connected) return;
    const reply = HostWorkerActionReplySchema.safeParse({ type: 'worker.action.result', requestId, result });
    if (reply.success) child.send(reply.data, () => { });
  };

  const remove = (requestId: string, handle: PendingChannelHandle): boolean => {
    if (pending.get(requestId) !== handle) return false;
    pending.delete(requestId);
    if (handle.timer !== null) clearTimeout(handle.timer);
    handle.controller.abort();
    return true;
  };

  const closeChild = (child: HostActionChild) => {
    for (const [requestId, handle] of pending) {
      if (handle.child === child) remove(requestId, handle);
    }
  };

  const handleMessage = (child: HostActionChild, raw: Serializable | undefined) => {
    const header = RawMessageHeaderSchema.safeParse(raw);
    const messageType = header.success ? header.data.type : undefined;
    const rawRequestId = header.success ? header.data.requestId : undefined;

    if (messageType === 'worker.action.cancel') {
      const message = HostWorkerActionCancelSchema.safeParse(raw);
      if (!message.success) return;
      const handle = pending.get(message.data.requestId);
      if (handle?.child === child) remove(message.data.requestId, handle);
      return;
    }

    if (messageType !== 'worker.action.request') return;

    const parsed = HostWorkerActionRequestSchema.safeParse(raw);
    if (!parsed.success) {
      if (rawRequestId !== undefined) send(child, rawRequestId, actionUnauthorized);
      return;
    }

    const message = parsed.data;
    const requestId = message.requestId;
    if (!isCurrentChild(child) || pending.has(requestId)) {
      send(child, requestId, actionUnauthorized);
      return;
    }

    const captured = capturedScope(message.scope.rootSessionId);
    const requestedInput: z.input<typeof CapturedHostBootstrapScopeSchema> = {
      rootSessionId: message.scope.rootSessionId,
      projectId: message.scope.projectId,
      workspaceId: message.scope.workspaceId,
      cwd: message.scope.cwd,
      agentDirectory: message.scope.agentDirectory,
    };
    if (message.scope.agentDirectoryId !== undefined) requestedInput.agentDirectoryId = message.scope.agentDirectoryId;
    const requested = CapturedHostBootstrapScopeSchema.parse(requestedInput);

    if (
      !captured
      || !isDeepStrictEqual(captured, requested)
      || message.request.sessionId !== captured.rootSessionId
    ) {
      send(child, requestId, actionUnauthorized);
      return;
    }

    if (!invokeHostAction) {
      send(child, requestId, actionUnavailable);
      return;
    }

    const handle: PendingChannelHandle = { child, controller: new AbortController(), timer: null };
    const timeoutMs = hostActionTimeoutMs(message.request);
    if (timeoutMs !== undefined) {
      handle.timer = setTimeout(() => {
        if (remove(requestId, handle)) send(child, requestId, actionUnavailable);
      }, timeoutMs);
    }
    pending.set(requestId, handle);

    const active = () => (
      pending.get(requestId) === handle
      && isCurrentChild(child)
      && child.connected
      && capturedScope(message.scope.rootSessionId) === captured
    );

    const live = async (): Promise<HostAuthorizationScope | null> => {
      if (!active()) return null;
      const scope = HostAuthorizationScopeSchema.safeParse(await readLiveScope(child, message.scope.rootSessionId, handle.controller.signal));
      if (!active() || !scope.success || !isDeepStrictEqual(scope.data, message.scope)) return null;
      return scope.data;
    };

    void (async () => {
      let result: HostActionResult = actionUnauthorized;
      try {
        const liveScope = await live();
        if (liveScope) {
          const trustedScope: HostAuthorizationScope = Object.freeze({
            ...captured,
            workerGeneration: liveScope.workerGeneration,
          });
          const decision = HostActionResultSchema.safeParse(
            await invokeHostAction(trustedScope, message.request, handle.controller.signal),
          );
          result = decision.success && await live() !== null ? decision.data : actionUnavailable;
        }
      } catch (error) {
        let failurePayload: ReturnType<typeof HostActionResultSchema.safeParse> | null = null;
        const parsedError = ActionHttpErrorSchema.safeParse(error);
        if (parsedError.success) {
          const payload: ActionFailurePayload = {
            ok: false,
            code: parsedError.data.code ?? 'INTERNAL_ERROR',
            status: parsedError.data.status,
          };
          if (parsedError.data.message !== undefined && parsedError.data.message !== '') {
            payload.detail = String(parsedError.data.message);
          }
          failurePayload = HostActionResultSchema.safeParse(payload);
        }
        result = failurePayload?.success ? failurePayload.data : actionUnavailable;
      }
      if (active() && remove(requestId, handle)) send(child, requestId, result);
    })();
  };

  return {
    handleMessage,
    closeChild,
    close: () => {
      for (const [requestId, handle] of pending) remove(requestId, handle);
    },
  };
};
