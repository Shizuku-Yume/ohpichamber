import crypto from 'node:crypto';
import os from 'node:os';
import { isString } from '../shared/guards.js';
import { fingerprintRemoteUrl, redactRemoteUrl } from '../source-control/url-redaction.js';
import { GIT_CREDENTIAL_NONCE_ENV } from './credential-broker.js';
import { normalizeGitRemoteEndpoint } from './credential-resolver.js';
import { hydrationError, withDerivedFromRemote } from './hydration-results.js';
import { scanLfsPublication, resolveLfsPushConfig, LFS_DISCOVERY_LIMITS } from './lfs-discovery.js';
import { auditTransportPart, authoritativeProviderAccountId } from './network-audit.js';
import { managedEnvironment } from './network-commands.js';
import {
  CLEANUP_TIMEOUT_MS, occupied, errorFields, requiredErrorFields, knownErrorCode, rethrow, isHydrationPlan,
  operationError, phaseError, awaitPhase, awaitMutation,
} from './network-execution.js';
import { logNullConfigGitFailure } from './null-config-git-log.js';
import type { NetworkCommands } from './network-commands.js';
import type {
  AuditPlans, AuxiliaryAuthority, ExecutionControls, ExistingPlan, HydrationPlan, LeasedTransportContext,
  NetworkOperationsOptions, TransportContext, TransportPlan,
} from './network-execution-contracts.js';
import type { NetworkInputs } from './network-execution.js';
import type { NetworkTransport } from './network-transport.js';

type AuxiliaryOptions = NetworkInputs<
  'fsImpl' | 'pathImpl' | 'platform' | 'inheritedEnv' | 'gitBinary',
  'runtimeIdentity' | 'validateGitAuxiliaryContext' | 'auditStore'
>;

export type NetworkAuxiliary = ReturnType<typeof createNetworkAuxiliary>;

