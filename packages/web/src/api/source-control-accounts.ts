import type {
  GitTransportBindingIntent,
  GitTransportBindingResult,
  GitTransportBindingRemovalIntent,
  GitTransportBindingRemovalResult,
  GitAuxiliaryBindingIntent,
  GitAuxiliaryBindingResult,
  SourceControlAPI,
  SourceControlAuthAccount,
  SourceControlAuthStatus,
  SourceControlCapabilities,
  SourceControlDeviceFlowComplete,
  SourceControlDeviceFlowStart,
  SourceControlIdentity,
  SourceControlBindingRead,
  SourceControlRepositoryBinding,
  SourceControlRepositoryBindingResetIntent,
  SourceControlRepositoryContext,
  SourceControlRepositoryRemote,
} from '@ohpichamber/ui/lib/api/types';
import { SourceControlInstanceAliasError } from '@ohpichamber/ui/lib/api/types';
import { runtimeFetch } from '@ohpichamber/ui/lib/runtime-fetch';
import { hostProblemDetailString, readHostError } from '@ohpichamber/ui/lib/hostProblem';
import { parseBindingResponse, resolveBindingReadiness } from '../../server/lib/source-control/binding-contract.js';
import { parseRepositoryRemote } from './repository-remote';
import { fetchSourceControlProviders } from './source-control-providers';
import {
  isBooleanValue,
  isNonEmptyString,
  isPositiveSafeInteger,
  isStringValue,
  type BoundaryScalar,
} from './boundary-guards';
import {
  SourceControlRequestError,
  type SourceControlFetch,
  rememberProviderInstances,
  providerLabel,
  normalizeIdentity,
  sourceControlRequestError,
  throwSourceControlRequest,
  request,
  post,
} from './source-control-request';
import { type SourceUserDTO, parseSourceUser } from './source-control-records';

interface SourceControlInstancesResponse {
  instances: SourceControlIdentity[];
}

interface RepositoryContextDTO {
  supported?: boolean;
  repositoryId: string;
  configRevision: string;
  bare: boolean;
  remotes: SourceControlRepositoryRemote[];
}

interface RepositoryBindingDTO {
  repository: RepositoryContextDTO;
  revision: number;
  binding: SourceControlRepositoryBinding | null;
}

interface DeviceFlowStartDTO {
  flowId: string;
  userCode: string;
  verificationUri: string;
  verificationUriComplete?: string;
  expiresIn: number;
  interval: number;
  scope?: string;
}

type DeviceFlowCompleteDTO =
  | { connected: true; user: SourceUserDTO; scope?: string }
  | { connected: false; status?: string; error?: string };

type DisconnectedSourceControlAuthStatus = Extract<SourceControlAuthStatus, { status: 'disconnected' }>;
type ProviderAuthStatusDTO = SourceControlAuthStatus | {
  connected: false;
  status?: undefined;
  accounts?: SourceControlAuthAccount[];
  cli?: DisconnectedSourceControlAuthStatus['cli'];
};

const parseRepositoryContext = (payload: RepositoryContextDTO): SourceControlRepositoryContext => {
  if (!payload || !isStringValue(payload.repositoryId) || !payload.repositoryId
    || !isStringValue(payload.configRevision) || !payload.configRevision
    || Object.prototype.toString.call(payload.bare) !== '[object Boolean]' || !Array.isArray(payload.remotes)) {
    throw new Error('Source control response contained an invalid repository context');
  }
  const remotes = payload.remotes.map(parseRepositoryRemote);
  return { repositoryId: payload.repositoryId, configRevision: payload.configRevision, bare: payload.bare, remotes };
};

