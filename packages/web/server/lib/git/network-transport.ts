import { fileURLToPath } from 'node:url';
import { createGitCredentialBroker } from './credential-broker.js';
import { gitLfsCredentialEndpointAliases, normalizeGitRemoteEndpoint } from './credential-resolver.js';
import { helperShellCommand } from './helper-launch.js';
import { SHA_PATTERN, occupied, errorFields, operationError, authorityCode, awaitPhase } from './network-execution.js';
import { isChangeReviewRemote } from './network-operation-plan.js';
import type { NetworkCommands } from './network-commands.js';
import type {
  ContributorPlan, ExecutionControls, ExistingPlan, LeasedTransportContext, NetworkOperationsOptions,
  TransportPlan,
} from './network-execution-contracts.js';
import type { NetworkInputs } from './network-execution.js';

type ContributorFields = {
  context?: unknown; sourceProject?: unknown; repositoryId?: unknown; bindingRevision?: unknown;
  accountId?: unknown; instance?: unknown; primaryRemote?: unknown; id?: unknown;
  headSha?: unknown; headRef?: unknown; endpoint?: unknown;
};
const hasContributorFields = (value: unknown): value is ContributorFields => value !== null && value !== undefined;
const contributorFields = <Value>(value: Value): ContributorFields => {
  if (!hasContributorFields(value)) throw new TypeError('Contributor source fields are missing');
  return value;
};

type ResolvedCredential = Awaited<ReturnType<NonNullable<NetworkOperationsOptions['credentialResolver']>['resolve']>>;
const managedCredential = (credential: ResolvedCredential) => {
  if (!('transport' in credential)) throw new TypeError('Managed Git credential is missing');
  return credential;
};
const requireHttpsCredential = (credential: ResolvedCredential | undefined) => {
  const managed = managedCredential(occupied(credential));
  if (managed.transport !== 'https') throw new TypeError('HTTPS Git credential is missing');
  return managed;
};
const requireSshCredential = (credential: ResolvedCredential | undefined) => {
  const managed = managedCredential(occupied(credential));
  if (managed.transport !== 'ssh') throw new TypeError('SSH Git credential is missing');
  return managed;
};
const isContributorTransport = (plan: TransportPlan): plan is TransportPlan & ContributorPlan => plan.target.operation === 'contributor-fetch';
const hasExistingTransport = (plan: TransportPlan): plan is TransportPlan & ExistingPlan => plan.target.operation !== 'clone';
const existingTransport = (plan: TransportPlan) => {
  if (!hasExistingTransport(plan)) throw new TypeError('Existing Git transport is missing');
  return plan;
};

