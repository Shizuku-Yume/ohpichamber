import { z } from 'zod';
import {
  HostGitCheckoutTrustDecisionSchema,
  HostGitCheckoutTrustSchema,
  HostGitContributorDestinationCandidatesSchema,
  HostGitContributorDestinationSchema,
  HostGitNetworkErrorCodeSchema,
  HostGitNetworkOperationPlanSchema,
  HostGitNetworkOperationSnapshotSchema,
} from '@ohpichamber/agent-contract';
import type {
  GitPushResult,
  GitPullResult,
  GitPullOptions,
  GitNetworkOperation,
  GitNetworkOperationPlan,
  GitNetworkOperationRequest,
  GitNetworkOperationErrorCode,
  GitContributorDestinationRequest,
  GitContributorDestinationSelection,
  GitContributorDestinationCandidates,
  GitCheckoutTrustInspection,
} from './api/types';
import { GitNetworkOperationRequestError } from './api/types';
import { runtimeFetch } from './runtime-fetch';
import { getRuntimeKey } from './runtime-switch';
import { notifyGitStatusInvalidated } from './gitStatusInvalidation';
import { notifyGitPush } from './gitPushEvents';
import { readHostError, throwHostError } from './hostProblem';
import { API_BASE, buildUrl, invalidateGitStatusCache } from './gitHttpRequest';
import { clearGitStatusCache } from './gitHttpRepository';
import { sameValue, durableTargetText, assertPlanMatchesRequest, transportMatches } from './gitHttpNetworkPlan';

const NETWORK_OPERATION_TRACKING_MAX_ENTRIES = 256;
const NETWORK_OPERATION_ACTIVE_RETENTION_MS = 15 * 60 * 1000;
const NETWORK_OPERATION_TERMINAL_RETENTION_MS = 60 * 60 * 1000;
type NetworkOperationTracking = {
  operationId: string;
  runtimeKey: string;
  directory: string;
  runtimeIdentity: GitNetworkOperation['runtimeIdentity'];
  transport: GitNetworkOperation['transport'];
  target: GitNetworkOperation['target'];
  observedAt: number;
  terminalState?: Exclude<GitNetworkOperation['state'], 'planned' | 'running'>;
};

const networkOperationTracking = new Map<string, NetworkOperationTracking>();
const getTrackingKey = (runtimeKey: string, serverRuntimeId: string, operationId: string): string =>
  JSON.stringify([runtimeKey, serverRuntimeId, operationId]);

const pruneNetworkOperationTracking = (now = Date.now()): void => {
  for (const [key, tracking] of networkOperationTracking) {
    const retention = tracking.terminalState
      ? NETWORK_OPERATION_TERMINAL_RETENTION_MS
      : NETWORK_OPERATION_ACTIVE_RETENTION_MS;
    if (tracking.observedAt <= now - retention) networkOperationTracking.delete(key);
  }
  while (networkOperationTracking.size > NETWORK_OPERATION_TRACKING_MAX_ENTRIES) {
    let oldest: { key: string; observedAt: number } | null = null;
    for (const [key, tracking] of networkOperationTracking) {
      if (!tracking.terminalState) continue;
      if (!oldest || tracking.observedAt < oldest.observedAt) {
        oldest = { key, observedAt: tracking.observedAt };
      }
    }
    if (!oldest) {
      for (const [key, tracking] of networkOperationTracking) {
        if (!oldest || tracking.observedAt < oldest.observedAt) {
          oldest = { key, observedAt: tracking.observedAt };
        }
      }
    }
    if (!oldest) return;
    networkOperationTracking.delete(oldest.key);
  }
};

const findNetworkOperationTracking = (
  runtimeKey: string,
  operationId: string,
  serverRuntimeId?: string,
): { key: string; value: NetworkOperationTracking } | null => {
  pruneNetworkOperationTracking();
  for (const [key, value] of networkOperationTracking) {
    if (value.runtimeKey === runtimeKey
      && value.operationId === operationId
      && (!serverRuntimeId || value.runtimeIdentity.id === serverRuntimeId)) {
      return { key, value };
    }
  }
  return null;
};

const removeNetworkOperationTracking = (runtimeKey: string, operationId: string): void => {
  let match: string | null = null;
  for (const [key, value] of networkOperationTracking) {
    if (value.runtimeKey === runtimeKey && value.operationId === operationId) {
      if (match) return;
      match = key;
    }
  }
  if (match) networkOperationTracking.delete(match);
};

const touchNetworkOperationTracking = (runtimeKey: string, operationId: string): void => {
  pruneNetworkOperationTracking();
  const now = Date.now();
  for (const tracking of networkOperationTracking.values()) {
    if (tracking.runtimeKey === runtimeKey
      && tracking.operationId === operationId
      && !tracking.terminalState) {
      tracking.observedAt = now;
    }
  }
};

const shouldInvalidateForTerminalOperation = (operation: GitNetworkOperation): boolean => {
  if (operation.target.operation === 'clone') return false;
  if (operation.state === 'succeeded') return true;
  return operation.completedSteps.includes('transferred')
    || operation.completedSteps.includes('updated-local-repository');
};