const parseRepositoryBinding = (payload: RepositoryBindingDTO): SourceControlBindingRead => {
  const repository = parseRepositoryContext(payload.repository);
  if (!Number.isInteger(payload.revision) || payload.revision < 0) {
    throw new Error('Source control response contained an invalid binding revision');
  }
  if (payload.binding === null) return { status: 'missing', repository, revision: payload.revision, binding: null };
  const binding = parseBindingResponse(payload.binding);
  if (!binding || binding.repositoryId !== repository.repositoryId || binding.revision !== payload.revision
    || !isStringValue(binding.configRevision) || !Array.isArray(binding.providers) || !Array.isArray(binding.auxiliary)
    || (binding.state !== 'bound' && binding.state !== 'needs-attention')) {
    throw new Error('Source control response contained an invalid repository binding');
  }
  const parsedBinding = resolveBindingReadiness({
    ...binding,
    providers: binding.providers.map((provider) => ({ ...provider, ...normalizeIdentity(provider) })),
  }, repository);
  return { status: parsedBinding.state, repository, revision: payload.revision, binding: parsedBinding };
};

const repositoryRequest = async <TResult>(fetch: SourceControlFetch, path: string, directory: string): Promise<TResult> => {
  const response = await fetch(path, {
    query: new URLSearchParams({ directory }),
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) await throwSourceControlRequest(response);
  return await response.json();
};

export const configureWebTransportBinding = async (
  intent: GitTransportBindingIntent,
  fetch: SourceControlFetch = runtimeFetch,
): Promise<GitTransportBindingResult> => {
  const response = await fetch('/api/source-control/binding/transport', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(intent),
  });
  if (!response.ok) await throwSourceControlRequest(response);
  const payload: RepositoryBindingDTO = await response.json();
  return { status: 'configured', binding: parseRepositoryBinding(payload) };
};

export const removeWebTransportBinding = async (
  intent: GitTransportBindingRemovalIntent,
  fetch: SourceControlFetch = runtimeFetch,
): Promise<GitTransportBindingRemovalResult> => {
  const response = await fetch('/api/source-control/binding/transport/remove', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(intent),
  });
  if (!response.ok) await throwSourceControlRequest(response);
  const payload: RepositoryBindingDTO = await response.json();
  return { status: 'removed', binding: parseRepositoryBinding(payload) };
};

export const configureWebAuxiliaryBinding = async (
  intent: GitAuxiliaryBindingIntent,
  fetch: SourceControlFetch = runtimeFetch,
): Promise<GitAuxiliaryBindingResult> => {
  const response = await fetch('/api/source-control/binding/auxiliary', {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify(intent),
  });
  if (!response.ok) await throwSourceControlRequest(response);
  const payload: RepositoryBindingDTO = await response.json();
  return { status: 'configured', binding: parseRepositoryBinding(payload) };
};

const parseAuthAccounts = (
  accounts: SourceControlAuthAccount[] | undefined,
  identity: SourceControlIdentity,
): SourceControlAuthAccount[] => (accounts ?? []).map((account) => {
  if (!isNonEmptyString(account.id) || account.id !== account.credentialId
    || !isPositiveSafeInteger(account.credentialRevision) || !isNonEmptyString(account.providerUserId)
    || !['available', 'unavailable'].includes(account.providerUserStatus)
    || !isBooleanValue(account.current) || !['oauth', 'pat', 'cli'].includes(account.source)
    || !['valid', 'invalid'].includes(account.status)
    || (account.usable !== undefined && !isBooleanValue(account.usable))) {
    throw new Error('Source control response contained an invalid auth credential');
  }
  const result: SourceControlAuthAccount = {
    id: account.id,
    credentialId: account.credentialId,
    credentialRevision: account.credentialRevision,
    providerUserId: account.providerUserId,
    providerUserStatus: account.providerUserStatus,
    user: parseSourceUser(account.user, identity),
    scope: account.scope,
    current: account.current,
    source: account.source,
    status: account.status,
  };

  if (account.usable !== undefined) result.usable = account.usable;
  return result;
});

