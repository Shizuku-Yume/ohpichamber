import { randomUUID } from 'node:crypto';
import type { Serializable } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { hostActionTimeoutMs, HostWorkerActionReplySchema, HostWorkerActionRequestSchema, type HostAuthorizationScope, type HostActionRequest, type HostActionResult } from './host-protocol.ts';

const actionUnavailable = (): HostActionResult => ({ ok: false, code: 'SERVICE_UNAVAILABLE', status: 503 });

export class HostWorkerActions {
  private closed = false;
  private readonly actions = new Map<string, { scope: HostAuthorizationScope; resolve: (result: HostActionResult) => void; timer: NodeJS.Timeout | undefined; signal: AbortSignal; abort: () => void }>();
  private current(scope: HostAuthorizationScope): boolean {
    try { return isDeepStrictEqual(this.resolveScope(scope.rootSessionId), scope); } catch { return false; }
  }
  private readonly onMessage = (raw: Serializable): void => {
    const action = HostWorkerActionReplySchema.safeParse(raw);
    if (!action.success) return;
    const pending = this.actions.get(action.data.requestId);
    if (!pending) return;
    this.actions.delete(action.data.requestId); clearTimeout(pending.timer);
    pending.signal.removeEventListener('abort', pending.abort);
    pending.resolve(this.current(pending.scope) && !pending.signal.aborted ? action.data.result : actionUnavailable());
  };
  private readonly onDisconnect = (): void => this.close();
  constructor(private readonly resolveScope: (rootSessionId: string) => HostAuthorizationScope | undefined) {
    process.on('message', this.onMessage); process.once('disconnect', this.onDisconnect);
  }
  readonly invoke = async (rootSessionId: string, request: HostActionRequest, signal: AbortSignal): Promise<HostActionResult> => {
    if (this.closed || !process.send || !process.connected || signal.aborted) return actionUnavailable();
    const message = HostWorkerActionRequestSchema.safeParse({ type: 'worker.action.request', requestId: randomUUID(), scope: this.resolveScope(rootSessionId), request });
    if (!message.success || request.sessionId !== rootSessionId) return { ok: false, code: 'UNAUTHORIZED', status: 403 };
    const { requestId, scope } = message.data;
    const { promise, resolve } = Promise.withResolvers<HostActionResult>();
    const abort = (): void => {
      const pending = this.actions.get(requestId);
      if (!pending) return;
      this.actions.delete(requestId); clearTimeout(pending.timer); signal.removeEventListener('abort', abort);
      this.cancel(requestId); pending.resolve(actionUnavailable());
    };
    const timeoutMs = hostActionTimeoutMs(message.data.request);
    this.actions.set(requestId, { scope, resolve, signal, abort, timer: timeoutMs === undefined ? undefined : setTimeout(abort, timeoutMs) });
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    else process.send(message.data, error => { if (error) abort(); });
    return promise;
  };
  close(): void {
    if (this.closed) return;
    this.closed = true; process.removeListener('message', this.onMessage); process.removeListener('disconnect', this.onDisconnect);
    for (const pending of [...this.actions.values()]) pending.abort();
  }
  private cancel(requestId: string): void {
    if (process.send && process.connected) process.send({ type: 'worker.action.cancel', requestId }, () => { });
  }
}
