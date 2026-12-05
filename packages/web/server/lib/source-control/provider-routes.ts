import { Readable } from 'node:stream';
import express from 'express';
import { pipeline } from 'node:stream/promises';

import { hasProperties, isString } from '../shared/guards.js';
import { problem, problemCodeForStatus } from '../shared/http-problem.js';
import {
  errorDetail, failureExtras, failureKindText, hasCodePrefix, operationError, problemTitle, providerResponseBody,
  reasonDetails, sendFailureProblem, sendLockProblem, type OperationError,
} from './problem-fields.js';
import { createOAuthFlowRegistry } from './oauth-flow-registry.js';
import { executeProviderMutation, sendProviderMutationError } from './provider-mutations.js';
import { upstreamStatusOf } from './mutation-classification.js';
import { readBranchTip } from './change-id.js';
import { createChangeRequestStatusCache } from './status-cache.js';
import { allowsTopLevelProjects } from './project-path.js';
import { MUTATION_ROUTES } from './mutation-routes.js';
import { isProviderUsername } from './provider-id.js';
import type { SourceControlJson } from 'ohpichamber-sdk';
import type { Query, QueryValue, Request, RequestHandler, Response, Router } from '../shared/http-contracts.js';
import type { ProviderDescriptor, ProviderMutationContext, ProviderReadContext, ReadContextRequest } from './provider-contract.js';
import type { createMutationExecutor } from './mutation-executor.js';
import type { MutationRecord } from './mutation-storage.js';
import type { RegisteredMutationInput, RegisteredProvider, createSourceControlProviders } from './provider-registry.js';
import type { LiveSummariesResult, TrackedItemReaderOptions } from '../tracked-items/contracts.js';
import type { ChangeRequestFileInput, ChangeRequestReadInput } from '../walkthrough/pull-request.js';
import type { SourceRequest } from '../git/network-execution-contracts.js';

type Resources = RegisteredProvider['resources'];
type LiveSummariesInput = Parameters<NonNullable<TrackedItemReaderOptions['readLiveSummaries']>>[0];
type RegisteredMutations = NonNullable<RegisteredProvider['mutations']>;
type ResolvedMutation = Awaited<ReturnType<RegisteredMutations['resolveTarget']>>;
interface MutationNotice { context: ProviderMutationContext; kind: string; input: RegisteredMutationInput }
export interface ProviderRouteOptions {
  providers: ReturnType<typeof createSourceControlProviders>;
  validateReadContext?: ((input: ReadContextRequest) => Promise<ProviderReadContext>) | undefined;
  validateMutationContext?: ((input: SourceControlJson) => Promise<ProviderMutationContext>) | undefined;
  mutationExecutor?: Pick<ReturnType<typeof createMutationExecutor>, 'read' | 'execute'> | undefined;
  onMutationSucceeded?: ((notice: MutationNotice & { record: MutationRecord; replayed: boolean }) => void | Promise<void>) | undefined;
  onMutationStarting?: ((notice: MutationNotice & { target: ResolvedMutation['target'] }) => (() => void) | null | undefined) | undefined;
  oauthFlowRegistry?: ReturnType<typeof createOAuthFlowRegistry> | undefined;
}
type QueryRequest = Pick<Request, 'query'>;
type ProviderHandler = RequestHandler<SourceControlJson | undefined>;
interface BoundReadInput { req: QueryRequest; res: Response; impl: RegisteredProvider; instance: string; directory: string; trustedContext: ProviderReadContext }
interface BoundReadChecks {
  validate?: (req: QueryRequest) => string | { error: string; code: string } | null;
  validateAfterInstance?: (req: QueryRequest) => string | null;
}
interface ListFilter { state: string; people: string; labels?: string[] }
interface ChangeRequestStatus { fetchedAt?: unknown }
const isInteger = (value: unknown): value is number => Number.isInteger(value);
const isReferenceKind = (value: string): value is 'issue' | 'pull' | 'discussion' => ['issue', 'pull', 'discussion'].includes(value);
const hasCapabilityKey = (value: unknown): value is Readonly<Record<string, unknown>> => value != null;
const bodyField = <Body>(body: Body, key: string) => (hasProperties(body) ? body[key] : undefined);

const STATUS_CACHE_TTL_MS = 90_000;
const STATUS_RESOLVE_TIMEOUT_MS = 12_000;

const withTimeout = async <Value>(promise: Promise<Value>, timeoutMs: number, label: string) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(Object.assign(new Error(`${label} timed out after ${timeoutMs}ms`), { code: 'ETIMEDOUT' }));
    }, timeoutMs);
    timer.unref?.();
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
};

function errorStatus<Kind>(kind: Kind) {
  return kind === 'temporarily-unavailable' ? 503 : kind === 'unreachable' ? 502 : 500;
}

function sendAuthStorageError(res: Response, cause: unknown) {
  const answered = sendProviderResponse(res, cause);
  if (answered) return answered;
  const error = operationError(cause);
  if (hasCodePrefix(error, 'SOURCE_CONTROL_LOCK_')) {
    return sendLockProblem(res, error);
  }
  if (error?.code === 'INVALID_SOURCE_CONTROL_AUTH') {
    return problem(res, 500, 'OPERATION_FAILED', errorDetail(error.message), {
      title: 'Host operation failed',
      details: reasonDetails(error.code),
    });
  }
  return null;
}

function sendProviderResponse(res: Response, cause: unknown) {
  const response = operationError(cause)?.sourceControlResponse;
  if (!response) return null;
  const status = response.status !== undefined && response.status >= 400 && response.status <= 599 ? response.status : 500;
  const body = providerResponseBody(response.body) ?? {};
  return problem(res, status, problemCodeForStatus(status), errorDetail(body.error), {
    title: problemTitle(status),
    details: reasonDetails(body.code, failureExtras({ provider: body.provider, status: body.status })),
  });
}

function requestText<Value>(value: Value) {
  return isString(value) ? value.trim() : '';
}

function requestNumber(value: QueryValue | undefined) {
  const number = Number.parseInt(String(value ?? ''), 10);
  return Number.isInteger(number) && number > 0 ? number : null;
}

function requestIssueNumber(value: QueryValue | undefined) {
  const text = requestText(value);
  if (!/^[1-9]\d*$/.test(text)) return null;
  const number = Number(text);
  return Number.isSafeInteger(number) ? number : null;
}

