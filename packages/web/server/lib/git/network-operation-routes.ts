import { z } from 'zod';
import {
  HostGitCheckoutTrustSchema,
  HostGitContributorDestinationCandidatesSchema,
  HostGitContributorDestinationSchema,
  HostGitNetworkOperationPlanSchema,
  HostGitNetworkOperationSnapshotSchema,
} from '@ohpichamber/agent-contract';
import { isPlainObject, isString, isNonNullObject } from '../shared/guards.js';
import { parseBody, parseQuery, problem } from '../shared/http-problem.js';
import { createGitRedactor, redactGitText } from './redaction.js';
import type { Application, Request, Response } from '../shared/http-contracts.js';
import type { JsonObject as ContractJsonObject, JsonValue as ContractJsonValue } from '@ohpichamber/agent-contract';
import type { GitRouteDependencies, GitLibraries } from './routes.js';
import type { ContributorProvenance } from './contributor-provenance-storage.js';

const NETWORK_OPERATION_ID = /^[A-Za-z0-9_-]{1,200}$/;

const isJsonScalar = (value: unknown): value is null | string | number | boolean => value === null
  || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
const isJsonValue = (value: unknown): value is ContractJsonValue => {
  const pending: unknown[] = [value];
  while (pending.length) {
    const current = pending.pop();
    if (isJsonScalar(current)) continue;
    if (!isNonNullObject(current)) return false;
    for (const item of Array.isArray(current) ? current : Object.values(current)) pending.push(item);
  }
  return true;
};
const jsonBody = <Value>(value: Value) => (isJsonValue(value) ? value : null);

type ErrorFields = {
  readonly message?: unknown; readonly code?: unknown; readonly status?: unknown;
  readonly reason?: unknown;
};
const hasErrorFields = (value: unknown): value is ErrorFields => value !== null && value !== undefined;
const errorFields = <Value>(error: Value) => (hasErrorFields(error) ? error : undefined);
const isInteger = (value: unknown): value is number => Number.isInteger(value);

const directoryQuerySchema = z.object({
  directory: z.string().trim().min(1),
}).loose();

const checkoutTrustBodySchema = z.strictObject({
  digest: z.string(),
  decision: z.enum(['run', 'skip']),
});

const emptyBodySchema = z.preprocess(
  (body) => body ?? {},
  z.looseObject({}).refine((body) => Object.keys(body).length === 0, {
    message: 'The request body must be empty',
  }),
);

export type LogRedacted = <Cause>(label: string, error: Cause, directory?: string) => void;
export type FailOperation = <Cause>(res: Response, logLabel: string, detail: string, error: Cause, directory?: string) => Response;
export type SendValidatedJson = <Payload>(res: Response, schema: z.ZodType, payload: Payload, logLabel: string, detail: string, directory?: string, statusCode?: number) => Response | undefined;
export type SendNetworkOperationError = <Cause>(req: Request, res: Response, error: Cause) => Response;

export const createLogRedacted = (errorRedactionSecrets: readonly (string | undefined)[]): LogRedacted => {
  const requestSecrets = (directory?: string) => directory
    ? [...errorRedactionSecrets, directory]
    : [...errorRedactionSecrets];
  return (label, error, directory) => {
    console.error(`${label}:`, redactGitText(error, { secrets: requestSecrets(directory) }));
  };
};

export const createFailOperation = (logRedacted: LogRedacted): FailOperation => (res, logLabel, detail, error, directory) => {
  logRedacted(logLabel, error, directory);
  return problem(res, 500, 'OPERATION_FAILED', detail, { title: 'Host operation failed' });
};

export const createSendValidatedJson = (failOperation: FailOperation): SendValidatedJson => (res, schema, payload, logLabel, detail, directory, statusCode = 200) => {
  const parsed = schema.safeParse(payload);
  if (!parsed.success) {
    return failOperation(res, logLabel, detail, parsed.error, directory);
  }
  return res.status(statusCode).json(payload);
};