export function createNetworkAuxiliary(
  { fsImpl, pathImpl, platform, inheritedEnv, gitBinary, runtimeIdentity, validateGitAuxiliaryContext, auditStore }: AuxiliaryOptions,
  { run, commandResult, localGit }: Pick<NetworkCommands, 'run' | 'commandResult' | 'localGit'>,
  { revalidate, transport, safeRevoke }: Pick<NetworkTransport, 'revalidate' | 'transport' | 'safeRevoke'>,
) {
  const currentAuxiliaryAuthority = async (hydrationPlan: Pick<HydrationPlan, 'auxiliaryGrants' | 'repositoryAuthority' | 'directory' | 'authorityDirectory' | 'parentRemoteName'>, kind: 'submodule' | 'lfs', rawEndpoint: string, controls: ExecutionControls | undefined, deadline: number, derivedFromRemote?: string): Promise<AuxiliaryAuthority> => {
    const fingerprint = fingerprintRemoteUrl(rawEndpoint);
    const displayUrl = redactRemoteUrl(rawEndpoint);
    if (hydrationPlan.auxiliaryGrants) {
      const grant = hydrationPlan.auxiliaryGrants.find((candidate) => candidate.kind === kind
        && candidate.endpoint.fingerprint === fingerprint && candidate.endpoint.displayUrl === displayUrl);
      if (!grant) throw operationError('GIT_AUXILIARY_AUTHORIZATION_REQUIRED', 'Git auxiliary endpoint authorization is required', 409);
      return { endpoint: rawEndpoint, endpointFingerprint: fingerprint, transportMode: grant.transportMode, credentialId: grant.credentialId };
    }
    if (!(validateGitAuxiliaryContext instanceof Function) || !hydrationPlan.repositoryAuthority) {
      throw operationError('GIT_AUXILIARY_AUTHORIZATION_REQUIRED', 'Git auxiliary endpoint authorization is required', 409);
    }
    const input: Parameters<NonNullable<NetworkOperationsOptions['validateGitAuxiliaryContext']>>[0] = {
      ...occupied(hydrationPlan.repositoryAuthority),
      directory: hydrationPlan.authorityDirectory ?? hydrationPlan.directory,
      kind, rawEndpoint,
    };
    if (hydrationPlan.parentRemoteName) input.parentRemote = hydrationPlan.parentRemoteName;
    return await awaitPhase(() => validateGitAuxiliaryContext(withDerivedFromRemote(input, derivedFromRemote)), controls, deadline);
  };
  const sameAuxiliaryAuthority = (left: AuxiliaryAuthority, right: AuxiliaryAuthority) => (left.endpoint ?? left.rawEndpoint) === (right.endpoint ?? right.rawEndpoint)
    && left.endpointFingerprint === right.endpointFingerprint
    && left.transportMode === right.transportMode
    && (left.credentialId ?? null) === (right.credentialId ?? null)
    && (left.transportRevision ?? null) === (right.transportRevision ?? null);

  const auxiliaryTransport = async (hydrationPlan: HydrationPlan, kind: 'submodule' | 'lfs', rawEndpoint: string, controls: ExecutionControls, deadline: number, foundAfterPlanning = false, lfsDerivedFromRemote?: string) => {
    const pinned = hydrationPlan.plannedAuxiliaryAuthorities?.find((candidate) => candidate.kind === kind
      && candidate.rawEndpoint === rawEndpoint);
    if (hydrationPlan.plannedAuxiliaryAuthorities && !pinned && !foundAfterPlanning) {
      throw operationError('GIT_AUXILIARY_AUTHORIZATION_REQUIRED', 'Git auxiliary endpoint authorization is required', 409);
    }
    const authority = pinned ?? await currentAuxiliaryAuthority(hydrationPlan, kind, rawEndpoint, controls, deadline, lfsDerivedFromRemote);
    if (pinned) {
      const current = await currentAuxiliaryAuthority(hydrationPlan, kind, rawEndpoint, controls, deadline, lfsDerivedFromRemote);
      if (!sameAuxiliaryAuthority(authority, current)) {
        throw operationError('REMOTE_CHANGED', 'Git auxiliary endpoint grant changed', 409);
      }
    }
    const auxiliaryPlan: TransportPlan & { rawEndpoint: string; auxiliaryKind: 'submodule' | 'lfs' } = {
      operationId: hydrationPlan.operationId,
      directory: hydrationPlan.directory,
      rawEndpoint,
      transportMode: authority.transportMode,
      credentialId: authority.credentialId,
      auxiliaryKind: kind, lfsDerivedFromRemote,
      target: { operation: 'clone' },
    };
    const context = await transport(auxiliaryPlan, { ...controls, updateTransportMetadata: () => { } }, deadline);
    const current = await currentAuxiliaryAuthority(hydrationPlan, kind, rawEndpoint, controls, deadline, lfsDerivedFromRemote);
    if (!sameAuxiliaryAuthority(authority, current)) {
      await safeRevoke(context, hydrationPlan.operationId);
      throw operationError('REMOTE_CHANGED', 'Git auxiliary endpoint grant changed', 409);
    }
    return { authority, auxiliaryPlan, context, foundAfterPlanning };
  };

  const auxiliaryTransfer = async (transfer: Awaited<ReturnType<typeof auxiliaryTransport>>, hydrationPlan: HydrationPlan, controls: ExecutionControls, args: string[], context: TransportContext, deadline: number, { ownAudit = false }: { ownAudit?: boolean } = {}) => {
    const execute = () => commandResult(transfer.auxiliaryPlan, controls, args, context, deadline, { transfer: true });
    if (!auditStore || !(transfer.foundAfterPlanning || ownAudit)) return execute();
    const { authority, auxiliaryPlan } = transfer;
    const endpointFingerprint = fingerprintRemoteUrl(auxiliaryPlan.rawEndpoint);
    const kind = auxiliaryPlan.auxiliaryKind;
    const recordId = `git:${hydrationPlan.operationId}:auxiliary:${crypto.randomUUID()}`;
    const claimed = await awaitPhase(() => auditStore.plan({
      id: recordId, initiator: 'user', executorKind: 'ohpichamber-server-git', runtime: occupied(runtimeIdentity),
      repositoryId: hydrationPlan.repositoryAuthority?.repositoryId ?? null, providerAccountId: null,
      target: { kind: 'git-network', operation: 'checkout-hydration', remotes: [], auxiliaries: [{ kind, endpointFingerprint }] },
      transportReference: { kind: 'auxiliary', entries: [{ kind, endpointFingerprint, transport: auditTransportPart(authority) }] },
    }), controls, deadline);
    if (claimed?.status === 'existing') throw operationError('UNKNOWN', 'Git auxiliary audit identity is already in use', 409);
    let failure: unknown;
    try {
      await awaitMutation(() => auditStore.start(recordId), controls, deadline);
      const current = await currentAuxiliaryAuthority(hydrationPlan, kind, auxiliaryPlan.rawEndpoint, controls, deadline, auxiliaryPlan.lfsDerivedFromRemote);
      if (!sameAuxiliaryAuthority(authority, current)) throw operationError('REMOTE_CHANGED', 'Git auxiliary endpoint grant changed', 409);
      return await execute();
    } catch (error) {
      failure = error;
      throw error;
    } finally {
      try {
        await awaitPhase(() => auditStore.finish(recordId, {
          state: failure ? errorFields(failure).cancelled || errorFields(failure).timedOut ? 'cancelled' : 'failed' : 'succeeded',
          errorCode: failure ? hydrationError(failure).error.code : null,
          steps: failure ? ['validated'] : ['validated', 'transferred'],
        }), undefined, Date.now() + CLEANUP_TIMEOUT_MS);
      } catch {
        if (!failure) rethrow(operationError('UNKNOWN', 'Git auxiliary audit completion failed', 500));
      }
    }
  };

  const prepareHydrationPlans = async (plans: AuditPlans, deadline: number): Promise<AuditPlans> => {
    if (plans.internalPlan.target?.operation !== 'checkout-hydration') return plans;
    const authorities = [];
    const seen = new Set();
    for (const transfer of isHydrationPlan(plans.internalPlan) ? plans.internalPlan.plannedTransfers ?? [] : []) {
      const key = `${transfer.kind}\0${transfer.endpoint.fingerprint}`;
      if (seen.has(key)) continue;
      seen.add(key);
      let authority;
      try {
        authority = await currentAuxiliaryAuthority(
          occupied(isHydrationPlan(plans.internalPlan) ? plans.internalPlan : undefined), transfer.kind, transfer.rawEndpoint, undefined, deadline, transfer.derivedFromRemote,
        );
      } catch (cause) {
        if (errorFields(cause)?.code === 'GIT_AUXILIARY_AUTHORIZATION_REQUIRED') continue;
        throw cause;
      }
      if (authority.endpoint !== transfer.rawEndpoint
        || authority.endpointFingerprint !== transfer.endpoint.fingerprint
        || !['managed', 'system', 'anonymous'].includes(authority.transportMode)
        || !isString(authority.transportRevision) || !authority.transportRevision
        || (authority.transportMode === 'managed'
          ? !isString(authority.credentialId) || !authority.credentialId
          : authority.credentialId !== undefined)
        || (authority.transportMode === 'anonymous'
          && normalizeGitRemoteEndpoint(transfer.rawEndpoint).protocol !== 'https')) {
        throw operationError('REMOTE_CHANGED', 'Git auxiliary endpoint grant changed', 409);
      }
      const plannedAuthority: AuxiliaryAuthority = {
        kind: transfer.kind,
        rawEndpoint: transfer.rawEndpoint,
        endpointFingerprint: transfer.endpoint.fingerprint,
        transportMode: authority.transportMode,
        transportRevision: authority.transportRevision,
      };
      if (authority.credentialId) plannedAuthority.credentialId = authority.credentialId;
      authorities.push(plannedAuthority);
    }
    return {
      publicPlan: plans.publicPlan,
      internalPlan: { ...plans.internalPlan, plannedAuxiliaryAuthorities: authorities },
    };
  };

  const prepareLfsPublication = async (plan: ExistingPlan, controls: ExecutionControls, deadline: number) => {
    if (plan.transportMode !== 'managed' || plan.target.operation !== 'push') return false;
    let root: string | undefined;
    let context: LeasedTransportContext | undefined;
    let auditStarted = false;
    let uploaded = false;
    let failure: (Error & { code: string; cancelled?: boolean; timedOut?: boolean }) | undefined;
    const operationId = `${plan.operationId}:lfs-upload`;
    const recordId = `git:${operationId}`;
    try {
      const pointers = await scanLfsPublication(occupied(plan.sourceSha), (args, input, maxOutputBytes) =>
        localGit(plan.directory, args, controls, deadline, { input, maxOutputBytes, rawOutput: true }), async () => {
        const probe = await transport(plan, controls, deadline);
        try {
          await revalidate(plan, controls, deadline);
          const result = await commandResult(plan, controls, ['ls-remote', '--heads', '--tags', '--', occupied(plan.rawEndpoint)], probe, deadline);
          return String(result.stdout);
        } finally {
          if (await safeRevoke(probe, plan.operationId)) rethrow(operationError('UNKNOWN', 'Git credential cleanup failed', 500));
        }
      });
      if (!pointers.length) return false;
      const configRef = `${plan.sourceSha}:.lfsconfig`;
      const configObject = await localGit(plan.directory, ['cat-file', '--batch-check'], controls, deadline,
        { input: Buffer.from(`${configRef}\n`) });
      let lfsConfigOutput = '';
      if (configObject !== `${configRef} missing\n`) {
        if (!/^[0-9a-f]{40}(?:[0-9a-f]{24})? blob [0-9]+\n$/.test(configObject)) {
          throw operationError('INVALID_REQUEST', 'Committed LFS configuration is unavailable', 409);
        }
        lfsConfigOutput = await localGit(plan.directory, ['config', '--blob', configRef, '--null', '--list'], controls, deadline,
          { maxOutputBytes: LFS_DISCOVERY_LIMITS.maxConfigBytes });
      }
      const effectiveConfigArgs = [
        'config', '--includes', '--null', '--get-regexp', '^(lfs\\.|filter\\.lfs\\.|remote\\..*\\.lfs(push)?url$)',
      ];
      const effectiveConfigOutput = await localGit(plan.directory, effectiveConfigArgs,
        controls, deadline, { allowedCodes: [0, 1], maxOutputBytes: LFS_DISCOVERY_LIMITS.maxConfigBytes });
      const { endpoint, storagePath } = resolveLfsPushConfig({
        lfsConfigOutput, effectiveConfigOutput, gitRemoteName: plan.target.remote.name, gitRemoteUrl: occupied(plan.rawEndpoint),
      });
      let version;
      try { version = await localGit(plan.directory, ['lfs', 'version'], controls, deadline); }
      catch (cause) {
        const error = requiredErrorFields(cause);
        if (error.cancelled || error.timedOut) throw cause;
        throw operationError('GIT_LFS_CLIENT_MISSING', 'Git LFS client is unavailable', 409);
      }
      if (!/^git-lfs\//.test(version)) throw operationError('GIT_LFS_CLIENT_MISSING', 'Install git-lfs and retry this push; LFS objects must be uploaded before publishing Git refs', 409);
      if (!endpoint) throw operationError('AUTHENTICATION_REQUIRED', 'Configure and grant an explicit HTTPS LFS upload endpoint for this SSH Git remote, then retry', 409);
      const grantPlan = {
        directory: plan.directory, repositoryAuthority: {
          directory: plan.directory, repositoryId: plan.target.repositoryId,
          bindingRevision: plan.target.bindingRevision, configRevision: plan.target.configRevision,
        }
      };
      const authority = await currentAuxiliaryAuthority(grantPlan, 'lfs', endpoint.endpoint, controls, deadline);
      if (authority.endpoint !== endpoint.endpoint || authority.endpointFingerprint !== fingerprintRemoteUrl(endpoint.endpoint)
        || authority.transportMode !== 'managed' || !authority.credentialId) {
        throw operationError('AUTHENTICATION_REQUIRED', 'Grant this exact HTTPS LFS upload endpoint a stored credential, then retry', 409);
      }
      const commonDirectory = (await localGit(plan.directory, ['rev-parse', '--path-format=absolute', '--git-common-dir'], controls, deadline)).trim();
      if (!pathImpl.isAbsolute(commonDirectory) || /[\0\r\n]/.test(commonDirectory)) throw operationError('INVALID_REQUEST', 'Git LFS storage location is invalid', 409);
      const storage = pathImpl.resolve(commonDirectory, storagePath ?? 'lfs');

      await awaitMutation(() => fsImpl.mkdtemp(pathImpl.join(os.tmpdir(), 'ohpichamber-lfs-upload-')), controls, deadline,
        (directory) => { root = directory; });
      const env = managedEnvironment(inheritedEnv, platform);
      for (const name of Object.keys(env)) if (name.startsWith('GIT_') || name.startsWith('LFS_')) delete env[name];
      delete env.NETRC;
      Object.assign(env, {
        HOME: root, USERPROFILE: root, XDG_CONFIG_HOME: root,
        GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: platform === 'win32' ? 'NUL' : '/dev/null',
        GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'https', GIT_NO_LAZY_FETCH: '1', GIT_NO_REPLACE_OBJECTS: '1',
      });
      const initialized = await run({ cwd: root, args: ['init', '--bare', '--template=', '.'], env, controls, deadline });
      if (initialized.code !== 0 || initialized.cancelled || initialized.timedOut) {
        logNullConfigGitFailure({ binary: gitBinary, cwd: root, args: ['init', '--bare', '--template=', '.'], env, result: initialized });
        throw operationError('TRANSPORT_FAILED', 'LFS upload preparation failed', 500,
          { cancelled: initialized.cancelled, timedOut: initialized.timedOut });
      }
      const auxiliaryPlan: TransportPlan = {
        operationId, directory: root, rawEndpoint: endpoint.endpoint,
        transportMode: 'managed', credentialId: authority.credentialId, auxiliaryKind: 'lfs', target: { operation: 'clone' }
      };
      if (auditStore) {
        const claimed = await awaitPhase(() => auditStore.plan({
          id: recordId, initiator: 'user', executorKind: 'ohpichamber-server-git', runtime: occupied(runtimeIdentity),
          repositoryId: plan.target.repositoryId, providerAccountId: authoritativeProviderAccountId(auxiliaryPlan) ?? null,
          transportReference: { kind: 'managed', credentialId: occupied(authority.credentialId) },
          target: {
            kind: 'git-network', operation: 'push', remotes: [{
              role: 'push', name: 'lfs-upload',
              endpointFingerprint: authority.endpointFingerprint, sourceRef: occupied(plan.target.sourceRef)
            }]
          },
        }), controls, deadline);
        if (claimed.status === 'existing') throw operationError('UNKNOWN', 'LFS upload audit identity is already in use', 409);
        auditStarted = true;
        await awaitPhase(() => auditStore.start(recordId), controls, deadline);
      }
      context = await transport(auxiliaryPlan, { ...controls, updateTransportMetadata: () => { } }, deadline);
      if (context.env.OHPICHAMBER_GIT_SSH_KEY) throw operationError('AUTHENTICATION_REQUIRED', 'The LFS upload grant requires an HTTPS credential', 409);
      context.env = { ...env, [GIT_CREDENTIAL_NONCE_ENV]: context.env[GIT_CREDENTIAL_NONCE_ENV] };
      const currentConfig = await localGit(plan.directory, effectiveConfigArgs,
        controls, deadline, { allowedCodes: [0, 1], maxOutputBytes: LFS_DISCOVERY_LIMITS.maxConfigBytes });
      if (currentConfig !== effectiveConfigOutput) throw operationError('STALE_CONFIG', 'LFS publication configuration changed', 409);
      await revalidate(plan, controls, deadline);
      const current = await currentAuxiliaryAuthority(grantPlan, 'lfs', endpoint.endpoint, controls, deadline);
      if (!sameAuxiliaryAuthority(authority, current)) throw operationError('REMOTE_CHANGED', 'LFS upload endpoint grant changed; retry with the current grant', 409);
      const blocked = phaseError(controls, deadline);
      if (blocked) throw blocked;
      await commandResult(auxiliaryPlan, controls, [
        '-c', `remote.ohpichamber-lfs.url=${endpoint.endpoint}`,
        '-c', `lfs.url=${endpoint.endpoint}`, '-c', `lfs.pushurl=${endpoint.endpoint}`,
        '-c', `lfs.${endpoint.endpoint}.access=basic`, '-c', `lfs.storage=${storage}`,
        '-c', 'lfs.basictransfersonly=true', '-c', 'lfs.allowincompletepush=false', '-c', 'lfs.locksverify=false',
        'lfs', 'push', '--object-id', 'ohpichamber-lfs', ...pointers.map((pointer) => pointer.oid),
      ], context, deadline);
      uploaded = true;
    } catch (cause) {
      const error = errorFields(cause);
      const interrupted = phaseError(controls, deadline);
      const code = interrupted?.code ?? (requiredErrorFields(cause).cancelled ? 'CANCELLED' : error.timedOut ? 'TIMEOUT'
        : error.code === 'GIT_AUXILIARY_AUTHORIZATION_REQUIRED' ? 'AUTHENTICATION_REQUIRED'
          : String(error.code).includes('LFS') && error.code !== 'GIT_LFS_CLIENT_MISSING' ? 'INVALID_REQUEST'
            : ['GIT_LFS_CLIENT_MISSING', 'AUTHENTICATION_REQUIRED', 'REMOTE_CHANGED', 'STALE_CONFIG', 'INVALID_REQUEST', 'UNKNOWN'].some((code) => code === error.code)
              ? error.code : 'TRANSPORT_FAILED');
      const message = code === 'GIT_LFS_CLIENT_MISSING' ? 'Install git-lfs and retry this push; LFS objects must be uploaded before publishing Git refs'
        : code === 'AUTHENTICATION_REQUIRED' ? 'Grant the exact HTTPS LFS upload endpoint a stored credential, then retry this push'
          : code === 'INVALID_REQUEST' ? 'LFS publication discovery is invalid or incomplete; Git refs were not published'
            : code === 'CANCELLED' ? 'LFS upload was cancelled; Git refs were not published'
              : code === 'TIMEOUT' ? 'LFS upload timed out; Git refs were not published'
                : 'LFS upload preparation or transfer failed; Git refs were not published';
      failure = operationError(knownErrorCode(code), message, 409, { cancelled: code === 'CANCELLED', timedOut: code === 'TIMEOUT' });
    } finally {
      let cleanupFailed = await safeRevoke(context, operationId);
      if (root) {
        try { await awaitMutation(() => fsImpl.rm(occupied(root), { recursive: true, force: true }), undefined, Date.now() + CLEANUP_TIMEOUT_MS); }
        catch { cleanupFailed = true; }
      }
      if (cleanupFailed && !failure) failure = operationError('UNKNOWN', 'LFS upload cleanup failed; Git refs were not published', 500);
      if (auditStarted) {
        try {
          await awaitPhase(() => occupied(auditStore).finish(recordId, {
            state: failure ? failure.cancelled || failure.timedOut ? 'cancelled' : 'failed' : 'succeeded',
            errorCode: failure?.code ?? null, steps: uploaded ? ['validated', 'authenticated', 'transferred'] : ['validated'],
          }), undefined, Date.now() + CLEANUP_TIMEOUT_MS);
        } catch { failure ??= operationError('UNKNOWN', 'LFS upload audit completion failed; Git refs were not published', 500); }
      }
    }
    if (failure) throw failure;
    return uploaded;
  };

  return { auxiliaryTransport, auxiliaryTransfer, prepareHydrationPlans, prepareLfsPublication };
}