const parseProviderAuthStatus = (payload: ProviderAuthStatusDTO, identity: SourceControlIdentity): SourceControlAuthStatus => {
  if (!payload.connected) {
    if (!payload.status) {
      const result: Extract<SourceControlAuthStatus, { status: 'disconnected' }> = {
        ...identity,
        status: 'disconnected',
        connected: false,
      };
      if (payload.cli) {
        result.cli = {
          available: payload.cli.available,
          disabled: payload.cli.disabled,
          active: payload.cli.active,
          user: payload.cli.user ? parseSourceUser(payload.cli.user, identity) : undefined,
        };
      }
      result.accounts = parseAuthAccounts(payload.accounts, identity);
      return result;
    }
    return { ...payload, ...identity, connected: false, accounts: parseAuthAccounts(payload.accounts, identity) };
  }
  return {
    ...identity,
    status: 'connected',
    connected: true,
    user: parseSourceUser(payload.user, identity),
    scope: payload.scope,
    accounts: parseAuthAccounts(payload.accounts, identity),
    cli: payload.cli ? {
      available: payload.cli.available,
      disabled: payload.cli.disabled,
      active: payload.cli.active,
      user: payload.cli.user ? parseSourceUser(payload.cli.user, identity) : undefined,
    } : undefined,
  };
};

export const createRepositoryBindings = (fetch: SourceControlFetch) => ({
  repositoryContext: async (directory) => parseRepositoryContext(await repositoryRequest<RepositoryContextDTO>(
    fetch, '/api/source-control/repository-context', directory,
  )),
  repositoryBinding: async (directory) => parseRepositoryBinding(await repositoryRequest<RepositoryBindingDTO>(
    fetch, '/api/source-control/binding', directory,
  )),
  resetRepositoryBinding: async (input: SourceControlRepositoryBindingResetIntent) => {
    const response = await fetch('/api/source-control/binding/reset', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!response.ok) await throwSourceControlRequest(response);
    const payload: RepositoryBindingDTO = await response.json();
    return parseRepositoryBinding(payload);
  },
  repositoryProviderBindingMutate: async (input) => {
    const response = await fetch('/api/source-control/binding/provider', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify(input),
    });
    if (!response.ok) await throwSourceControlRequest(response);
    const payload: RepositoryBindingDTO = await response.json();
    return parseRepositoryBinding(payload);
  },
} satisfies Partial<SourceControlAPI>);

