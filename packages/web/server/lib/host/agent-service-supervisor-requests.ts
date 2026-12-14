import type { ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import {
  CapturedHostBootstrapScopeSchema,
  HostSessionBootstrapSchema,
  HostSessionForkAckSchema,
  HostSessionRelocationFinalizeSchema,
  HostSessionRelocationPrepareSchema,
  HostWorkspaceBootstrapSchema,
  HostWorkspaceRegisteredSchema,
  WorkerBootstrapSchema,
  type CapturedHostBootstrapScope,
} from '@ohpichamber/agent-service/private-protocol';
import { SECRET_HEADER } from './agent-service-process.js';
import { isString } from '../shared/guards.js';
import type { JsonValue } from '../shared/json-values.js';

interface WorkspaceScopeCaptureEntry {
  scope: {
    projectId: string;
    workspaceId: string;
    cwd: string;
    agentDirectory: string;
    agentDirectoryId: string;
  };
  rootSessionId: string;
}

interface ForkTicket {
  id: string;
  sourceSessionId: string;
  captured: CapturedHostBootstrapScope;
  childId: string | null;
  childScope: CapturedHostBootstrapScope | null;
}

interface BootstrapScopeCapture {
  captured: CapturedHostBootstrapScope;
  prior: CapturedHostBootstrapScope | undefined;
}

const ForkInputSchema = z.looseObject({
  sourceSessionId: z.string(),
});

interface RequestService {
  readonly child: ChildProcess | null;
  readonly lifecycle: number;
  readonly accepting: boolean;
  readonly port: number | null;
  readonly secret: string | null;
}

export const createServiceRequests = (
  service: RequestService,
  assertAdmitted: () => void,
  fetchImpl: typeof fetch,
  pushPermissionMode: (sessionId: string) => Promise<void>,
) => {
  const scopes = new Map<string, CapturedHostBootstrapScope>();
  const forkTickets = new Map<string, ForkTicket[]>();
  const relocationScopes = new Map<string, { prior: CapturedHostBootstrapScope | undefined }>();
  const workspaceScopes = new Map<string, WorkspaceScopeCaptureEntry>();
  const pendingModeSessions = new Set<string>();
  const captureScope = (
    body: {
      rootSessionId: string;
      projectId: string;
      workspaceId: string;
      cwd: string;
      agentDirectory: string;
      agentDirectoryId?: string | undefined;
    },
    allowRebind = false,
  ): BootstrapScopeCapture => {
    const captured = Object.freeze(CapturedHostBootstrapScopeSchema.parse(
      body.agentDirectoryId !== undefined
        ? {
          rootSessionId: body.rootSessionId,
          projectId: body.projectId,
          workspaceId: body.workspaceId,
          cwd: body.cwd,
          agentDirectory: body.agentDirectory,
          agentDirectoryId: body.agentDirectoryId,
        }
        : {
          rootSessionId: body.rootSessionId,
          projectId: body.projectId,
          workspaceId: body.workspaceId,
          cwd: body.cwd,
          agentDirectory: body.agentDirectory,
        },
    ));
    const prior = scopes.get(captured.rootSessionId);
    if (prior && !allowRebind && !isDeepStrictEqual(prior, captured)) throw new Error('Host bootstrap scope cannot change');
    if (prior && !allowRebind) return { captured: prior, prior };
    scopes.set(captured.rootSessionId, captured);
    if (pendingModeSessions.delete(captured.rootSessionId) || allowRebind) {
      void pushPermissionMode(captured.rootSessionId);
    }
    return { captured, prior };
  };

  const request = async (requestPath: string, init: RequestInit = {}): Promise<Response> => {
    assertAdmitted();
    if (!requestPath.startsWith('/')) throw new Error('Agent service request requires an absolute path');
    const requestedChild = service.child;
    const requestedLifecycle = service.lifecycle;
    const method = String(init.method ?? 'GET').toUpperCase();
    let capture: BootstrapScopeCapture | undefined;
    let workspaceCapture: { scope: WorkspaceScopeCaptureEntry['scope']; prior: WorkspaceScopeCaptureEntry | undefined } | undefined;
    let forkTicket: ForkTicket | null = null;
    let relocationAction: 'commit' | 'rollback' | undefined;
    const workspace = /^\/internal\/workspaces\/([^/]+)$/.exec(requestPath);
    const restartWorker = /^\/internal\/workers\/([^/]+)\/restart$/.exec(requestPath);
    const reopenSession = /^\/internal\/sessions\/([^/]+)\/reopen$/.exec(requestPath);
    const forkSession = method === 'POST' ? /^\/internal\/sessions\/([^/]+)\/fork$/.exec(requestPath) : null;
    const relocationPrepare = method === 'POST' ? /^\/internal\/sessions\/([^/]+)\/relocation\/prepare$/.exec(requestPath) : null;
    const relocationFinalize = method === 'POST' ? /^\/internal\/sessions\/([^/]+)\/relocation\/finalize$/.exec(requestPath) : null;
    const rootBootstrap = method === 'POST' && (requestPath === '/internal/sessions' || requestPath === '/internal/workers' || Boolean(restartWorker) || Boolean(reopenSession));
    if (rootBootstrap || (workspace && method === 'POST') || relocationPrepare) {
      if (!isString(init.body)) throw new Error('Invalid Host bootstrap');
      let parsedJson: JsonValue;
      try {
        parsedJson = z.json().parse(JSON.parse(init.body));
      } catch {
        throw new Error('Invalid Host bootstrap');
      }
      if (relocationPrepare) {
        const parsed = HostSessionRelocationPrepareSchema.safeParse(parsedJson);
        if (!parsed.success) throw new Error('Invalid Host bootstrap');
        const sessionId = decodeURIComponent(relocationPrepare[1] ?? '');
        if (parsed.data.destination.rootSessionId !== sessionId) throw new Error('Invalid Host relocation scope');
        const destination = {
          ...parsed.data.destination,
          cwd: await fs.realpath(parsed.data.destination.cwd),
          agentDirectory: await fs.realpath(parsed.data.destination.agentDirectory),
        };
        capture = captureScope(destination, true);
        relocationScopes.set(sessionId, { prior: capture.prior });
        init = { ...init, body: JSON.stringify({ ...parsed.data, destination }) };
      } else if (workspace) {
        const parsed = HostWorkspaceBootstrapSchema.safeParse(parsedJson);
        if (!parsed.success) throw new Error('Invalid Host bootstrap');
        const body = {
          ...parsed.data,
          cwd: await fs.realpath(parsed.data.cwd),
          agentDirectory: await fs.realpath(parsed.data.agentDirectory),
        };
        const workspaceId = decodeURIComponent(workspace[1] ?? '');
        const captured = Object.freeze({
          projectId: body.projectId,
          workspaceId,
          cwd: body.cwd,
          agentDirectory: body.agentDirectory,
          agentDirectoryId: body.agentDirectoryId,
        });
        const prior = workspaceScopes.get(workspaceId);
        if (prior && !isDeepStrictEqual(prior.scope, captured)) throw new Error('Host workspace scope cannot change');
        workspaceCapture = { scope: captured, prior };
        init = { ...init, body: JSON.stringify(body) };
      } else {
        const schema = reopenSession
          ? HostSessionBootstrapSchema.omit({ sessionFile: true })
          : requestPath === '/internal/sessions'
            ? HostSessionBootstrapSchema
            : WorkerBootstrapSchema;
        const parsed = schema.safeParse(parsedJson);
        if (!parsed.success) throw new Error('Invalid Host bootstrap');
        const body = {
          ...parsed.data,
          cwd: await fs.realpath(parsed.data.cwd),
          agentDirectory: await fs.realpath(parsed.data.agentDirectory),
        };
        if (restartWorker && decodeURIComponent(restartWorker[1] ?? '') !== body.rootSessionId) throw new Error('Invalid Host restart scope');
        if (reopenSession && decodeURIComponent(reopenSession[1] ?? '') !== body.rootSessionId) throw new Error('Invalid Host reopen scope');
        if (body.agentDirectoryId === undefined) {
          const registered = workspaceScopes.get(body.workspaceId)?.scope;
          if (registered && registered.projectId === body.projectId && registered.cwd === body.cwd
            && registered.agentDirectory === body.agentDirectory) {
            body.agentDirectoryId = registered.agentDirectoryId;
          }
        }
        capture = captureScope(body);
        init = { ...init, body: JSON.stringify(body) };
      }
    } else if (relocationFinalize) {
      if (!isString(init.body)) throw new Error('Invalid Host relocation finalization');
      const parsed = HostSessionRelocationFinalizeSchema.safeParse(JSON.parse(init.body));
      if (!parsed.success) throw new Error('Invalid Host relocation finalization');
      relocationAction = parsed.data.action;
      if (relocationAction === 'rollback') {
        const sessionId = decodeURIComponent(relocationFinalize[1] ?? '');
        const transition = relocationScopes.get(sessionId);
        if (transition?.prior) scopes.set(sessionId, transition.prior);
      }
    } else if (forkSession) {
      const sourceSessionId = decodeURIComponent(forkSession[1] ?? '');
      const sourceScope = scopes.get(sourceSessionId);
      if (!isString(init.body)) throw new Error('Invalid Host fork request');
      let parsedFork: z.infer<typeof ForkInputSchema>;
      try {
        parsedFork = ForkInputSchema.parse(JSON.parse(init.body));
      } catch {
        throw new Error('Invalid Host fork request');
      }
      if (!sourceScope || parsedFork.sourceSessionId !== sourceSessionId) throw new Error('Fork requires an authorized source session scope');
      forkTicket = { id: crypto.randomUUID(), sourceSessionId, captured: sourceScope, childId: null, childScope: null };
      const tickets = forkTickets.get(sourceSessionId) ?? [];
      tickets.push(forkTicket);
      forkTickets.set(sourceSessionId, tickets);
      init = { ...init, body: JSON.stringify({ ...parsedFork, forkTicketId: forkTicket.id }) };
    }
    const removeForkTicket = (ticket: ForkTicket) => {
      const tickets = forkTickets.get(ticket.sourceSessionId);
      if (!tickets) return;
      const index = tickets.indexOf(ticket);
      if (index >= 0) tickets.splice(index, 1);
      if (!tickets.length) forkTickets.delete(ticket.sourceSessionId);
    };
    const releaseFork = () => {
      const ticket = forkTicket;
      if (!ticket) return;
      removeForkTicket(ticket);
      forkTicket = null;
      if (ticket.childId && scopes.get(ticket.childId) === ticket.childScope) scopes.delete(ticket.childId);
    };
    const settleFork = async (response: Response) => {
      const ticket = forkTicket;
      if (!ticket) return;
      if (!response.ok) { releaseFork(); return; }
      let ack: z.infer<typeof HostSessionForkAckSchema>;
      try {
        ack = HostSessionForkAckSchema.parse(await response.clone().json());
      } catch {
        releaseFork();
        throw new Error('Invalid Host fork admission');
      }
      if (service.child !== requestedChild || service.lifecycle !== requestedLifecycle || !service.accepting
        || ack.sessionId !== ack.rootSessionId || ack.sourceSessionId !== ticket.sourceSessionId
        || (ticket.childId !== null && ticket.childId !== ack.sessionId)) {
        releaseFork();
        throw new Error('Invalid Host fork admission');
      }
      if (!ticket.childId) {
        if (scopes.has(ack.sessionId) || ack.sessionId === ticket.sourceSessionId) { releaseFork(); throw new Error('Invalid Host fork admission'); }
        const childScope = Object.freeze({ ...ticket.captured, rootSessionId: ack.sessionId });
        scopes.set(ack.sessionId, childScope);
        ticket.childId = ack.sessionId;
        ticket.childScope = childScope;
      }
      removeForkTicket(ticket);
      forkTicket = null;
    };
    const rollback = () => {
      if (!capture || scopes.get(capture.captured.rootSessionId) !== capture.captured) return;
      if (capture.prior) scopes.set(capture.captured.rootSessionId, capture.prior);
      else scopes.delete(capture.captured.rootSessionId);
    };
    const headers = new Headers(init.headers ?? {});
    if (service.secret) headers.set(SECRET_HEADER, service.secret);
    try {
      assertAdmitted();
      if (service.child !== requestedChild || service.lifecycle !== requestedLifecycle) throw new Error('Agent service request scope expired');
      const response = await fetchImpl(`http://127.0.0.1:${service.port}${requestPath}`, { ...init, headers });
      if (!response.ok) {
        rollback();
        if (relocationPrepare) relocationScopes.delete(decodeURIComponent(relocationPrepare[1] ?? ''));
      }
      if (forkTicket) await settleFork(response);
      if (response.ok && workspaceCapture) {
        const registered = HostWorkspaceRegisteredSchema.safeParse(await response.clone().json());
        if (!registered.success || registered.data.workspaceId !== workspaceCapture.scope.workspaceId
          || registered.data.projectId !== workspaceCapture.scope.projectId || registered.data.agentDirectoryId !== workspaceCapture.scope.agentDirectoryId
          || (workspaceCapture.prior && registered.data.authorizationRootId !== workspaceCapture.prior.rootSessionId)
          || service.child !== requestedChild || service.lifecycle !== requestedLifecycle || !service.accepting) {
          throw new Error('Invalid Host workspace admission');
        }
        const captured = captureScope({ ...workspaceCapture.scope, rootSessionId: registered.data.authorizationRootId });
        workspaceScopes.set(workspaceCapture.scope.workspaceId, { scope: workspaceCapture.scope, rootSessionId: captured.captured.rootSessionId });
      }
      if (response.ok && relocationFinalize) relocationScopes.delete(decodeURIComponent(relocationFinalize[1] ?? ''));
      if (response.ok && method === 'DELETE') {
        const deleted = /^\/(?:api\/agent\/v1\/sessions|internal\/workers)\/([^/]+)$/.exec(requestPath);
        if (deleted && service.child === requestedChild && service.lifecycle === requestedLifecycle) scopes.delete(decodeURIComponent(deleted[1] ?? ''));
      }
      return response;
    } catch (error) {
      releaseFork();
      rollback();
      if (relocationPrepare) relocationScopes.delete(decodeURIComponent(relocationPrepare[1] ?? ''));
      throw error;
    }
  };

  return { request, scopes, forkTickets, relocationScopes, workspaceScopes, pendingModeSessions };
};
