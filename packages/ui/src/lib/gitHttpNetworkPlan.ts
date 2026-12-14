import { z } from 'zod';
import type { GitNetworkOperation, GitNetworkOperationPlan, GitNetworkOperationRequest } from './api/types';

export const sameValue = <T>(left: T, right: T): boolean => JSON.stringify(left) === JSON.stringify(right);
export const durableTargetText = (target: GitNetworkOperation['target']): string => JSON.stringify(target, (key, value) => {
  if (key === 'forceWithLease') return undefined;
  if (key !== 'displayUrl') return value;
  const displayUrl = z.string().safeParse(value);
  if (!displayUrl.success || displayUrl.data.includes('://')) return value;
  const match = displayUrl.data.match(/^(?:[^@/\s]+@)?([^:/\s]+):(.+)$/);
  return match ? `${match[1]}:${match[2]}` : displayUrl.data;
});

const redactRemoteUrl = (value: string): string => {
  const remote = value.trim();
  try {
    const url = new URL(remote);
    url.username = '';
    url.password = '';
    url.hostname = url.hostname.toLowerCase();
    url.search = '';
    url.hash = '';
    return url.toString().replace(/\/$/, '');
  } catch {
    const scpRemote = remote.match(/^([^@/:\s]+)@([^/:\s]+):(.+)$/);
    return scpRemote
      ? `${scpRemote[1]}@${scpRemote[2].toLowerCase()}:${scpRemote[3].replace(/[?#].*$/, '')}`
      : remote.replace(/[?#].*$/, '');
  }
};

export const assertPlanMatchesRequest = (
  request: GitNetworkOperationRequest,
  operation: GitNetworkOperationPlan,
): void => {
  const transport = operation.transport;
  if (operation.target.operation !== request.operation || transport === null) {
    throw new Error('Malformed Git network operation plan response');
  }
  if (request.operation === 'sync') {
    if (!('fetch' in transport)
      || transport.fetch.mode !== request.fetch.transportMode
      || transport.push.mode !== request.push.transportMode) {
      throw new Error('Malformed Git network operation plan response');
    }
    const expectedPush = {
      ...request.push.remote,
      sourceRef: request.push.sourceRef,
      destinationRef: request.push.destinationRef,
      forceWithLease: request.push.forceWithLease,
    };
    const expectedTarget = {
      operation: 'sync' as const,
      repositoryId: request.repositoryId,
      bindingRevision: request.bindingRevision,
      configRevision: request.configRevision,
      fetch: {
        ...request.fetch.remote,
        sourceRef: request.fetch.sourceRef,
        destinationRef: request.fetch.destinationRef,
      },
      pull: request.pull,
      push: expectedPush,
    };
    if (!sameValue(operation.target, expectedTarget)) {
      throw new Error('Malformed Git network operation plan response');
    }
    return;
  }
  if ('fetch' in transport) {
    throw new Error('Malformed Git network operation plan response');
  }
  if (request.operation === 'checkout-hydration') {
    const target = operation.target;
    if (target.operation !== 'checkout-hydration' || !sameValue({
      repositoryId: target.repositoryId,
      bindingRevision: target.bindingRevision,
      configRevision: target.configRevision,
      remote: target.remote,
    }, {
      repositoryId: request.repositoryId,
      bindingRevision: request.bindingRevision,
      configRevision: request.configRevision,
      remote: request.remote,
    })) throw new Error('Malformed Git network operation plan response');
    return;
  }
  if (transport.mode !== request.transportMode) {
    throw new Error('Malformed Git network operation plan response');
  }
  if (request.operation === 'clone') {
    const target = operation.target;
    if (target.operation !== 'clone') {
      throw new Error('Malformed Git network operation plan response');
    }
    const destinationName = request.destinationPath.trim().split(/[\\/]/).filter(Boolean).at(-1);
    if (target.remote.displayUrl !== redactRemoteUrl(request.remoteUrl)
      || target.destination.displayName !== destinationName) {
      throw new Error('Malformed Git network operation plan response');
    }
    return;
  }
  if (request.operation === 'delete-remote-branch') {
    if (!sameValue(operation.target, {
      operation: 'delete-remote-branch',
      repositoryId: request.repositoryId,
      bindingRevision: request.bindingRevision,
      configRevision: request.configRevision,
      remote: request.remote,
      destinationRef: request.destinationRef,
    })) {
      throw new Error('Malformed Git network operation plan response');
    }
    return;
  }
  if (request.operation === 'fetch' && request.fetchScope === 'remote') {
    const target = operation.target;
    if (target.operation !== 'fetch' || target.fetchScope !== 'remote' || !sameValue(target, {
      operation: 'fetch', fetchScope: 'remote',
      repositoryId: request.repositoryId, bindingRevision: request.bindingRevision,
      configRevision: request.configRevision, remote: request.remote, force: target.force,
    })) throw new Error('Malformed Git network operation plan response');
    return;
  }
  const commonTarget = {
    repositoryId: request.repositoryId,
    bindingRevision: request.bindingRevision,
    configRevision: request.configRevision,
    remote: request.remote,
    sourceRef: request.sourceRef,
    destinationRef: request.destinationRef,
  };
  const expectedTarget: GitNetworkOperation['target'] = request.operation === 'fetch'
    ? { operation: 'fetch', fetchScope: request.fetchScope, ...commonTarget }
    : { operation: request.operation, ...commonTarget };
  if (request.operation === 'push' && request.forceWithLease) {
    Object.assign(expectedTarget, { forceWithLease: request.forceWithLease });
  }
  if (request.operation === 'push' && request.configureUpstream) {
    Object.assign(expectedTarget, { configureUpstream: true });
  }
  if (!sameValue(operation.target, expectedTarget)) {
    throw new Error('Malformed Git network operation plan response');
  }
};

export const transportMatches = (
  expected: GitNetworkOperation['transport'],
  actual: GitNetworkOperation['transport'],
  allowMissingActor = false,
): boolean => {
  if (expected === null || actual === null) return expected === null && actual === null;
  if ('fetch' in expected || 'fetch' in actual) {
    if (!('fetch' in expected) || !('fetch' in actual)) return false;
    return transportMatches(expected.fetch, actual.fetch, allowMissingActor)
      && transportMatches(expected.push, actual.push, allowMissingActor);
  }
  return expected.mode === actual.mode
    && sameValue(expected.verification, actual.verification)
    && (expected.mode !== 'managed'
      || (actual.mode === 'managed' && (!expected.actor
        || allowMissingActor && !actual.actor
        || sameValue(expected.actor, actual.actor))));
};