export const createProviderAccounts = (fetch: SourceControlFetch) => ({
  providers: async () => {
    const descriptors = await fetchSourceControlProviders(fetch);
    rememberProviderInstances(descriptors);
    return descriptors;
  },
  authInstances: async () => {
    const response = await fetch('/api/source-control/instances', { headers: { Accept: 'application/json' } });
    if (!response.ok) throw await readHostError(response);
    const payload: SourceControlInstancesResponse = await response.json();
    return payload.instances.map(normalizeIdentity);
  },
  capabilities: async (identity): Promise<SourceControlCapabilities> => {
    const payload = await request<SourceControlCapabilities>(fetch, identity, '/capabilities');
    return {
      identity: normalizeIdentity(payload.identity),
      authentication: payload.authentication,
      authenticationMethods: payload.authenticationMethods,
      multipleAccounts: payload.multipleAccounts,
      projects: payload.projects,
      issues: payload.issues,
      changeRequests: payload.changeRequests,
      draftChangeRequests: payload.draftChangeRequests,
      draftConversion: payload.draftConversion === true,
      mergeChangeRequests: payload.mergeChangeRequests,
      mergeMethods: payload.mergeMethods ? [...payload.mergeMethods] : undefined,
      ci: payload.ci,
    };
  },
  authStatus: async (identity) => {
    const normalized = normalizeIdentity(identity);
    return parseProviderAuthStatus(await request<ProviderAuthStatusDTO>(fetch, normalized, '/auth/status'), normalized);
  },
  authStart: async (identity): Promise<SourceControlDeviceFlowStart> => {
    const payload = await request<DeviceFlowStartDTO>(fetch, identity, '/auth/start', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    const result: SourceControlDeviceFlowStart = {
      flowId: payload.flowId,
      userCode: payload.userCode,
      verificationUri: payload.verificationUri,
      expiresIn: payload.expiresIn,
      interval: payload.interval,
    };
    if (payload.verificationUriComplete) result.verificationUriComplete = payload.verificationUriComplete;
    if (payload.scope) result.scope = payload.scope;
    return result;
  },
  authComplete: async (identity, flowId): Promise<SourceControlDeviceFlowComplete> => {
    let payload: DeviceFlowCompleteDTO;
    try {
      payload = await post<DeviceFlowCompleteDTO>(fetch, identity, '/auth/complete', { flowId });
    } catch (error) {
      if (error instanceof SourceControlRequestError && error.code === 'SOURCE_CONTROL_OAUTH_FLOW_UNAVAILABLE') {
        return { status: 'error', code: 'expired', message: error.message };
      }
      throw error;
    }
    if (payload.connected) {
      const result: SourceControlDeviceFlowComplete = { status: 'connected', user: parseSourceUser(payload.user, normalizeIdentity(identity)) };
      if (payload.scope) result.scope = payload.scope;
      return result;
    }
    if (payload.status === 'authorization_pending' || payload.status === 'slow_down') {
      const result: SourceControlDeviceFlowComplete = { status: 'pending' };
      if (payload.status === 'slow_down') result.slowDown = true;
      return result;
    }
    let code: 'access-denied' | 'expired' | 'provider-error' = 'provider-error';
    if (payload.status === 'access_denied') {
      code = 'access-denied';
    } else if (payload.status === 'expired_token') {
      code = 'expired';
    }
    return { status: 'error', code, message: payload.error || payload.status || `${providerLabel(identity)} authentication failed` };
  },
  authSetToken: async (identity, token, tokenOptions) => {
    const normalized = normalizeIdentity(identity);
    await post<Record<string, never>>(fetch, normalized, '/auth/token', tokenOptions?.username ? { token, username: tokenOptions.username } : { token });
    return parseProviderAuthStatus(await request<ProviderAuthStatusDTO>(fetch, normalized, '/auth/status'), normalized);
  },
  authSetSshUrl: async (identity, sshUrl) => {
    const normalized = normalizeIdentity(identity);
    const payload = await post<{ sshUrl?: string | null; error?: string }>(fetch, normalized, '/auth/ssh-url', { sshUrl });
    if (payload.sshUrl !== null && !isNonEmptyString(payload.sshUrl)) {
      throw new Error('Source control response contained an invalid SSH URL');
    }
    return { sshUrl: payload.sshUrl ?? null };
  },
  setInstanceAliases: async (identity, aliases) => {
    const normalized = normalizeIdentity(identity);
    const response = await fetch('/api/source-control/instances/aliases', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider: normalized.provider, instance: normalized.instance, aliases }),
    });
    if (!response.ok) {
      const hostError = await readHostError(response);
      const reason = hostError.reason;
      const alias = hostProblemDetailString(hostError.problem, 'alias');
      if ((reason === 'INVALID_INSTANCE_ALIAS' || reason === 'INSTANCE_ALIAS_TAKEN') && alias !== undefined) {
        throw new SourceControlInstanceAliasError(hostError.message, reason === 'INSTANCE_ALIAS_TAKEN' ? 'taken' : 'invalid', alias);
      }
      throw sourceControlRequestError(hostError);
    }
    const payload: { aliases?: BoundaryScalar[] } = await response.json();
    if (!Array.isArray(payload.aliases) || !payload.aliases.every(isNonEmptyString)) {
      throw new Error('Source control response contained invalid instance aliases');
    }
    return { aliases: [...payload.aliases] };
  },
  authDisconnect: async (identity, accountId) => {
    if (!isNonEmptyString(accountId) || accountId.trim() !== accountId) {
      throw new Error('Source control credential accountId is required');
    }
    const query = new URLSearchParams({ accountId });
    const payload = await request<{ removed?: boolean; error?: string }>(fetch, identity, '/auth', { method: 'DELETE' }, query);
    if (!isBooleanValue(payload.removed)) {
      throw new Error('Source control response contained an invalid account removal result');
    }
    return { removed: payload.removed };
  },
  authActivate: async (identity, accountId) => {
    const normalized = normalizeIdentity(identity);
    return parseProviderAuthStatus(await post<ProviderAuthStatusDTO>(fetch, normalized, '/auth/activate', { accountId }), normalized);
  },
  authSetCliDisabled: async (identity, disabled) => {
    const normalized = normalizeIdentity(identity);
    const payload = await post<{ disabled?: boolean; error?: string }>(fetch, normalized, '/auth/cli', { disabled });
    return { disabled: Boolean(payload.disabled) };
  },
} satisfies Partial<SourceControlAPI>);