export const createSendNetworkOperationError = (errorRedactionSecrets: readonly (string | undefined)[]): SendNetworkOperationError => {
  const NETWORK_ERROR_MESSAGES = {
    NOT_FOUND: 'Git network operation was not found',
    INVALID_REQUEST: 'Invalid Git network operation request',
    STALE_REPOSITORY: 'Git repository authority changed',
    STALE_BINDING: 'Source control binding changed',
    STALE_CONFIG: 'Git repository configuration changed',
    REMOTE_CHANGED: 'Git remote or transport binding changed',
    REMOTE_URL_USERINFO: 'Remove the name before @ from remote URL',
    AUTHENTICATION_REQUIRED: 'Git authentication is required',
    DESTINATION_SELECTION_REQUIRED: 'Contributor push destination selection is required',
    CONTRIBUTOR_MANAGED_TRANSPORT_REQUIRED: 'Contributor transfers require managed credentials',
    TIMEOUT: 'Git network operation timed out',
    RUNTIME_UNSUPPORTED: 'Git network operations are unavailable',
    UNKNOWN: 'Git network operation request failed',
  };
  type PublicNetworkCode = keyof typeof NETWORK_ERROR_MESSAGES;
  const PRESERVED_NETWORK_CODES: readonly PublicNetworkCode[] = [
    'STALE_REPOSITORY', 'STALE_BINDING', 'STALE_CONFIG', 'REMOTE_CHANGED',
    'AUTHENTICATION_REQUIRED', 'TIMEOUT', 'RUNTIME_UNSUPPORTED',
    'DESTINATION_SELECTION_REQUIRED', 'CONTRIBUTOR_MANAGED_TRANSPORT_REQUIRED',
  ];
  const NETWORK_PROBLEM_CODE = {
    NOT_FOUND: { status: 404, code: 'NOT_FOUND' },
    INVALID_REQUEST: { status: 400, code: 'INVALID_REQUEST' },
    STALE_REPOSITORY: { status: 409, code: 'CONFLICT' },
    STALE_BINDING: { status: 409, code: 'CONFLICT' },
    STALE_CONFIG: { status: 409, code: 'CONFLICT' },
    REMOTE_CHANGED: { status: 409, code: 'CONFLICT' },
    REMOTE_URL_USERINFO: { status: 400, code: 'INVALID_REQUEST' },
    AUTHENTICATION_REQUIRED: { status: 401, code: 'UNAUTHORIZED' },
    DESTINATION_SELECTION_REQUIRED: { status: 409, code: 'CONFLICT' },
    CONTRIBUTOR_MANAGED_TRANSPORT_REQUIRED: { status: 409, code: 'CONFLICT' },
    TIMEOUT: { status: 500, code: 'OPERATION_FAILED' },
    RUNTIME_UNSUPPORTED: { status: 501, code: 'OPERATION_FAILED' },
    UNKNOWN: { status: 500, code: 'OPERATION_FAILED' },
  } satisfies Record<PublicNetworkCode, { status: number; code: 'INVALID_REQUEST' | 'NOT_FOUND' | 'CONFLICT' | 'OPERATION_FAILED' | 'UNAUTHORIZED' }>;
  return (req, res, error) => {
    const fields = errorFields(error);
    const code = isString(fields?.code) ? fields.code : 'UNKNOWN';
    const storageFailure = code === 'GIT_NETWORK_OPERATION_STORAGE_INVALID';

    let publicCode: PublicNetworkCode | undefined;
    if (code === 'GIT_NETWORK_OPERATION_NOT_FOUND') publicCode = 'NOT_FOUND';
    else if (fields?.reason === 'needs-attention') publicCode = 'AUTHENTICATION_REQUIRED';
    else if (code === 'SOURCE_CONTROL_BINDING_STALE') publicCode = 'STALE_BINDING';
    else if (code === 'UNSUPPORTED_SOURCE_CONTROL_REPOSITORY') publicCode = 'STALE_REPOSITORY';
    else if (code === 'GIT_NETWORK_OPERATION_AUTHORITY_CHANGED') publicCode = 'REMOTE_CHANGED';
    else if (code === 'INVALID_GIT_REMOTE_USERINFO') publicCode = 'REMOTE_URL_USERINFO';
    if (!publicCode && !storageFailure && code.includes('INVALID')) publicCode = 'INVALID_REQUEST';
    if (!publicCode) publicCode = PRESERVED_NETWORK_CODES.find((preserved) => preserved === code);
    publicCode ??= 'UNKNOWN';

    const requestBody = isPlainObject(req.body) ? req.body : {};
    const requestPaths = [requestBody.directory, requestBody.destinationPath].filter(isString);
    const redactor = createGitRedactor({ secrets: [...errorRedactionSecrets, ...requestPaths] });
    const redacted = redactor.error(error, NETWORK_ERROR_MESSAGES[publicCode]);
    console.error('Git network operation request failed:', redacted);

    const mapping = NETWORK_PROBLEM_CODE[publicCode];
    let status = mapping.status;
    const errorStatus = fields?.status;
    if (publicCode !== 'UNKNOWN' && isInteger(errorStatus) && errorStatus >= 400 && errorStatus < 600) status = errorStatus;
    else if (publicCode === 'UNKNOWN' && !isInteger(errorStatus)) status = 500;

    const details: ContractJsonObject = { reason: publicCode };
    return problem(res, status, mapping.code, NETWORK_ERROR_MESSAGES[publicCode], {
      title: status >= 500 ? 'Host operation failed' : 'Host request failed',
      details,
    });
  };
};