const parseNetworkOperationErrorCode = (reason: string | undefined): GitNetworkOperationErrorCode => {
  const parsed = HostGitNetworkErrorCodeSchema.safeParse(reason);
  return parsed.success ? parsed.data : 'UNKNOWN';
};

const requestNetworkOperation = async (
  path: string,
  init?: RequestInit,
  trackedRequest?: { runtimeKey: string; operationId: string },
): Promise<GitNetworkOperation> => {
  const response = await runtimeFetch(path, init);
  if (!response.ok) {
    const hostError = await readHostError(response);
    const operationCode = parseNetworkOperationErrorCode(hostError.reason);
    if (operationCode === 'NOT_FOUND' && trackedRequest) {
      removeNetworkOperationTracking(trackedRequest.runtimeKey, trackedRequest.operationId);
    }
    throw new GitNetworkOperationRequestError(operationCode, hostError.message, response.status);
  }
  return HostGitNetworkOperationSnapshotSchema.parse(await response.json());
};

const requestNetworkOperationPlan = async (
  path: string,
  init: RequestInit,
): Promise<GitNetworkOperationPlan> => {
  const response = await runtimeFetch(path, init);
  if (!response.ok) {
    const hostError = await readHostError(response);
    throw new GitNetworkOperationRequestError(parseNetworkOperationErrorCode(hostError.reason), hostError.message, response.status);
  }
  return HostGitNetworkOperationPlanSchema.parse(await response.json());
};

const handleNetworkOperationSnapshot = (
  operationId: string,
  requestRuntimeKey: string,
  operation: GitNetworkOperation,
): GitNetworkOperation => {
  if (operation.operationId !== operationId) {
    throw new Error('Malformed Git network operation response');
  }
  const tracked = findNetworkOperationTracking(requestRuntimeKey, operationId, operation.runtimeIdentity.id);
  if (!tracked && findNetworkOperationTracking(requestRuntimeKey, operationId)) {
    throw new Error('Malformed Git network operation response');
  }
  if (tracked) {
    const expectedTransport = tracked.value.transport;
    const terminal = operation.state !== 'planned' && operation.state !== 'running';
    const targetMatches = sameValue(tracked.value.target, operation.target)
      || terminal
      && durableTargetText(tracked.value.target) === JSON.stringify(operation.target);
    if (!sameValue(tracked.value.runtimeIdentity, operation.runtimeIdentity)
      || !targetMatches
      || !transportMatches(expectedTransport, operation.transport, terminal)) {
      throw new Error('Malformed Git network operation response');
    }
    if (tracked.value.terminalState) {
      if (operation.state === 'planned' || operation.state === 'running'
        || operation.state !== tracked.value.terminalState) {
        throw new Error('Malformed Git network operation response');
      }
    }
    if (sameValue(expectedTransport, operation.transport) === false) {
      tracked.value.transport = operation.transport;
    }
    if (operation.state !== 'planned' && operation.state !== 'running') {
      if (!tracked.value.terminalState) {
        if (shouldInvalidateForTerminalOperation(operation)) {
          clearGitStatusCache(tracked.value.runtimeKey, tracked.value.directory);
          if (tracked.value.runtimeKey === getRuntimeKey()) {
            notifyGitStatusInvalidated(tracked.value.directory);
          }
        }
        tracked.value.terminalState = operation.state;
        tracked.value.observedAt = Date.now();
      }
    } else {
      tracked.value.observedAt = Date.now();
    }
  }
  if (getRuntimeKey() !== requestRuntimeKey) {
    throw new Error('Git network operation response belongs to a stale runtime');
  }
  return operation;
};