function readLabelFilter(value: QueryValue | undefined) {
  const raw = Array.isArray(value) ? value : value === undefined ? [] : [value];
  const names = raw
    .map((entry) => requestText(entry))
    .filter((entry) => entry.length > 0 && entry.length <= 256);
  return [...new Set(names)].slice(0, 20);
}

function readListFilter(query: Query) {
  const state = requestText(query?.state);
  const people = requestText(query?.people);
  const states = requestText(query?.kind) === 'discussion' ? ['open', 'closed', 'all', 'unanswered'] : ['open', 'closed', 'merged', 'all'];
  const labels = readLabelFilter(query?.label);
  const filter: ListFilter = {
    state: states.includes(state) ? state : 'open',
    people: ['any', 'assigned', 'created', 'reviewRequested'].includes(people) ? people : 'any',
  };
  if (labels.length > 0) filter.labels = labels;
  return filter;
}

const UPLOAD_SECRET_RE = /^[A-Za-z0-9_-]{16,8192}$/;
const UPLOAD_MEDIA_TYPE_RE = /^(?:image\/(?:png|jpeg|gif|webp|avif)|video\/(?:mp4|webm|quicktime))$/;
const UPLOAD_EXTENSION_TYPES = new Map([
  ['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['gif', 'image/gif'], ['webp', 'image/webp'], ['avif', 'image/avif'],
  ['mp4', 'video/mp4'], ['m4v', 'video/mp4'], ['webm', 'video/webm'], ['mov', 'video/quicktime'],
]);

function uploadMediaType(upstreamType: string, filename: string) {
  const [mediaType = ''] = upstreamType.split(';');
  const type = mediaType.trim().toLowerCase();
  if (UPLOAD_MEDIA_TYPE_RE.test(type)) return type;
  if (type && type !== 'application/octet-stream') return null;
  return UPLOAD_EXTENSION_TYPES.get((filename.split('.').at(-1) ?? '').toLowerCase()) ?? null;
}
const UPLOAD_PASSED_HEADERS = ['content-length', 'content-range', 'accept-ranges', 'etag', 'last-modified'];

function readUploadParams(params: Record<string, string>) {
  const secret = requestText(params?.secret);
  const filename = isString(params?.filename) ? params.filename : '';
  const plainName = filename && filename !== '.' && filename !== '..' && !/[/\\]/.test(filename);
  return UPLOAD_SECRET_RE.test(secret) && plainName ? { secret, filename } : null;
}

const isReadContextError = (error: OperationError | undefined) => hasCodePrefix(error, 'SOURCE_CONTROL_BINDING_')
  || hasCodePrefix(error, 'SOURCE_CONTROL_LOCK_')
  || error?.code === 'SOURCE_CONTROL_PROVIDER_UNAVAILABLE'
  || error?.code === 'INVALID_SOURCE_CONTROL_READ_CONTEXT'
  || error?.code === 'INVALID_SOURCE_CONTROL_BINDING';

const sendSourceControlFailure = (res: Response, cause: unknown, fallbackStatus: number, fallbackDetail = '') => {
  const error = operationError(cause);
  const status = error?.status ?? fallbackStatus;
  return problem(res, status, problemCodeForStatus(status), errorDetail(error?.message, fallbackDetail), {
    title: problemTitle(status),
    details: reasonDetails(error?.code, failureExtras({ current: error?.current })),
  });
};

const REVISION_RE = /^[0-9a-f]{40}$/;
const invalidReadContext = (message: string) => Object.assign(new Error(message), {
  code: 'INVALID_SOURCE_CONTROL_READ_CONTEXT', status: 400,
});
const namesRevision = <Value>(value: Value) => value !== undefined && value !== '';
const revisionProblem = <Value>(descriptor: ProviderDescriptor | null, value: Value) => {
  if (!namesRevision(value)) return null;
  if (!descriptor?.capabilities.revisions) return 'This source control provider does not keep change request revisions';
  return isString(value) && REVISION_RE.test(value.trim().toLowerCase()) ? null : 'revision must be a full commit SHA';
};
const readRevision = <Value>(descriptor: ProviderDescriptor | null, value: Value) => {
  const problem = revisionProblem(descriptor, value);
  if (problem) throw invalidReadContext(problem);
  return namesRevision(value) && isString(value) ? value.trim().toLowerCase() : undefined;
};
const withRevision = <Input>(input: Input, revision: string | undefined) => (revision === undefined ? input : { ...input, revision });

const unsupportedCapability = (res: Response) => problem(res, 501, 'NOT_IMPLEMENTED',
  'This source control provider does not support this operation', {
  title: 'Host operation failed',
  details: { reason: 'SOURCE_CONTROL_CAPABILITY_UNSUPPORTED' },
});
const enabled = (capabilities: ProviderDescriptor['capabilities'], capability: string) => capability.split('.')
  .reduce<unknown>((value, key) => (hasCapabilityKey(value) ? value[key] : undefined), capabilities);

export function registerProviderRoutes(app: Router, {
  providers,
  validateReadContext,
  validateMutationContext,
  mutationExecutor,
  onMutationSucceeded = async () => { },
  onMutationStarting = () => null,
  oauthFlowRegistry = createOAuthFlowRegistry(),
}: ProviderRouteOptions) {
  type StatusCache = ReturnType<typeof createChangeRequestStatusCache<ChangeRequestStatus>>;
  const statusCaches = new Map<string, StatusCache>();
  const statusCacheFor = (id: string) => {
    let cache = statusCaches.get(id);
    if (!cache) {
      cache = createChangeRequestStatusCache<ChangeRequestStatus>({ ttlMs: STATUS_CACHE_TTL_MS });
      statusCaches.set(id, cache);
    }
    return cache;
  };
  providers.events.subscribe({
    invalidated: ({ provider, instance, accountId }) => {
      statusCaches.get(provider)?.invalidate({ instance, accountId });
    },
  });

  const unavailableProvider = () => Object.assign(new Error('Source control provider is unavailable'), {
    code: 'SOURCE_CONTROL_PROVIDER_UNAVAILABLE', status: 404,
  });
  const loadImplementation = async (id: string) => {
    const impl = await providers.implementation(id);
    if (!impl) throw unavailableProvider();
    return impl;
  };

  for (const descriptor of providers.list()) registerProvider(descriptor);

  const extensionRouters = new Map<string, Router>();
  const EXTENSION_PATH = /^\/api\/source-control\/(ext-[a-z0-9-]+)(?:\/|$)/;
  const mountExtension = (descriptor: ProviderDescriptor) => {
    const router = express.Router();
    statusCaches.delete(descriptor.id);
    registerProvider(descriptor, router);
    extensionRouters.set(descriptor.id, router);
  };
  const unmountExtension = (id: string) => {
    extensionRouters.delete(id);
    statusCaches.delete(id);
  };
  const extensionDispatcher: RequestHandler = (req, res, next) => {
    const match = EXTENSION_PATH.exec(req.path);
    const router = match?.[1] === undefined ? null : extensionRouters.get(match[1]);
    if (!router) return next();
    return router(req, res, next);
  };

  function registerProvider(descriptor: ProviderDescriptor, target: Router = app) {
    const { id, label } = descriptor;
    const base = `/api/source-control/${id}`;
    const statusCache = statusCacheFor(id);
    const requestInstance = (req: QueryRequest) => descriptor.instance.normalize(
      (isString(req.query?.instance) ? req.query.instance.trim() : '') || (descriptor.instances?.legacyFlow?.instance ?? ''),
    );

    const aliases = descriptor.routeAliases ?? null;
    const extraNames = (suffix: string) => Object.entries(aliases?.extraAuthAliases ?? {})
      .filter(([, canonical]) => canonical === suffix).map(([alias]) => alias);
    const authPaths = (suffix: string) => {
      const paths = [suffix, ...extraNames(suffix)]
        .flatMap((name) => [...(aliases?.authAliasPrefix ? [`${aliases.authAliasPrefix}${name}`] : []), `${base}${name}`]);
      const [only] = paths;
      return paths.length === 1 && only !== undefined ? only : paths;
    };
    if (aliases?.authAliasPrefix) {
      const retired: ProviderHandler = (_req, res) => problem(res, 410, 'OPERATION_FAILED', `Legacy ${label} repository API is retired`, {
        details: { reason: 'SOURCE_CONTROL_CONTEXT_REQUIRED' },
      });
      for (const suffix of aliases.retiredGet) target.get(`${aliases.authAliasPrefix}${suffix}`, retired);
      for (const suffix of aliases.retiredPost) target.post(`${aliases.authAliasPrefix}${suffix}`, retired);
    }

    const route = (method: 'get' | 'post', suffix: string, capability: string | null, handler: ProviderHandler, path: string | string[] = `${base}${suffix}`) => {
      if (capability && !enabled(descriptor.capabilities, capability)) {
        target[method](path, (_req, res) => unsupportedCapability(res));
        return;
      }
      target[method](path, handler);
    };

    const topLevelProjects = allowsTopLevelProjects(descriptor);
    const requestedProject = (req: QueryRequest) => {
      const owner = requestText(req.query?.owner);
      const name = requestText(req.query?.repo);
      if (name && (owner || topLevelProjects)) return { state: 'project', project: { owner, name } };
      return { state: owner || name ? 'incomplete' : 'none' };
    };
    const namesProject = (req: QueryRequest) => requestedProject(req).state === 'project';
    const optionalProject = (req: QueryRequest) => requestedProject(req).project;
    const projectSelectorProblem = (req: QueryRequest) => requestedProject(req).state === 'incomplete';

    const invalidateAccount = async (impl: RegisteredProvider, identity: NonNullable<OperationError['sourceControlIdentity']>, persisted: boolean) => {
      statusCache.invalidate({ instance: identity.instance, accountId: identity.accountId });
      return impl.auth.invalidateAccount({ instance: identity.instance, accountId: identity.accountId, persisted });
    };

    const invalidateRefusedAccount = async (res: Response, impl: RegisteredProvider, cause: unknown) => {
      const error = operationError(cause);
      if (upstreamStatusOf(error) !== 401 || error?.sourceControlAccountUnavailable) return null;
      const identity = error?.sourceControlIdentity;
      if (!identity?.accountId) return null;
      try {
        await invalidateAccount(impl, identity, Boolean(error?.sourceControlPersistedAccount));
        return null;
      } catch (thrown) {
        const failure = operationError(thrown);
        if (hasCodePrefix(failure, 'SOURCE_CONTROL_LOCK_')) {
          return sendLockProblem(res, failure);
        }
        throw thrown;
      }
    };

    const sendResourceError = async (res: Response, impl: RegisteredProvider, cause: unknown) => {
      const error = operationError(cause);
      const upstreamStatus = upstreamStatusOf(error);
      const lockFailure = await invalidateRefusedAccount(res, impl, error);
      if (lockFailure) return lockFailure;
      const status = isInteger(upstreamStatus) && upstreamStatus >= 400 && upstreamStatus < 600
        ? upstreamStatus
        : errorStatus(impl.classifyFailure(cause));
      return sendFailureProblem(res, cause, status, `${label} resource request failed`);
    };

    const isTransientFailure = (impl: RegisteredProvider, cause: unknown) => {
      const upstreamStatus = upstreamStatusOf(cause);
      if (upstreamStatus === 429 || (isInteger(upstreamStatus) && upstreamStatus >= 500)) return true;
      if (Number.isInteger(upstreamStatus)) return false;
      const kind = impl.classifyFailure(cause);
      return kind === 'unreachable' || kind === 'temporarily-unavailable';
    };

    const readContextOf = async (req: QueryRequest, instance: string, directory: string) => {
      const context = await validateReadContext?.({
        directory,
        repositoryId: req.query?.repositoryId,
        provider: id,
        instance,
        accountId: req.query?.accountId,
        bindingRevision: Number(req.query?.bindingRevision),
        primaryRemote: req.query?.primaryRemote,
      });
      return context && req.query?.linked === '1' ? { ...context, linked: true } : context;
    };

    const boundRead = (capability: string, suffix: string, read: (input: BoundReadInput) => Promise<Response>, { validate, validateAfterInstance }: BoundReadChecks = {}) => {
      route('get', suffix, capability, async (req, res) => {
        let impl;
        try {
          impl = await loadImplementation(id);
          const early = validate?.(req);
          if (early) {
            return problem(res, 400, 'INVALID_REQUEST', isString(early) ? early : early.error, {
              details: isString(early) ? undefined : reasonDetails(early.code),
            });
          }
          const instance = requestInstance(req);
          const late = validateAfterInstance?.(req);
          if (late) return problem(res, 400, 'INVALID_REQUEST', late);
          const directory = requestText(req.query?.directory);
          const trustedContext = await readContextOf(req, instance, directory);
          if (!trustedContext) return problem(res, 501, 'NOT_IMPLEMENTED', 'Bound source control status is unavailable', { title: 'Host operation failed' });
          return await read({ req, res, impl, instance, directory, trustedContext });
        } catch (error) {
          if (isReadContextError(operationError(error))) return sendSourceControlFailure(res, error, 400);
          if (!impl) return sendSourceControlFailure(res, error, 500);
          return sendProviderResponse(res, error) ?? sendResourceError(res, impl, error);
        }
      });
    };
    const sessionFor = (impl: RegisteredProvider, instance: string, accountId: string) => impl.auth.resolveAccount({ instance, accountId });
    const failureKind = (impl: RegisteredProvider | undefined, cause: unknown) => failureKindText(impl ? impl.classifyFailure(cause) : 'provider-error') ?? 'provider-error';
    const requireResource = <Method extends keyof Resources>(impl: RegisteredProvider, method: Method) => {
      const resource = impl.resources?.[method];
      if (!(resource instanceof Function)) {
        throw Object.assign(new Error('This source control provider does not support this operation'), {
          code: 'SOURCE_CONTROL_CAPABILITY_UNSUPPORTED', status: 501,
        });
      }
      return resource;
    };

    target.get(`${base}/capabilities`, async (req, res) => {
      let impl;
      try {
        impl = await loadImplementation(id);
        const instance = requestInstance(req);
        const dynamic = await impl.auth.capabilities({ instance });
        const { capabilities } = descriptor;
        const published = {
          identity: { provider: id, instance },
          ...dynamic,
          multipleAccounts: capabilities.multipleAccounts,
          projects: capabilities.projects,
          issues: capabilities.issues,
          changeRequests: capabilities.changeRequests,
          draftChangeRequests: capabilities.draftChangeRequests,
          mergeChangeRequests: Boolean(capabilities.merge),
          mergeMethods: capabilities.merge ? [...capabilities.merge.methods] : [],
          ci: capabilities.ci,
        };
        return res.json(capabilities.draftConversion ? { ...published, draftConversion: true } : published);
      } catch (error) {
        const kind = failureKind(impl, error);
        return sendFailureProblem(res, error, errorStatus(kind), `Failed to probe ${label}`, { status: kind });
      }
    });

    target.get(authPaths('/auth/status'), async (req, res) => {
      try {
        const impl = await loadImplementation(id);
        return res.json(await impl.auth.status({ instance: requestInstance(req) }));
      } catch (cause) {
        const lockResponse = sendAuthStorageError(res, cause);
        if (lockResponse) return lockResponse;
        const error = operationError(cause);
        if (error?.sourceControlAuthUnknown) {
          return sendFailureProblem(res, cause, errorStatus(error.kind), '');
        }
        if (error?.kind === 'unreachable' || error?.kind === 'temporarily-unavailable') {
          let instance;
          try {
            instance = requestInstance(req);
          } catch {
            return problem(res, 400, 'INVALID_REQUEST', `Invalid ${label} instance URL`);
          }
          return res.json({ provider: id, instance, status: error.kind, connected: false, message: error.message });
        }
        return sendFailureProblem(res, cause, 400, `Failed to get ${label} auth status`);
      }
    });

    target.get(authPaths('/auth/accounts'), async (req, res) => {
      try {
        const impl = await loadImplementation(id);
        const instance = requestInstance(req);
        return res.json({ provider: id, instance, accounts: await impl.auth.accounts({ instance }) });
      } catch (error) {
        const lockResponse = sendAuthStorageError(res, error);
        if (lockResponse) return lockResponse;
        return sendFailureProblem(res, error, 400, `Failed to list ${label} accounts`);
      }
    });

    const deviceFlow = descriptor.authMethods.device;
    route('post', '/auth/start', null, async (req, res) => {
      res.set('Cache-Control', 'no-store');
      let impl;
      try {
        impl = await loadImplementation(id);
        if (!deviceFlow || !(impl.auth.startDeviceFlow instanceof Function)) return unsupportedCapability(res);
        const instance = requestInstance(req);
        const { flow, result } = await impl.auth.startDeviceFlow({ instance });
        const { flowId } = oauthFlowRegistry.register({
          provider: id, instance, deviceCode: flow.deviceCode, clientId: flow.clientId, expiresIn: flow.expiresIn,
        });
        return res.json({ flowId, ...result });
      } catch (error) {
        const answered = sendProviderResponse(res, error);
        if (answered) return answered;
        const kind = failureKind(impl, error);
        return sendFailureProblem(res, error, errorStatus(kind), `Failed to start ${label} device flow`, { status: kind });
      }
    }, authPaths('/auth/start'));

    route('post', '/auth/complete', null, async (req, res) => {
      res.set('Cache-Control', 'no-store');
      let flowId = '';
      let acquired = false;
      let impl;
      try {
        impl = await loadImplementation(id);
        if (!deviceFlow || !(impl.auth.completeDeviceFlow instanceof Function)) return unsupportedCapability(res);
        const instance = requestInstance(req);
        const requestedFlowId = bodyField(req.body, 'flowId');
        flowId = isString(requestedFlowId) ? requestedFlowId.trim() : '';
        if (!flowId) return problem(res, 400, 'INVALID_REQUEST', 'flowId is required');
        let flow;
        try {
          flow = oauthFlowRegistry.acquire({ flowId, provider: id, instance });
          acquired = true;
        } catch (cause) {
          const error = operationError(cause);
          if (error?.code === 'SOURCE_CONTROL_OAUTH_FLOW_BUSY') return problem(res, 409, 'CONFLICT', 'OAuth flow is busy', { details: reasonDetails(error.code) });
          if (error?.code === 'SOURCE_CONTROL_OAUTH_FLOW_UNAVAILABLE') return problem(res, 410, 'OPERATION_FAILED', 'OAuth flow is unavailable', { details: reasonDetails(error.code) });
          throw cause;
        }
        const outcome = await impl.auth.completeDeviceFlow({ instance, deviceCode: flow.deviceCode, clientId: flow.clientId }, {
          consume: () => {
            oauthFlowRegistry.consume(flowId);
            acquired = false;
          },
        });
        if (outcome.pending) {
          oauthFlowRegistry.release(flowId);
          acquired = false;
        }
        return res.json(outcome.body);
      } catch (error) {
        if (acquired) oauthFlowRegistry.release(flowId);
        const lockResponse = sendAuthStorageError(res, error);
        if (lockResponse) return lockResponse;
        const kind = failureKind(impl, error);
        return sendFailureProblem(res, error, errorStatus(kind), `Failed to complete ${label} device flow`, { status: kind });
      }
    }, authPaths('/auth/complete'));

    const takesUsername = descriptor.settings.some((field) => field.type === 'username');
    target.post(authPaths('/auth/token'), async (req, res) => {
      let impl;
      try {
        impl = await loadImplementation(id);
        if (!descriptor.authMethods.pat) return unsupportedCapability(res);
        let instance;
        try {
          instance = requestInstance(req);
        } catch (error) {
          return sendFailureProblem(res, error, 400, '');
        }
        const requestedToken = bodyField(req.body, 'token');
        const token = isString(requestedToken) ? requestedToken.trim() : '';
        if (!token) return problem(res, 400, 'INVALID_REQUEST', 'token is required');
        if (!takesUsername) return res.json(await impl.auth.connectToken({ instance, token }));
        const requestedUsername = bodyField(req.body, 'username');
        const username = isString(requestedUsername) ? requestedUsername.trim() : '';
        if (!isProviderUsername(username)) {
          return problem(res, 400, 'INVALID_REQUEST', 'username is required');
        }
        return res.json(await impl.auth.connectToken({ instance, token, username }));
      } catch (cause) {
        const lockResponse = sendAuthStorageError(res, cause);
        if (lockResponse) return lockResponse;
        const error = operationError(cause);
        if (error?.kind === 'invalid-token') {
          return problem(res, 401, 'UNAUTHORIZED', errorDetail(error?.message, `${label} token is invalid`), { details: { reason: 'INVALID_TOKEN' } });
        }
        const kind = failureKind(impl, cause);
        return sendFailureProblem(res, cause, errorStatus(kind), `Failed to verify ${label} token`, { status: kind });
      }
    });

    const takesSshUrl = descriptor.settings.some((field) => field.key === 'sshUrl');
    target.post(authPaths('/auth/ssh-url'), async (req, res) => {
      let impl;
      try {
        impl = await loadImplementation(id);
        if (!takesSshUrl || !(impl.auth.setSshUrl instanceof Function)) return unsupportedCapability(res);
        let instance;
        try { instance = requestInstance(req); }
        catch (error) { return sendFailureProblem(res, error, 400, ''); }
        const value = bodyField(req.body, 'sshUrl');
        if (value !== undefined && value !== null && !isString(value)) {
          return problem(res, 400, 'INVALID_REQUEST', 'sshUrl must be a string');
        }
        return res.json(await impl.auth.setSshUrl({ instance, sshUrl: isString(value) ? value : null }));
      } catch (error) {
        const lockResponse = sendAuthStorageError(res, error);
        if (lockResponse) return lockResponse;
        const answered = sendProviderResponse(res, error);
        if (answered) return answered;
        const kind = failureKind(impl, error);
        return sendFailureProblem(res, error, errorStatus(kind), `Failed to save ${label} SSH URL`, { status: kind });
      }
    });

    target.post(authPaths('/auth/activate'), async (req, res) => {
      try {
        const impl = await loadImplementation(id);
        const instance = requestInstance(req);
        const requestedAccountId = bodyField(req.body, 'accountId');
        const accountId = isString(requestedAccountId) ? requestedAccountId : '';
        return res.json(await impl.auth.activate({ instance, accountId }));
      } catch (error) {
        const lockResponse = sendAuthStorageError(res, error);
        if (lockResponse) return lockResponse;
        return sendFailureProblem(res, error, 400, `Failed to activate ${label} account`);
      }
    });

    target.post(authPaths('/auth/cli'), async (req, res) => {
      try {
        const impl = await loadImplementation(id);
        if (!descriptor.authMethods.cli || !(impl.auth.setCliDisabled instanceof Function)) return unsupportedCapability(res);
        const instance = requestInstance(req);
        return res.json(await impl.auth.setCliDisabled({ instance, disabled: Boolean(bodyField(req.body, 'disabled')) }));
      } catch (error) {
        const lockResponse = sendAuthStorageError(res, error);
        if (lockResponse) return lockResponse;
        const tool = descriptor.authMethods.cli ? descriptor.authMethods.cli.tool : label;
        return sendFailureProblem(res, error, 400, `Failed to inspect ${tool} authentication`);
      }
    });

    target.delete(authPaths('/auth'), async (req, res) => {
      try {
        const impl = await loadImplementation(id);
        const instance = requestInstance(req);
        const requested = req.query?.accountId ?? bodyField(req.body, 'accountId');
        const accountId = requestText(requested);
        if (!accountId || requested !== accountId) return problem(res, 400, 'INVALID_REQUEST', 'accountId is required');
        return res.json(await impl.auth.remove({ instance, accountId }));
      } catch (error) {
        const lockResponse = sendAuthStorageError(res, error);
        if (lockResponse) return lockResponse;
        return sendFailureProblem(res, error, 400, `Failed to disconnect ${label}`);
      }
    });

    boundRead('changeRequests', '/pr/status', async ({ req, res, impl, instance, directory, trustedContext }) => {
      const branch = requestText(req.query?.branch);
      const force = req.query?.force === 'true' || req.query?.force === '1';
      const remote = trustedContext.primaryRemote;
      const session = await sessionFor(impl, instance, trustedContext.accountId);
      const cacheContext = {
        instance, accountId: session.accountId, credentialRevision: session.credentialRevision,
        repositoryId: trustedContext.repositoryId, bindingRevision: trustedContext.bindingRevision,
        directory, branch, remote,
        localTip: descriptor.capabilities.createVia === 'push' ? await readBranchTip(directory, branch) : null,
      };
      if (!force) {
        const fresh = statusCache.fresh(cacheContext);
        if (fresh) return res.json(fresh);
      }
      const started = statusCache.begin();
      try {
        const status = await withTimeout(
          impl.resources.changeRequestStatus({ session, context: trustedContext, directory, branch, remote, force }),
          STATUS_RESOLVE_TIMEOUT_MS,
          `${label} change request status`,
        );
        return res.json(statusCache.store(cacheContext, status, started));
      } catch (error) {
        if (isTransientFailure(impl, error)) {
          const last = statusCache.last(cacheContext);
          if (last) return res.json(last);
          return sendFailureProblem(res, error, 503, `${label} is temporarily unavailable`);
        }
        throw error;
      }
    }, {
      validateAfterInstance: (req) => (!requestText(req.query?.directory) || !requestText(req.query?.branch)
        ? 'directory and branch are required' : null),
    });

    const mutationExecution = {
      id, label, validateMutationContext, mutationExecutor, sessionFor,
      invalidateMutationStatus: (context: ProviderMutationContext) => {
        statusCache.invalidate({ instance: context.instance, accountId: context.accountId, repositoryId: context.repositoryId });
      },
      onMutationStarting, onMutationSucceeded,
    };
    const mutationErrors = { label, invalidateRefusedAccount, sendResourceError, sendSourceControlFailure };
    for (const [suffix, capability] of MUTATION_ROUTES) {
      route('post', suffix, capability, async (req, res) => {
        let impl;
        try {
          impl = await loadImplementation(id);
          if (!impl.mutations?.routes?.includes(suffix)) return unsupportedCapability(res);
          return res.json(await executeProviderMutation(impl, impl.mutations, suffix, req.body ?? {}, mutationExecution));
        } catch (error) {
          return sendProviderMutationError(res, impl, error, mutationErrors);
        }
      });
    }

    for (const [suffix, capability, method] of [
      ['/references/labels', 'labels', 'listLabels'],
      ['/references/reviewers', 'reviewers', 'listReviewerCandidates'],
    ] as const) {
      boundRead(capability, suffix, async ({ req, res, impl, instance, directory, trustedContext }) => {
        const read = requireResource(impl, method);
        const session = await sessionFor(impl, instance, trustedContext.accountId);
        const project = optionalProject(req);
        if (!project) return problem(res, 400, 'INVALID_REQUEST', 'a complete project selector is required');
        const role = capability === 'reviewers' ? requestText(req.query?.role) : '';
        const params = { session, directory, project, context: trustedContext, remote: trustedContext.primaryRemote };
        return res.json({ connected: true, items: await read(role === 'assignee' || role === 'reviewer' ? { ...params, role } : params) });
      }, {
        validate: (req) => (!namesProject(req) ? 'a complete project selector is required'
          : capability === 'reviewers' && !['', 'assignee', 'reviewer'].includes(requestText(req.query?.role)) ? 'role must be assignee or reviewer' : null),
      });
    }

    const discussions = descriptor.capabilities.discussions === true;
    boundRead('referencePicker', '/references', async ({ req, res, impl, instance, directory, trustedContext }) => {
      const kind = requestText(req.query?.kind);
      if (!isReferenceKind(kind)) return problem(res, 400, 'INVALID_REQUEST', 'directory and kind (issue, pull or discussion) are required');
      if (kind === 'discussion' && !discussions) return unsupportedCapability(res);
      const read = requireResource(impl, 'references');
      const session = await sessionFor(impl, instance, trustedContext.accountId);
      return res.json(await read({
        session, directory, context: trustedContext, remote: trustedContext.primaryRemote,
        kind,
        ...readListFilter(req.query),
        query: requestText(req.query?.query),
        cursor: requestText(req.query?.cursor) || null,
      }));
    }, {
      validate: (req) => (!requestText(req.query?.directory) || !isReferenceKind(requestText(req.query?.kind))
        ? 'directory and kind (issue, pull or discussion) are required' : null),
    });

    route('post', '/references/across', 'referencePicker', async (req, res) => {
      let impl;
      try {
        impl = await loadImplementation(id);
        const read = requireResource(impl, 'referencesAcross');
        if (!(validateReadContext instanceof Function)) return problem(res, 501, 'NOT_IMPLEMENTED', 'Bound source control read is unavailable', { title: 'Host operation failed' });
        return res.json(await read({
          body: req.body ?? {},
          validateReadContext: (context) => validateReadContext({ ...context, provider: id }),
        }));
      } catch (error) {
        return sendProviderResponse(res, error) ?? sendSourceControlFailure(res, error, 500, `${label} references request failed`);
      }
    });

    boundRead('referencePicker', '/references/detail', async ({ req, res, impl, instance, directory, trustedContext }) => {
      const kind = requestText(req.query?.kind) === 'discussion' ? 'discussion' : 'item';
      if (kind === 'discussion' && !discussions) return unsupportedCapability(res);
      const read = requireResource(impl, 'referenceDetail');
      const session = await sessionFor(impl, instance, trustedContext.accountId);
      const project = optionalProject(req);
      const number = requestIssueNumber(req.query?.number);
      if (!project || !number) return problem(res, 400, 'INVALID_REQUEST', 'directory, owner, repo and number are required');
      return res.json(await read({
        session, directory, context: trustedContext, remote: trustedContext.primaryRemote,
        project,
        number,
        host: requestText(req.query?.host),
        kind, includeReferences: req.query?.references === '1',
      }));
    }, {
      validate: (req) => (!requestText(req.query?.directory) || !namesProject(req)
        || !requestIssueNumber(req.query?.number) ? 'directory, owner, repo and number are required' : null),
    });

    boundRead('reviewDrafts', '/pr/review/state', async ({ req, res, impl, directory, instance, trustedContext }) => {
      const read = requireResource(impl, 'reviewState');
      const session = await sessionFor(impl, instance, trustedContext.accountId);
      const project = optionalProject(req);
      const number = requestIssueNumber(req.query?.number);
      if (!project || !number) return problem(res, 400, 'INVALID_REQUEST', 'directory, owner, repo and number are required');
      return res.json(await read({
        session, directory, context: trustedContext, remote: trustedContext.primaryRemote,
        project,
        number,
      }));
    }, {
      validate: (req) => (!requestText(req.query?.directory) || !namesProject(req)
        || !requestIssueNumber(req.query?.number) ? 'directory, owner, repo and number are required' : null),
    });

    boundRead('referencePicker', '/references/status', async ({ req, res, impl, directory, trustedContext }) => {
      const read = requireResource(impl, 'referenceStatuses');
      return res.json(await read({
        directory, context: trustedContext, remote: trustedContext.primaryRemote, pulls: requestText(req.query?.pulls),
      }));
    }, {
      validate: (req) => (!requestText(req.query?.directory) || !requestText(req.query?.pulls)
        ? 'directory and pulls (owner/repo#number, comma separated) are required' : null),
    });

    route('get', '/uploads/:secret/:filename', 'uploads', async (req, res) => {
      const abort = new AbortController();
      res.on('close', () => abort.abort());
      let impl;
      try {
        impl = await loadImplementation(id);
        const project = optionalProject(req);
        const upload = readUploadParams(req.params);
        if (!project || !upload) return problem(res, 400, 'INVALID_REQUEST', 'a project selector and an upload path are required');
        const instance = requestInstance(req);
        const directory = requestText(req.query?.directory);
        const trustedContext = await readContextOf(req, instance, directory);
        if (!trustedContext) return problem(res, 501, 'NOT_IMPLEMENTED', 'Bound source control status is unavailable', { title: 'Host operation failed' });
        const readUpload = requireResource(impl, 'readUpload');
        const session = await sessionFor(impl, instance, trustedContext.accountId);
        const upstream = await readUpload({
          session, directory, project, context: trustedContext, remote: trustedContext.primaryRemote,
          ...upload,
          range: requestText(req.get('range')) || undefined,
          signal: abort.signal,
        });
        const type = uploadMediaType(upstream.headers.get('content-type') || '', upload.filename);
        if (!upstream.ok || !upstream.body || !type) {
          await upstream.body?.cancel().catch(() => { });
          return res.status(upstream.ok ? 415 : upstream.status === 416 ? 416 : 404).end();
        }
        res.status(upstream.status);
        res.setHeader('Content-Type', type);
        for (const header of UPLOAD_PASSED_HEADERS) {
          const value = upstream.headers.get(header);
          if (value) res.setHeader(header, value);
        }
        res.setHeader('Cache-Control', 'private, max-age=3600');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox");
        await pipeline(Readable.fromWeb(upstream.body), res);
      } catch (error) {
        if (abort.signal.aborted) return undefined;
        if (res.headersSent) return res.destroy();
        if (isReadContextError(operationError(error))) return sendSourceControlFailure(res, error, 400);
        if (!impl) return sendSourceControlFailure(res, error, 500);
        return sendResourceError(res, impl, error);
      }
      return undefined;
    });

    boundRead('changeRequests', '/pulls/list', async ({ req, res, impl, instance, directory, trustedContext }) => {
      const session = await sessionFor(impl, instance, trustedContext.accountId);
      return res.json(await impl.resources.listChangeRequests({
        session,
        directory,
        page: requestNumber(req.query?.page) ?? 1,
        query: requestText(req.query?.query) || undefined,
        ...readListFilter(req.query),
        context: trustedContext, remote: trustedContext.primaryRemote,
      }));
    });

    boundRead('changeRequests', '/pulls/context', async ({ req, res, impl, instance, directory, trustedContext }) => {
      const number = requestNumber(req.query?.number);
      if (!number) return problem(res, 400, 'INVALID_REQUEST', 'number is required');
      const revision = readRevision(descriptor, req.query?.revision);
      const session = await sessionFor(impl, instance, trustedContext.accountId);
      return res.json(await impl.resources.changeRequestContext(withRevision({
        session,
        directory,
        number,
        includeDiff: req.query?.diff === '1',
        includeCIDetails: req.query?.checkDetails === '1',
        includeTimeline: req.query?.timeline === '1', includeReferences: req.query?.references === '1',
        project: optionalProject(req),
        context: trustedContext, remote: trustedContext.primaryRemote,
      }, revision)));
    }, {
      validate: (req) => {
        if (projectSelectorProblem(req)) return 'complete project selector is required';
        const problem = revisionProblem(descriptor, req.query?.revision);
        return problem ? { error: problem, code: 'INVALID_SOURCE_CONTROL_READ_CONTEXT' } : null;
      },
    });

    boundRead('issues', '/issues/list', async ({ req, res, impl, instance, directory, trustedContext }) => {
      const session = await sessionFor(impl, instance, trustedContext.accountId);
      return res.json(await requireResource(impl, 'listIssues').call(impl.resources, {
        session,
        directory,
        page: requestNumber(req.query?.page) ?? 1,
        query: requestText(req.query?.query) || undefined,
        ...readListFilter(req.query),
        context: trustedContext, remote: trustedContext.primaryRemote,
      }));
    });

    for (const [suffix, method] of [['/issues/get', 'getIssue'], ['/issues/comments', 'issueComments']] as const) {
      boundRead('issues', suffix, async ({ req, res, impl, instance, directory, trustedContext }) => {
        const session = await sessionFor(impl, instance, trustedContext.accountId);
        const number = requestIssueNumber(req.query?.number);
        if (!number) return problem(res, 400, 'INVALID_REQUEST', 'valid number and complete project selector are required');
        return res.json(await requireResource(impl, method).call(impl.resources, {
          session,
          directory,
          number,
          project: optionalProject(req),
          context: trustedContext, remote: trustedContext.primaryRemote, includeReferences: method === 'getIssue' && req.query?.references === '1',
        }));
      }, {
        validate: (req) => (!requestIssueNumber(req.query?.number)
          || projectSelectorProblem(req)
          ? 'valid number and complete project selector are required' : null),
      });
    }

    boundRead('projects', '/repo/upstream', async ({ res, impl, instance, directory, trustedContext }) => {
      const session = await sessionFor(impl, instance, trustedContext.accountId);
      return res.json(await impl.resources.projectUpstream({ session, directory, context: trustedContext, remote: trustedContext.primaryRemote }));
    });

    boundRead('projects', '/repo/branches', async ({ req, res, impl, instance, directory, trustedContext }) => {
      const session = await sessionFor(impl, instance, trustedContext.accountId);
      const project = optionalProject(req);
      if (!project) return problem(res, 400, 'INVALID_REQUEST', 'owner and repo are required');
      return res.json({
        branches: await impl.resources.projectBranches({
          session,
          directory,
          project,
          context: trustedContext, remote: trustedContext.primaryRemote,
        }),
      });
    }, {
      validate: (req) => (!namesProject(req) ? 'owner and repo are required' : null),
    });

    target.get(authPaths('/me'), (_req, res) => problem(res, 410, 'OPERATION_FAILED', `${label} account user route is retired`, {
      details: { reason: 'SOURCE_CONTROL_ACCOUNT_CONTEXT_REQUIRED' },
    }));
  }

  type BoundAccountInput = { session: Awaited<ReturnType<RegisteredProvider['auth']['resolveAccount']>>; directory: string; remote: string };
  const readWithBoundAccount = async <Input, Output>(
    context: ProviderReadContext | undefined,
    method: (resources: Resources) => ((input: BoundAccountInput & Input) => Promise<Output>) | undefined,
    input: Input,
  ) => {
    if (!context) throw unavailableProvider();
    const impl = await loadImplementation(context.provider);
    const read = method(impl.resources);
    if (!(read instanceof Function)) {
      throw Object.assign(new Error('This source control provider does not support this operation'), {
        code: 'SOURCE_CONTROL_CAPABILITY_UNSUPPORTED', status: 501,
      });
    }
    const session = await impl.auth.resolveAccount({ instance: context.instance, accountId: context.accountId });
    try {
      return await read({ session, directory: context.directory, remote: context.primaryRemote, ...input });
    } catch (cause) {
      const error = operationError(cause);
      const upstreamStatus = upstreamStatusOf(error);
      const identity = upstreamStatus === 401 && !error?.sourceControlAccountUnavailable ? error?.sourceControlIdentity : undefined;
      if (identity?.accountId) {
        (isString(identity.provider) ? statusCaches.get(identity.provider) : undefined)?.invalidate({ instance: identity.instance, accountId: identity.accountId });
        await impl.auth.invalidateAccount({
          instance: identity.instance, accountId: identity.accountId, persisted: Boolean(error?.sourceControlPersistedAccount),
        });
      }
      if (cause != null && isInteger(upstreamStatus) && upstreamStatus >= 400 && upstreamStatus < 600) {
        Object.assign(cause, { statusCode: upstreamStatus });
      }
      throw cause;
    }
  };
  const linkedRead = (context: ProviderReadContext | undefined): { linked?: true } => (context?.linked ? { linked: true } : {});
  const invalidProvider = () => Object.assign(new Error('Change request source provider is invalid'), {
    code: 'INVALID_SOURCE_CONTROL_READ_CONTEXT', status: 400,
  });
  const requireProvider = (id: string | undefined) => {
    const descriptor = id === undefined ? null : providers.describe(id);
    if (!descriptor) throw invalidProvider();
    return descriptor;
  };
  const trustedRead = async <Input, Output>(
    input: { context?: ReadContextRequest | undefined },
    method: (resources: Resources) => ((input: BoundAccountInput & Input & { context: ProviderReadContext }) => Promise<Output>) | undefined,
    extra: (trusted: ProviderReadContext) => Input,
  ) => {
    requireProvider(isString(input?.context?.provider) ? input.context.provider : undefined);
    if (!(validateReadContext instanceof Function)) throw new TypeError('validateReadContext is not a function');
    const trusted = await validateReadContext(input.context ?? {});
    return readWithBoundAccount(trusted, method, { ...extra(trusted), context: trusted });
  };

  return Object.freeze({
    mountExtension,
    unmountExtension,
    extensionDispatcher,
    invalidateBranchStatus: ({ directory, branch }: { directory: string; branch: string }) => {
      for (const cache of statusCaches.values()) cache.invalidate({ directory, branch });
    },
    readLiveSummaries: async ({ provider, instance, accountId = null, refs, issueRefs, discussionRefs = [], details = false }: LiveSummariesInput): Promise<LiveSummariesResult> => {
      requireProvider(provider);
      const impl = await loadImplementation(provider);
      const descriptor = providers.describe(provider);
      if (!descriptor) throw new TypeError("Cannot read properties of null (reading 'capabilities')");
      const askedDiscussions = descriptor.capabilities.discussions === true ? discussionRefs : [];
      if (!(impl.resources?.liveSummaries instanceof Function)) return { connected: false };
      let session;
      try {
        session = await impl.auth.resolveAccount({
          instance: descriptor.instance.normalize(instance), accountId: accountId ?? '', orCurrent: true,
        });
      } catch (error) {
        if (operationError(error)?.sourceControlAccountUnavailable) return { connected: false };
        throw error;
      }
      try {
        return { connected: true, ...(await impl.resources.liveSummaries({ session, refs, issueRefs, discussionRefs: askedDiscussions, details })) };
      } catch (cause) {
        const error = operationError(cause);
        const identity = error?.sourceControlServiceLogin === true && error.code === 'ACCOUNT_CHANGED' ? error?.sourceControlIdentity : undefined;
        if (identity?.accountId) {
          (isString(identity.provider) ? statusCaches.get(identity.provider) : undefined)?.invalidate({ instance: identity.instance, accountId: identity.accountId });
          await impl.auth.invalidateAccount({ instance: identity.instance, accountId: identity.accountId, persisted: false });
        }
        throw cause;
      }
    },
    readChangeRequestPatch: async ({ context, number, sourceRepo, revision }: ChangeRequestReadInput) => readWithBoundAccount(
      context, (resources) => resources.readChangeRequestPatch, withRevision({ number, sourceRepo, ...linkedRead(context) }, readRevision(context ? providers.describe(context.provider) : null, revision)),
    ),
    readChangeRequestFile: async ({ context, number, sourceRepo, path, previousPath, status, revision, binary }: ChangeRequestFileInput) => readWithBoundAccount(
      context, (resources) => resources.readChangeRequestFile,
      withRevision({ number, sourceRepo, path, previousPath, status, binary: binary || undefined, ...linkedRead(context) }, readRevision(context ? providers.describe(context.provider) : null, revision)),
    ),
    readChangeRequestHead: (input: { context?: ReadContextRequest | undefined; number: number }) => trustedRead(input, (resources) => resources.readChangeRequestHead, () => ({ number: input.number })),
    resolveChangeRequestSource: (input: SourceRequest) => trustedRead(input, (resources) => resources.resolveChangeRequestSource, () => ({
      project: input.project,
      number: input.number,
      expectedHeadSha: input.expectedHeadSha,
      requestedRemoteName: input.requestedRemoteName,
    })),
  });
}