const checkoutProvenance = (provenance: ContributorProvenance) => {
  const { sourceSha } = provenance;
  if (!isString(sourceSha)) {
    throw Object.assign(new Error('Contributor worktree HEAD changed'), { code: 'STALE_CONFIG', status: 409 });
  }
  return { ...provenance, sourceSha };
};

const operationId = (req: Request) => {
  const id = req.params?.id;
  return isString(id) && NETWORK_OPERATION_ID.test(id) ? id : null;
};

export type NetworkOperationRouteDependencies = {
  lib: Pick<GitLibraries, 'inspectContributorCheckoutActions'>;
  networkOperations: GitRouteDependencies['networkOperations'];
  contributorProvenance: GitRouteDependencies['contributorProvenance'];
  getSourceControlBinding: GitRouteDependencies['getSourceControlBinding'];
  resolveSourceControlAccount: GitRouteDependencies['resolveSourceControlAccount'];
  failOperation: FailOperation;
  sendValidatedJson: SendValidatedJson;
  sendNetworkOperationError: SendNetworkOperationError;
};

export function registerGitNetworkOperationRoutes(app: Application, {
  lib,
  networkOperations,
  contributorProvenance,
  getSourceControlBinding,
  resolveSourceControlAccount,
  failOperation,
  sendValidatedJson,
  sendNetworkOperationError,
}: NetworkOperationRouteDependencies) {
  const rejectLegacyNetworkOperation = async (directory: string, res: Response) => {
    if (contributorProvenance?.read instanceof Function) {
      try {
        const record = await contributorProvenance.read(directory);
        if (record.provenance?.kind === 'contributor-fork') {
          problem(res, 409, 'CONFLICT', 'Contributor worktrees require an exact managed destination selection', {
            details: { reason: 'DESTINATION_SELECTION_REQUIRED' },
          });
          return true;
        }
      } catch (error) {
        failOperation(res, 'Failed to verify contributor worktree provenance', 'The contributor worktree provenance could not be verified.', error, directory);
        return true;
      }
    }
    problem(res, 409, 'CONFLICT', 'Git network operations require the planned operation API', {
      details: { reason: 'GIT_NETWORK_OPERATION_REQUIRED' },
    });
    return true;
  };

  app.post('/api/git/network-operations', async (req, res) => {
    if (!networkOperations) {
      return problem(res, 501, 'OPERATION_FAILED', 'Git network operations are unavailable', {
        title: 'Host operation failed', details: { reason: 'RUNTIME_UNSUPPORTED' },
      });
    }
    try {
      return sendValidatedJson(res, HostGitNetworkOperationPlanSchema, await networkOperations.plan(jsonBody(req.body)),
        'Git network operation plan violates the wire contract', 'The Git network operation could not be planned.', undefined, 201);
    } catch (error) {
      return sendNetworkOperationError(req, res, error);
    }
  });

  app.post('/api/git/contributor-destinations', async (req, res) => {
    if (!(networkOperations?.issueContributorDestination instanceof Function)) {
      return problem(res, 501, 'OPERATION_FAILED', 'Contributor destination selection is unavailable', {
        title: 'Host operation failed', details: { reason: 'RUNTIME_UNSUPPORTED' },
      });
    }
    try {
      return sendValidatedJson(res, HostGitContributorDestinationSchema, await networkOperations.issueContributorDestination(jsonBody(req.body)),
        'Git contributor destination selection violates the wire contract', 'The contributor push destination could not be selected.', undefined, 201);
    } catch (error) {
      return sendNetworkOperationError(req, res, error);
    }
  });

  app.get('/api/git/contributor-destinations', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    if (!(getSourceControlBinding instanceof Function) || !(contributorProvenance?.read instanceof Function)) {
      return problem(res, 501, 'OPERATION_FAILED', 'Contributor destination selection is unavailable',
        { title: 'Host operation failed', details: { reason: 'RUNTIME_UNSUPPORTED' } });
    }
    const directory = query.directory;
    try {
      const [record, bindingRead] = await Promise.all([
        contributorProvenance.read(directory), getSourceControlBinding(directory),
      ]);
      const provenance = record.provenance;
      if (provenance?.kind !== 'contributor-fork') {
        return sendValidatedJson(res, HostGitContributorDestinationCandidatesSchema, { kind: 'ordinary' },
          'Git contributor destination candidates violate the wire contract', 'The contributor push destination candidates could not be read.', directory);
      }
      const binding = bindingRead.binding;
      if (!binding || binding.repositoryId !== record.repositoryId
        || binding.repositoryId !== bindingRead.repository.repositoryId || binding.revision !== bindingRead.revision) {
        return problem(res, 409, 'CONFLICT', 'Contributor push destination selection is required', {
          details: { reason: 'DESTINATION_SELECTION_REQUIRED' },
        });
      }
      type BoundProvider = (typeof binding.providers)[number];
      const accountCache = new Map<string, Promise<unknown>>();
      const accountFor = async (provider: BoundProvider) => {
        const key = `${provider.provider}\0${provider.instance}\0${provider.accountId}`;
        if (!accountCache.has(key)) {
          accountCache.set(key, resolveSourceControlAccount instanceof Function
            ? Promise.resolve(resolveSourceControlAccount(provider)).catch(() => null)
            : Promise.resolve(null));
        }
        return accountCache.get(key);
      };
      const currentRemotes = new Map(bindingRead.repository.remotes.map((remote) => [remote.name, remote]));
      const candidates = await Promise.all(binding.remotes
        .filter((remote) => {
          const current = currentRemotes.get(remote.name);
          return remote.mode === 'managed' && remote.credentialId && remote.readiness === 'ready' && current
            && remote.fetch.fingerprint === current.fetch.fingerprint && remote.push.fingerprint === current.push.fingerprint;
        })
        .map(async (remote) => {
          let classification = 'other';
          const providers = binding.providers.filter((provider) => provider.primaryRemote === remote.name
            && provider.readiness === 'ready' && provider.endpoint?.fingerprint === remote.fetch.fingerprint);
          const boundRepository = providers.some((provider) => provider.provider === provenance.provider
            && provider.instance === provenance.instance
            && provider.accountId === provenance.accountId
            && remote.name === provenance.primaryRemote);
          if (remote.push.fingerprint === provenance.endpointFingerprint) {
            classification = 'contributor-fork';
          } else if (boundRepository) {
            classification = 'bound-repository';
          } else {
            for (const provider of providers) {
              const account = await accountFor(provider);
              const user = isPlainObject(account) && isPlainObject(account.user) ? account.user : undefined;
              const login = String(user?.login || user?.username || '').toLowerCase();
              if (login && provider.repository?.owner?.toLowerCase() === login) {
                classification = 'own-fork';
                break;
              }
            }
          }
          return {
            remote: { name: remote.name, endpoint: remote.push },
            transportMode: 'managed',
            classification,
          };
        }));
      if (!candidates.length) {
        return problem(res, 409, 'CONFLICT', 'Contributor push destination selection is required', {
          details: { reason: 'DESTINATION_SELECTION_REQUIRED' },
        });
      }
      return sendValidatedJson(res, HostGitContributorDestinationCandidatesSchema, {
        kind: 'contributor',
        repositoryId: binding.repositoryId,
        bindingRevision: binding.revision,
        configRevision: bindingRead.repository.configRevision,
        provenanceRevision: record.revision,
        candidates,
      }, 'Git contributor destination candidates violate the wire contract', 'The contributor push destination candidates could not be read.', directory);
    } catch (error) {
      return sendNetworkOperationError(req, res, error);
    }
  });

  app.get('/api/git/worktrees/checkout-trust', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    if (!(contributorProvenance?.read instanceof Function)) {
      return problem(res, 400, 'INVALID_REQUEST', 'A contributor worktree directory is required');
    }
    const directory = query.directory;
    try {
      const record = await contributorProvenance.read(directory);
      if (record.provenance?.kind !== 'contributor-fork') {
        return problem(res, 409, 'CONFLICT', 'Git repository configuration changed', { details: { reason: 'STALE_CONFIG' } });
      }
      const inspection = await lib.inspectContributorCheckoutActions(directory, checkoutProvenance(record.provenance));
      return sendValidatedJson(res, HostGitCheckoutTrustSchema, {
        state: inspection.state,
        digest: inspection.digest,
        actions: inspection.actions.map((action) => ({
          kind: action.kind,
          label: action.kind === 'post-checkout-hook' ? 'post-checkout' : action.command,
        })),
      }, 'Git checkout trust inspection violates the wire contract', 'The checkout trust inspection could not be read.', directory);
    } catch (error) {
      return sendNetworkOperationError(req, res, error);
    }
  });

  app.post('/api/git/worktrees/checkout-trust', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    const body = parseBody(checkoutTrustBodySchema, req, res);
    if (!body) return;
    try {
      if (!contributorProvenance) throw new TypeError('Contributor provenance is unavailable');
      const record = await contributorProvenance.read(query.directory);
      if (record.provenance?.kind !== 'contributor-fork') {
        return problem(res, 409, 'CONFLICT', 'Contributor worktree changed', { details: { reason: 'STALE_CONFIG' } });
      }
      const provenance = checkoutProvenance(record.provenance);
      if (!networkOperations) throw new TypeError('Git network operations are unavailable');
      const result = await networkOperations.decideCheckoutTrust({
        directory: query.directory,
        repositoryId: record.repositoryId,
        digest: body.digest,
        decision: body.decision,
        headSha: provenance.sourceSha,
        nullRef: '0'.repeat(40),
        inspect: () => lib.inspectContributorCheckoutActions(query.directory, provenance),
      });
      if (!isPlainObject(result) || !('operationId' in result)) {
        return res.json(result);
      }
      return sendValidatedJson(res, HostGitNetworkOperationSnapshotSchema, result,
        'Git checkout trust operation violates the wire contract', 'The checkout trust operation could not be read.', query.directory);
    } catch (error) {
      return sendNetworkOperationError(req, res, error);
    }
  });

  app.post('/api/git/network-operations/:id/execute', async (req, res) => {
    const id = operationId(req);
    if (!id) return problem(res, 400, 'INVALID_REQUEST', 'The Git network operation request is invalid');
    const body = parseBody(emptyBodySchema, req, res);
    if (!body) return;
    if (!networkOperations) {
      return problem(res, 501, 'OPERATION_FAILED', 'Git network operations are unavailable', {
        title: 'Host operation failed', details: { reason: 'RUNTIME_UNSUPPORTED' },
      });
    }
    try {
      return sendValidatedJson(res, HostGitNetworkOperationSnapshotSchema, await networkOperations.execute(id),
        'Git network operation execution violates the wire contract', 'The Git network operation could not be executed.');
    } catch (error) {
      return sendNetworkOperationError(req, res, error);
    }
  });

  app.get('/api/git/network-operations/:id', async (req, res) => {
    const id = operationId(req);
    if (!id) return problem(res, 400, 'INVALID_REQUEST', 'The Git network operation ID is invalid');
    if (!networkOperations) {
      return problem(res, 501, 'OPERATION_FAILED', 'Git network operations are unavailable', {
        title: 'Host operation failed', details: { reason: 'RUNTIME_UNSUPPORTED' },
      });
    }
    try {
      return sendValidatedJson(res, HostGitNetworkOperationSnapshotSchema, await networkOperations.get(id),
        'Git network operation violates the wire contract', 'The Git network operation could not be read.');
    } catch (error) {
      return sendNetworkOperationError(req, res, error);
    }
  });

  app.post('/api/git/network-operations/:id/cancel', async (req, res) => {
    const id = operationId(req);
    if (!id) return problem(res, 400, 'INVALID_REQUEST', 'The Git network operation request is invalid');
    const body = parseBody(emptyBodySchema, req, res);
    if (!body) return;
    if (!networkOperations) {
      return problem(res, 501, 'OPERATION_FAILED', 'Git network operations are unavailable', {
        title: 'Host operation failed', details: { reason: 'RUNTIME_UNSUPPORTED' },
      });
    }
    try {
      return sendValidatedJson(res, HostGitNetworkOperationSnapshotSchema, await networkOperations.cancel(id),
        'Git network operation cancellation violates the wire contract', 'The Git network operation could not be cancelled.');
    } catch (error) {
      return sendNetworkOperationError(req, res, error);
    }
  });

  app.post('/api/git/pull', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    await rejectLegacyNetworkOperation(query.directory, res);
  });

  app.post('/api/git/push', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    await rejectLegacyNetworkOperation(query.directory, res);
  });

  app.post('/api/git/fetch', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    await rejectLegacyNetworkOperation(query.directory, res);
  });

  app.delete('/api/git/remote-branches', async (req, res) => {
    const query = parseQuery(directoryQuerySchema, req, res);
    if (!query) return;
    await rejectLegacyNetworkOperation(query.directory, res);
  });
}