export async function planNetworkOperation(request: GitNetworkOperationRequest): Promise<GitNetworkOperationPlan> {
  const runtimeKey = getRuntimeKey();
  const operation = await requestNetworkOperationPlan(`${API_BASE}/network-operations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (getRuntimeKey() !== runtimeKey) {
    throw new Error('Git network operation response belongs to a stale runtime');
  }
  assertPlanMatchesRequest(request, operation);
  const key = getTrackingKey(runtimeKey, operation.runtimeIdentity.id, operation.operationId);
  const tracked = findNetworkOperationTracking(runtimeKey, operation.operationId, operation.runtimeIdentity.id);
  if (tracked?.value.terminalState) {
    throw new Error('Malformed Git network operation plan response');
  }
  networkOperationTracking.set(key, {
    operationId: operation.operationId,
    runtimeKey,
    directory: request.operation === 'clone' ? request.destinationPath : request.directory,
    runtimeIdentity: operation.runtimeIdentity,
    transport: operation.transport,
    target: operation.target,
    observedAt: Date.now(),
  });
  pruneNetworkOperationTracking();
  return operation;
}

export async function issueContributorDestination(
  request: GitContributorDestinationRequest,
): Promise<GitContributorDestinationSelection> {
  const response = await runtimeFetch(`${API_BASE}/contributor-destinations`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(request),
  });
  if (!response.ok) {
    const hostError = await readHostError(response);
    const parsedCode = HostGitNetworkErrorCodeSchema.safeParse(hostError.reason);
    throw new GitNetworkOperationRequestError(parsedCode.success ? parsedCode.data : 'UNKNOWN', hostError.message, response.status);
  }
  return HostGitContributorDestinationSchema.parse(await response.json());
}

export async function listContributorDestinations(directory: string): Promise<GitContributorDestinationCandidates> {
  const runtimeKey = getRuntimeKey();
  const response = await runtimeFetch(buildUrl(`${API_BASE}/contributor-destinations`, directory));
  if (!response.ok) {
    const hostError = await readHostError(response);
    const parsedCode = HostGitNetworkErrorCodeSchema.safeParse(hostError.reason);
    throw new GitNetworkOperationRequestError(parsedCode.success ? parsedCode.data : 'UNKNOWN', hostError.message, response.status);
  }
  const result = HostGitContributorDestinationCandidatesSchema.parse(await response.json());
  if (getRuntimeKey() !== runtimeKey) throw new Error('Contributor destinations belong to a stale runtime');
  return result;
}

export async function inspectCheckoutTrust(directory: string): Promise<GitCheckoutTrustInspection> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/worktrees/checkout-trust`, directory));
  if (!response.ok) await throwHostError(response);
  return HostGitCheckoutTrustSchema.parse(await response.json());
}

export async function decideCheckoutTrust(
  directory: string,
  digest: string,
  decision: 'run' | 'skip',
): Promise<{ state: string }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/worktrees/checkout-trust`, directory), {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ digest, decision }),
  });
  if (!response.ok) await throwHostError(response);
  return z.union([HostGitCheckoutTrustDecisionSchema, HostGitNetworkOperationSnapshotSchema]).parse(await response.json());
}

const requestTrackedNetworkOperation = async (
  operationId: string,
  action?: 'execute' | 'cancel',
): Promise<GitNetworkOperation> => {
  const runtimeKey = getRuntimeKey();
  touchNetworkOperationTracking(runtimeKey, operationId);
  const actionPath = action ? `/${action}` : '';
  const init = action ? { method: 'POST' } : undefined;
  const operation = await requestNetworkOperation(
    `${API_BASE}/network-operations/${encodeURIComponent(operationId)}${actionPath}`,
    init,
    { runtimeKey, operationId },
  );
  return handleNetworkOperationSnapshot(operationId, runtimeKey, operation);
};

export async function executeNetworkOperation(operationId: string): Promise<GitNetworkOperation> {
  return requestTrackedNetworkOperation(operationId, 'execute');
}

export async function getNetworkOperation(operationId: string): Promise<GitNetworkOperation> {
  return requestTrackedNetworkOperation(operationId);
}

export async function cancelNetworkOperation(operationId: string): Promise<GitNetworkOperation> {
  return requestTrackedNetworkOperation(operationId, 'cancel');
}

const legacyGitPushResultSchema = z.looseObject({
  success: z.boolean(),
  pushed: z.array(z.looseObject({ local: z.string(), remote: z.string() })).optional(),
  repo: z.string().optional(),
  ref: z.unknown().optional(),
});
const legacyGitPullResultSchema = z.looseObject({
  success: z.boolean(),
  summary: z.looseObject({ changes: z.number(), insertions: z.number(), deletions: z.number() }).optional(),
  files: z.array(z.string()).optional(),
  insertions: z.number().optional(),
  deletions: z.number().optional(),
  conflict: z.boolean().optional(),
  conflictFiles: z.array(z.string()).optional(),
});
const legacyGitFetchResultSchema = z.looseObject({ success: z.boolean() });

export async function gitPush(
  directory: string,
  options: { remote?: string; branch?: string; options?: string[] | Record<string, unknown> } = {}
): Promise<GitPushResult> {
  const runtimeKey = getRuntimeKey();
  const response = await runtimeFetch(buildUrl(`${API_BASE}/push`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  });
  if (!response.ok) await throwHostError(response);
  const result = legacyGitPushResultSchema.parse(await response.json());
  invalidateGitStatusCache(directory);
  if (result.success) notifyGitPush(directory, runtimeKey);
  return result;
}

export async function gitPull(
  directory: string,
  options: GitPullOptions = {}
): Promise<GitPullResult> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/pull`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  });
  if (!response.ok) await throwHostError(response);
  const result = legacyGitPullResultSchema.parse(await response.json());
  invalidateGitStatusCache(directory);
  return result;
}

export async function gitFetch(
  directory: string,
  options: { remote?: string; branch?: string } = {}
): Promise<{ success: boolean }> {
  const response = await runtimeFetch(buildUrl(`${API_BASE}/fetch`, directory), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(options),
  });
  if (!response.ok) await throwHostError(response);
  const result = legacyGitFetchResultSchema.parse(await response.json());
  invalidateGitStatusCache(directory);
  return result;
}