const SSH_WRAPPER_PATH = fileURLToPath(new URL('./ssh-wrapper.js', import.meta.url));
const shellQuote = (value: string) => `'${String(value).replace(/'/g, `'\\''`)}'`;

export const managedSshCommand = (privateKeyPath: string) =>
  `OHPICHAMBER_GIT_SSH_KEY=${shellQuote(privateKeyPath)} ${helperShellCommand(SSH_WRAPPER_PATH)}`;

const HTTP_CONFIG_RESETS = new Map([
  ['proxy', ''],
  ['sslverify', 'true'],
  ['sslcainfo', ''],
  ['sslcapath', ''],
  ['sslcert', ''],
  ['sslcerttype', ''],
  ['sslcertpasswordprotected', 'false'],
  ['sslkey', ''],
  ['sslkeytype', ''],
  ['extraheader', ''],
  ['cookiefile', ''],
  ['savecookies', 'false'],
  ['followredirects', 'false'],
  ['emptyauth', 'false'],
  ['delegation', 'none'],
  ['sslautoclientcert', 'false'],
]);
const CREDENTIAL_CONFIG_RESETS = new Map([
  ['helper', ''],
  ['askpass', ''],
  ['username', ''],
  ['interactive', 'false'],
  ['usehttppath', 'false'],
]);
const configResetValue = (key: string) => {
  const normalized = key.toLowerCase();
  const suffix = normalized.slice(normalized.lastIndexOf('.') + 1);
  if (normalized.startsWith('http.')) return HTTP_CONFIG_RESETS.get(suffix);
  if (normalized.startsWith('credential.')) return CREDENTIAL_CONFIG_RESETS.get(suffix);
  return undefined;
};

type TransportOptions = NetworkInputs<
  'pathImpl' | 'platform' | 'inheritedEnv' | 'credentialResolver' | 'validateGitTransportContext',
  'credentialBroker' | 'contributorProvenance' | 'sourceControlProviders' | 'enumerateManagedConfigKeys' | 'resolveChangeRequestSource'
>;

export type NetworkTransport = ReturnType<typeof createNetworkTransport>;

export function createNetworkTransport({
  pathImpl, platform, inheritedEnv, credentialResolver, validateGitTransportContext, credentialBroker,
  contributorProvenance, sourceControlProviders, enumerateManagedConfigKeys, resolveChangeRequestSource,
}: TransportOptions, {
  run, managedGitEnvironment, resolveRefImpl, resolveRemoteFetchMappingImpl,
}: Pick<NetworkCommands, 'run' | 'managedGitEnvironment' | 'resolveRefImpl' | 'resolveRemoteFetchMappingImpl'>) {
  let brokerStart: Promise<void> | null = null;
  const startBroker = () => {
    credentialBroker ??= createGitCredentialBroker();
    brokerStart ??= credentialBroker.start().catch((error) => {
      brokerStart = null;
      throw error;
    });
    return brokerStart;
  };

  const safeRevoke = async (context: LeasedTransportContext | undefined, operationId: string) => {
    let cleanupFailed = false;
    try {
      if (context && await context.revoke() === false) cleanupFailed = true;
    } catch {
      cleanupFailed = true;
    }
    try { credentialBroker?.revoke(operationId); } catch { void 0; }
    return cleanupFailed;
  };

  const enumerateManagedConfigKeysImpl = enumerateManagedConfigKeys ?? (async (plan: TransportPlan, controls: ExecutionControls, deadline: number, env: NodeJS.ProcessEnv) => {
    const result = await run({
      cwd: plan.directory ?? pathImpl.dirname(occupied(plan.destination)),
      args: ['config', '--includes', '--name-only', '--get-regexp', plan.transportMode === 'anonymous' ? '^(http|credential|url)\\.' : '^(http|credential)\\.'],
      requireCompleteOutput: true,
      env,
      controls,
      deadline,
    });
    if (result.code !== 0 && result.code !== 1) {
      throw operationError('STALE_CONFIG', 'Managed Git transport configuration is unavailable', 409);
    }
    return result.stdout.split(/\r?\n/).filter(Boolean);
  });

  const mergedTransportRevision = async (plan: ExistingPlan, controls: ExecutionControls, deadline: number) => {
    let authority;
    try {
      authority = await awaitPhase(() => validateGitTransportContext({
        directory: plan.directory,
        repositoryId: plan.target.repositoryId,
        bindingRevision: plan.target.bindingRevision,
        configRevision: plan.target.configRevision,
        remote: plan.target.remote.name,
        endpointKind: plan.endpointKind,
      }), controls, deadline);
    } catch (cause) {
      const error = errorFields(cause);
      if (error?.cancelled || error?.timedOut) throw cause;
      throw operationError(authorityCode(error), 'Git network operation authority changed', error?.status ?? 409);
    }
    return authority.transportRevision;
  };

  const revalidate = async (plan: ExistingPlan, controls: ExecutionControls, deadline: number) => {
    if (plan.contributorAuthority) {
      const record = await awaitPhase(() => occupied(contributorProvenance).read(plan.directory), controls, deadline);
      if (record.worktreeId !== plan.contributorAuthority.worktreeId
        || record.revision !== plan.contributorAuthority.revision
        || record.provenance?.kind !== 'contributor-fork') {
        throw operationError('STALE_CONFIG', 'Contributor worktree provenance changed', 409);
      }
    }
    let authority;
    try {
      authority = await awaitPhase(() => validateGitTransportContext({
        directory: plan.directory,
        repositoryId: plan.target.repositoryId,
        bindingRevision: plan.target.bindingRevision,
        configRevision: plan.target.configRevision,
        remote: plan.target.remote.name,
        endpointKind: plan.endpointKind,
      }), controls, deadline);
    } catch (cause) {
      const error = errorFields(cause);
      if (error?.cancelled || error?.timedOut) throw cause;
      throw operationError(authorityCode(error), 'Git network operation authority changed', error?.status ?? 409);
    }
    if (authority.endpoint !== plan.rawEndpoint
      || authority.endpointFingerprint !== plan.target.remote.endpoint.fingerprint
      || authority.transportMode !== plan.transportMode
      || authority.transportRevision !== plan.transportRevision
      || (authority.credentialId ?? null) !== (plan.credentialId ?? null)) {
      throw operationError('REMOTE_CHANGED', 'Git remote or transport binding changed', 409);
    }
    if (plan.changeReviewRemote && !isChangeReviewRemote(authority, sourceControlProviders)) {
      throw operationError('REMOTE_CHANGED', 'The remote is no longer a change host\'s primary remote', 409);
    }
    if (plan.sourceSha) {
      const sourceSha = String(await awaitPhase(
        () => resolveRefImpl(plan.directory, occupied(plan.target.sourceRef), { controls, deadline }), controls, deadline,
      )).toLowerCase();
      if (!SHA_PATTERN.test(sourceSha) || sourceSha !== plan.sourceSha) {
        throw operationError('STALE_CONFIG', 'Git source ref changed after planning', 409);
      }
    }
    if (plan.target.operation === 'fetch' && plan.target.fetchScope === 'remote') {
      const output = await awaitPhase(
        () => resolveRemoteFetchMappingImpl(plan.directory, plan.target.remote.name, { controls, deadline }), controls, deadline,
      );
      if (output !== `${plan.fetchRefspec}\0`) {
        throw operationError('STALE_CONFIG', 'Remote Fetch mapping changed after planning', 409);
      }
    }
  };

  const revalidateContributorSource = async (plan: ContributorPlan, controls: ExecutionControls, deadline: number) => {
    if (!(resolveChangeRequestSource instanceof Function)) {
      throw operationError('RUNTIME_UNSUPPORTED', 'Contributor source resolution is unavailable', 501);
    }
    let current;
    try {
      current = await awaitPhase(() => resolveChangeRequestSource(plan.sourceRequest), controls, deadline);
    } catch (cause) {
      const error = errorFields(cause);
      if (error?.status === 409 || String(error?.code || '').includes('STALE')
        || String(error?.code || '').includes('BINDING')) {
        throw operationError('STALE_CONFIG', 'Change request source authority changed', 409);
      }
      if (error?.code === 'MALFORMED_PROVIDER_RESPONSE') {
        throw operationError('UNKNOWN', 'Change request source response was invalid', 502);
      }
      throw cause;
    }
    if (contributorFields(contributorFields(current).context).repositoryId !== plan.sourceAuthority.repositoryId
      || contributorFields(contributorFields(current).context).bindingRevision !== plan.sourceAuthority.bindingRevision
      || contributorFields(contributorFields(current).context).accountId !== plan.sourceAuthority.accountId
      || contributorFields(contributorFields(current).context).instance !== plan.sourceAuthority.instance
      || contributorFields(contributorFields(current).context).primaryRemote !== plan.sourceAuthority.primaryRemote
      || contributorFields(contributorFields(current).sourceProject).id !== plan.sourceAuthority.sourceProjectId
      || contributorFields(current).headSha !== plan.expectedSha || contributorFields(current).headRef !== plan.target.sourceRef
      || contributorFields(current).endpoint !== plan.rawEndpoint) {
      throw operationError('STALE_CONFIG', 'Change request source changed', 409);
    }
  };

  const transport = async (plan: TransportPlan, controls: ExecutionControls, deadline: number): Promise<LeasedTransportContext> => {
    const anonymous = plan.transportMode === 'anonymous';
    if (anonymous && (plan.credentialId !== undefined || !['fetch', 'pull', 'clone'].includes(plan.target.operation))) {
      throw operationError('INVALID_REQUEST', 'Anonymous Git transport is read-only and credential-free', 400);
    }
    if (anonymous && normalizeGitRemoteEndpoint(plan.rawEndpoint).protocol !== 'https') {
      throw operationError('RUNTIME_UNSUPPORTED', 'Anonymous Git transport requires HTTPS', 501);
    }
    if (plan.transportMode === 'system') return {
      env: { ...inheritedEnv }, configArgs: [], revoke: async () => { }, secrets: [],
    };
    let credential: Extract<Awaited<ReturnType<NonNullable<NetworkOperationsOptions['credentialResolver']>['resolve']>>, { mode: 'managed' }> | undefined;
    try {
      if (!anonymous) credential = managedCredential(await awaitPhase(() => occupied(credentialResolver).resolve({
        mode: 'managed',
        credentialId: plan.credentialId,
        endpoint: normalizeGitRemoteEndpoint(occupied(plan.rawEndpoint)),
        operationId: plan.operationId,
        deadline,
        controls,
      }), controls, deadline));
    } catch (cause) {
      const error = errorFields(cause);
      if (error?.cancelled || error?.timedOut || error?.code === 'CANCELLED' || error?.code === 'TIMEOUT') throw cause;
      throw operationError('AUTHENTICATION_REQUIRED', 'Managed Git credential is unavailable', 409);
    }
    const env = await managedGitEnvironment();
    if (anonymous || occupied(credential).transport === 'https') {
      for (const name of Object.keys(env)) {
        if (['HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'HOMEDRIVE', 'HOMEPATH'].includes(name.toUpperCase())) delete env[name];
      }
      env.HOME = env.USERPROFILE = env.XDG_CONFIG_HOME = platform === 'win32' ? 'NUL' : '/dev/null';
    }
    if (anonymous) {
      env.GIT_ALLOW_PROTOCOL = 'https';
      env.GIT_NO_LAZY_FETCH = '1';
      env.GIT_LFS_SKIP_SMUDGE = '1';
    }
    const configArgs = [
      '-c', 'core.askPass=',
      '-c', 'credential.helper=',
      '-c', 'http.followRedirects=false',
      '-c', `core.hooksPath=${platform === 'win32' ? 'NUL' : '/dev/null'}`,
    ];
    if (anonymous || occupied(credential).transport === 'https') {
      const configuredKeys = await awaitPhase(
        () => enumerateManagedConfigKeysImpl(plan, controls, deadline, env), controls, deadline,
      );
      if (anonymous && configuredKeys.some((key) => /^url\./i.test(key))) {
        throw operationError('RUNTIME_UNSUPPORTED', 'Anonymous transport does not support repository URL rewrites', 501);
      }
      if (isContributorTransport(plan)) await revalidateContributorSource(plan, controls, deadline);
      else if (plan.target.operation !== 'clone') await revalidate(existingTransport(plan), controls, deadline);
      const endpointHttpConfig = `http.${plan.rawEndpoint}`;
      configArgs.push(
        '-c', 'http.proxy=',
        '-c', 'http.sslVerify=true',
        '-c', 'http.extraHeader=',
        '-c', 'http.cookieFile=',
        '-c', 'http.saveCookies=false',
        '-c', 'http.emptyAuth=false',
        '-c', 'http.delegation=none',
        '-c', 'http.sslAutoClientCert=false',
        '-c', 'credential.username=',
        '-c', 'credential.interactive=false',
        '-c', 'submodule.recurse=false',
        '-c', 'fetch.recurseSubmodules=false',
        '-c', `${endpointHttpConfig}.proxy=`,
        '-c', `${endpointHttpConfig}.sslVerify=true`,
        '-c', `${endpointHttpConfig}.followRedirects=false`,
        '-c', `${endpointHttpConfig}.extraHeader=`,
        '-c', `${endpointHttpConfig}.cookieFile=`,
        '-c', `${endpointHttpConfig}.saveCookies=false`,
        '-c', `${endpointHttpConfig}.emptyAuth=false`,
        '-c', `${endpointHttpConfig}.delegation=none`,
        '-c', `${endpointHttpConfig}.sslAutoClientCert=false`,
      );
      for (const key of configuredKeys) {
        const reset = configResetValue(key);
        if (reset !== undefined) configArgs.push('-c', `${key}=${reset}`);
      }
      if (anonymous) return { env, configArgs, revoke: async () => true, secrets: [] };
      const httpsCredential = requireHttpsCredential(credential);
      await awaitPhase(startBroker, controls, deadline);
      const lease = occupied(credentialBroker).issue({
        operationId: plan.operationId,
        credential: httpsCredential,
        endpointAliases: plan.auxiliaryKind === 'lfs' ? gitLfsCredentialEndpointAliases(httpsCredential.allowedEndpoint, plan.lfsDerivedFromRemote) : [],
      });
      if (httpsCredential.actor) controls.updateTransportMetadata(httpsCredential.actor, plan.transportRole);
      configArgs.push(...lease.gitConfigArgs);
      Object.assign(env, lease.env);
      return {
        env,
        configArgs,
        revoke: async () => { try { lease.revoke(); return true; } catch { return false; } },
        secrets: [httpsCredential.password, ...(lease.redactionSecrets ?? [])],
      };
    }
    if (occupied(credential).transport !== 'ssh') {
      throw operationError('AUTHENTICATION_REQUIRED', 'Managed Git credential is unavailable', 409);
    }
    const sshCredential = requireSshCredential(credential);
    env.OHPICHAMBER_GIT_SSH_KEY = sshCredential.key.privateKeyPath;
    Object.assign(env, sshCredential.key.askpassEnv);
    env.GIT_SSH_COMMAND = helperShellCommand(SSH_WRAPPER_PATH);
    env.GIT_SSH_VARIANT = 'ssh';
    controls.updateTransportMetadata({ fingerprint: sshCredential.key.fingerprint }, plan.transportRole);
    return {
      env,
      configArgs,
      revoke: async () => {
        try { return sshCredential.key.cleanup ? await sshCredential.key.cleanup() : true; } catch { return false; }
      },
      secrets: [sshCredential.key.sourcePath, sshCredential.key.privateKeyPath,
      ...(sshCredential.key.askpassEnv ? [sshCredential.key.askpassEnv.OHPICHAMBER_GIT_SSH_PASSPHRASE] : [])],
    };
  };

  return { transport, safeRevoke, revalidate, revalidateContributorSource, mergedTransportRevision };
}
