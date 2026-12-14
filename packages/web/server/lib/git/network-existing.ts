import { isString } from '../shared/guards.js';
import {
  CLEANUP_TIMEOUT_MS, SHA_PATTERN, occupied, errorFields, requiredErrorFields, knownErrorCode, rethrow,
  operationError, publicError, terminal, cancellationResult, phaseError, awaitPhase,
} from './network-execution.js';
import { probePullRebaseConflict } from './network-rebase-probe.js';
import { createGitRedactor } from './redaction.js';
import { withGitRepositoryMutationQueue } from './repository-context.js';
import type { JsonValue } from '../shared/json-values.js';
import type { NetworkAuxiliary } from './network-auxiliary.js';
import type { NetworkCommands } from './network-commands.js';
import type {
  CheckoutHydration, Completion, ContributorPlan, ExecutionControls, ExistingPlan, LeasedTransportContext,
  PublicFailure, SyncPlan, TransportContext,
} from './network-execution-contracts.js';
import type { NetworkInputs } from './network-execution.js';
import type { NetworkHydration } from './network-hydration.js';
import type { EndpointDisplay } from './network-plan-contracts.js';
import type { NetworkTransport } from './network-transport.js';

const stringInvariant = (value: JsonValue | undefined) => {
  if (!isString(value)) throw new TypeError('Validated Git reference is missing');
  return value;
};
const hasNetworkRemote = (value: unknown): value is { name: string; endpoint: EndpointDisplay } => value !== null
  && typeof value === 'object' && 'name' in value && isString(value.name)
  && 'endpoint' in value && value.endpoint !== null && typeof value.endpoint === 'object'
  && 'displayUrl' in value.endpoint && isString(value.endpoint.displayUrl)
  && 'fingerprint' in value.endpoint && isString(value.endpoint.fingerprint);
const syncRemote = (value: JsonValue | undefined) => {
  if (!hasNetworkRemote(value)) throw new TypeError('Validated Git remote is missing');
  return value;
};

const singleRefFetchRefspec = (sourceRef: string, destinationRef: string) => (
  `${destinationRef.startsWith('refs/remotes/') ? '+' : ''}${sourceRef}:${destinationRef}`
);

const isLeaseConflict = (text: string) => /stale info|force-with-lease|rejected.*stale/i.test(text);

const REJECTED_LINE_RE = /^!\s*\[(?:remote )?rejected\]/;
const REMOTE_ERROR_LINE_RE = /^remote:\s*(?:error|fatal)\b/i;
const remoteRejection = (detail: string) => {
  const lines = [...new Set(detail.split('\n').map((line) => line.trim()).filter(Boolean))];
  const rejected = lines.filter((line) => REJECTED_LINE_RE.test(line));
  const errors = lines.filter((line) => REMOTE_ERROR_LINE_RE.test(line));
  return rejected.length || errors.length ? [...rejected, ...errors].slice(0, 12).join('\n') : null;
};
const leadWithRejection = (text: string) => remoteRejection(text) ?? text;

type ExistingOptions = NetworkInputs<
  'fsImpl' | 'pathImpl' | 'platform' | 'inheritedEnv' | 'timeoutMs',
  'mutationQueue' | 'inspectMergeState'
>;

export function createExistingExecutors(
  { fsImpl, pathImpl, platform, inheritedEnv, timeoutMs, mutationQueue, inspectMergeState }: ExistingOptions,
  { run, resolveRefImpl, resolveSymbolicRefImpl, commandResult, localIntegrationContext, managedGitEnvironment }:
    Pick<NetworkCommands, 'run' | 'resolveRefImpl' | 'resolveSymbolicRefImpl' | 'commandResult' | 'localIntegrationContext' | 'managedGitEnvironment'>,
  { revalidate, revalidateContributorSource, mergedTransportRevision, transport, safeRevoke }: NetworkTransport,
  prepareLfsPublication: NetworkAuxiliary['prepareLfsPublication'],
  hydrateIntegration: NetworkHydration['hydrateIntegration'],
) {
  const withMutationQueue = mutationQueue ?? withGitRepositoryMutationQueue;

  const revalidatePullHead = async (plan: { directory: string; destinationSha?: string; target: { destinationRef?: string } }, controls: ExecutionControls, deadline: number) => {
    const headRef = await awaitPhase(() => resolveSymbolicRefImpl(plan.directory, { controls, deadline }), controls, deadline);
    const headSha = await awaitPhase(() => resolveRefImpl(plan.directory, occupied(plan.target.destinationRef), { controls, deadline }), controls, deadline);
    if (headRef !== plan.target.destinationRef || String(headSha).toLowerCase() !== plan.destinationSha) {
      throw operationError('STALE_CONFIG', 'Checked out branch changed after pull planning', 409);
    }
  };
  const hasMergeState = inspectMergeState ?? (async (directory: string) => {
    const dotGit = pathImpl.join(directory, '.git');
    let gitDirectory = dotGit;
    const stats = await fsImpl.stat(dotGit);
    if (!stats.isDirectory()) {
      const contents = await fsImpl.readFile(dotGit, 'utf8');
      const match = contents.match(/^gitdir: (.+)\s*$/);
      if (!match) return false;
      gitDirectory = pathImpl.resolve(directory, occupied(match[1]));
    }
    for (const marker of ['rebase-merge', 'rebase-apply', 'MERGE_HEAD']) {
      try {
        await fsImpl.stat(pathImpl.join(gitDirectory, marker));
        return true;
      } catch (cause) {
        if (errorFields(cause)?.code !== 'ENOENT') throw cause;
      }
    }
    return false;
  });

  const trackingRefOf = (plan: ExistingPlan, remoteRef: string) => (remoteRef.startsWith('refs/heads/')
    ? `refs/remotes/${plan.target.remote.name}/${remoteRef.slice('refs/heads/'.length)}`
    : null);
  const recordRemoteTrackingRef = async (plan: ExistingPlan, controls: ExecutionControls, context: TransportContext | undefined, deadline: number, sha: string | null | undefined, remoteRef = plan.target.destinationRef) => {
    const trackingRef = trackingRefOf(plan, occupied(remoteRef));
    if (!trackingRef) return null;
    try {
      await commandResult(plan, controls, sha ? ['update-ref', trackingRef, sha] : ['update-ref', '-d', trackingRef], context, deadline);
      return sha ? trackingRef : null;
    } catch (cause) {
      const error = errorFields(cause);
      if (error?.cancelled || error?.timedOut || error?.code === 'CANCELLED' || error?.code === 'TIMEOUT') throw cause;
      return null;
    }
  };

  const pullRebaseArgs = (fetchedSha: string, trackingRef: string | null) => (trackingRef
    ? ['rebase', '--no-verify', '--no-autostash', '--fork-point', '--onto', fetchedSha, trackingRef]
    : ['rebase', '--no-verify', '--no-autostash', fetchedSha]);

  const refuseRemoteDefaultBranch = async (plan: ExistingPlan, controls: ExecutionControls, deadline: number) => {
    const probe = await transport(plan, controls, deadline);
    let output;
    try {
      output = await commandResult(plan, controls, ['ls-remote', '--symref', '--', occupied(plan.rawEndpoint), 'HEAD'], probe, deadline);
    } finally {
      if (await safeRevoke(probe, plan.operationId)) rethrow(operationError('UNKNOWN', 'Git credential cleanup failed', 500));
    }
    const defaultRef = /^ref: (\S+)\tHEAD$/m.exec(String(output.stdout))?.[1];
    if (defaultRef === plan.target.destinationRef) {
      throw operationError('INVALID_REQUEST', "The remote's default branch can't be deleted", 409);
    }
  };

  const probeRebaseConflictOutcome = async (directory: string, cause: unknown, integrationEnv: NodeJS.ProcessEnv | undefined) => {
    try {
      return await probePullRebaseConflict({ directory, error: cause, integrationEnv: integrationEnv ?? inheritedEnv, runGit: run });
    } catch (probeFailure) {
      console.warn('Git pull rebase conflict probe failed; classifying by the rebase output alone:', probeFailure instanceof Error ? probeFailure.message : probeFailure);
      return false;
    }
  };

  const executeExisting = async (plan: ExistingPlan, controls: ExecutionControls, deadline = Date.now() + timeoutMs): Promise<Completion> => {
    let context: LeasedTransportContext | undefined;
    let result: Completion | undefined;
    let temporaryRef: string | undefined;
    let integrationContext: TransportContext | undefined;
    let mergeStarted = false;
    let pushTransferred = false;
    let lfsUploaded = false;
    try {
      await revalidate(plan, controls, deadline);
      if (plan.target.operation === 'pull') await revalidatePullHead(plan, controls, deadline);
      await controls.markStepCompleted('validated');
      if (controls.isCancellationRequested()) result = cancellationResult(plan, controls, {});
      else {
        lfsUploaded = await prepareLfsPublication(plan, controls, deadline);
        if (plan.target.operation === 'delete-remote-branch') await refuseRemoteDefaultBranch(plan, controls, deadline);
        context = await transport(plan, controls, deadline);
        if (plan.transportMode === 'managed') await controls.markStepCompleted('authenticated');
        await revalidate(plan, controls, deadline);
        if (plan.target.operation === 'pull') await revalidatePullHead(plan, controls, deadline);
        if (controls.isCancellationRequested()) result = cancellationResult(plan, controls, {});
        else if (plan.target.operation === 'push' || plan.target.operation === 'delete-remote-branch') {
          const blocked = phaseError(controls, deadline);
          if (blocked) throw blocked;
          const lease = plan.target.forceWithLease
            ? [`--force-with-lease=${plan.target.destinationRef}:${plan.target.forceWithLease.expectedRemoteSha}`]
            : [];
          await commandResult(plan, controls, [
            'push', ...lease, '--', occupied(plan.rawEndpoint),
            plan.target.operation === 'delete-remote-branch'
              ? `:${plan.target.destinationRef}`
              : plan.pushRefspec ?? `${plan.sourceSha}:${plan.target.destinationRef}`,
          ], context, deadline, { transfer: true });
          pushTransferred = true;
          await controls.markStepCompleted('transferred');
          await withMutationQueue(plan.directory, async () => {
            await recordRemoteTrackingRef(plan, controls, context, deadline,
              plan.target.operation === 'delete-remote-branch' ? null : plan.sourceSha);
            if (plan.target.configureUpstream) {
              const localBranch = occupied(plan.target.sourceRef).slice('refs/heads/'.length);
              const remoteBranch = occupied(plan.target.destinationRef).slice('refs/heads/'.length);
              await commandResult(plan, controls, [
                'config', `branch.${localBranch}.remote`, plan.target.remote.name,
              ], context, deadline);
              await commandResult(plan, controls, [
                'config', `branch.${localBranch}.merge`, `refs/heads/${remoteBranch}`,
              ], context, deadline);
              await controls.markStepCompleted('updated-local-repository');
            }
          });
          result = { state: 'succeeded' };
        } else if (plan.target.operation === 'fetch' && plan.target.fetchScope === 'remote') {
          await commandResult(plan, controls, [
            'fetch', '--atomic', '--no-tags', '--no-prune', '--no-prune-tags', '--no-recurse-submodules', '--refmap=',
            '--', occupied(plan.rawEndpoint), occupied(plan.fetchRefspec),
          ], context, deadline, { transfer: true });
          await controls.markStepCompleted('transferred');
          result = { state: 'succeeded' };
        } else {
          temporaryRef = plan.target.operation === 'pull' ? `refs/ohpichamber/network/${plan.operationId}` : plan.target.destinationRef;
          await commandResult(plan, controls, [
            'fetch', '--no-tags', '--no-recurse-submodules',
            '--', occupied(plan.rawEndpoint), singleRefFetchRefspec(occupied(plan.target.sourceRef), occupied(temporaryRef)),
          ], context, deadline, { transfer: true });
          await controls.markStepCompleted('transferred');
          if (plan.target.operation === 'fetch') result = { state: 'succeeded' };
          else if (controls.isCancellationRequested()) result = cancellationResult(plan, controls, {});
          else {
            if (plan.transportMode === 'managed') {
              if (await safeRevoke(context, plan.operationId)) throw operationError('UNKNOWN', 'Git fetch credential cleanup failed', 500);
              context = undefined;
            }
            integrationContext = plan.transportMode !== 'system'
              ? await localIntegrationContext(plan.directory, controls, deadline) : context;
            await revalidate(plan, controls, deadline);
            await revalidatePullHead(plan, controls, deadline);
            const fetchedSha = String(await awaitPhase(
              () => resolveRefImpl(plan.directory, occupied(temporaryRef), { controls, deadline }), controls, deadline,
            )).trim();
            if (!SHA_PATTERN.test(fetchedSha)) throw operationError('STALE_CONFIG', 'Fetched ref is invalid', 409);
            await withMutationQueue(plan.directory, async () => {
              const trackingRef = await recordRemoteTrackingRef(plan, controls, integrationContext, deadline, fetchedSha, plan.target.sourceRef);
              mergeStarted = true;
              await controls.markIntegrationStarted();
              await commandResult(plan, controls, pullRebaseArgs(fetchedSha, trackingRef), integrationContext, deadline);
              mergeStarted = false;
              await controls.markStepCompleted('updated-local-repository');
            });
            result = { state: 'succeeded' };
            if (plan.transportMode !== 'system') {
              const hydrated = await hydrateIntegration(plan, controls, deadline);
              result = hydrated.state === 'succeeded' ? hydrated : { ...hydrated, state: hydrated.state === 'cancelled' ? 'cancelled' : 'partial' };
            }
          }
        }
      }
    } catch (cause) {
      const error = requiredErrorFields(cause);
      const output = `${error.stderr ?? ''}\n${error.stdout ?? ''}`;
      if (pushTransferred && plan.target.operation === 'push' && plan.target.configureUpstream) {
        result = terminal('partial', 'TRANSPORT_FAILED', 'Push succeeded, but local upstream configuration failed');
      } else if (plan.target.operation === 'push' && plan.target.forceWithLease && isLeaseConflict(output)) {
        result = terminal('conflicted', 'CONFLICT', 'Push force lease no longer matches the remote ref');
      } else if (plan.target.operation === 'pull' && mergeStarted
        && await probeRebaseConflictOutcome(plan.directory, cause, integrationContext?.env)) {
        result = terminal('conflicted', 'CONFLICT', 'Pull left conflicts in the local repository; resolve them and continue the rebase');
      } else if (mergeStarted && (error.cancelled || error.timedOut || controls.isCancellationRequested())) {
        let mergeInProgress = false;
        try { mergeInProgress = await hasMergeState(plan.directory); } catch { void 0; }
        result = mergeInProgress
          ? terminal('conflicted', 'CONFLICT', 'Pull was interrupted with an active merge state')
          : terminal('outcome-unknown', 'OUTCOME_UNKNOWN', 'Pull integration was interrupted; the local outcome is unknown');
      } else if (error.cancelled || error.timedOut || controls.isCancellationRequested()) {
        result = cancellationResult(plan, controls, error);
      } else {
        const code = [
          'STALE_REPOSITORY', 'STALE_BINDING', 'STALE_CONFIG', 'REMOTE_CHANGED',
          'AUTHENTICATION_REQUIRED', 'AUTHENTICATION_FAILED', 'GIT_LFS_CLIENT_MISSING', 'INVALID_REQUEST', 'RUNTIME_UNSUPPORTED', 'UNKNOWN',
        ].some((code) => code === error.code) ? knownErrorCode(error.code) : 'TRANSPORT_FAILED';
        result = terminal(code.startsWith('STALE_') || code === 'REMOTE_CHANGED' ? 'conflicted' : 'failed', code,
          `${lfsUploaded ? 'LFS objects were uploaded, but Git ref publication failed. ' : ''}${leadWithRejection(createGitRedactor({ secrets: [...(context?.secrets ?? []), plan.directory] }).error(cause))}`);
      }
    }

    let cleanupFailed = false;
    if (temporaryRef && plan.target.operation === 'pull') {
      try {
        const cleanupContext = integrationContext ?? context ?? {
          env: { ...await managedGitEnvironment(), GIT_ALLOW_PROTOCOL: '', GIT_NO_LAZY_FETCH: '1' },
          configArgs: ['-c', `core.hooksPath=${platform === 'win32' ? 'NUL' : '/dev/null'}`], secrets: [],
        };
        await commandResult(plan, controls, ['update-ref', '-d', temporaryRef], cleanupContext,
          Date.now() + CLEANUP_TIMEOUT_MS, { localRefCleanup: true });
      } catch {
        cleanupFailed = true;
      }
    }
    cleanupFailed = await safeRevoke(context, plan.operationId) || cleanupFailed;
    if (cleanupFailed && result?.state === 'succeeded') {
      return terminal('failed', 'UNKNOWN', 'Git network operation cleanup failed');
    }
    return result ?? terminal('failed', 'UNKNOWN', 'Git network operation failed');
  };

  const executeSync = async (plan: SyncPlan, controls: ExecutionControls, deadline = Date.now() + timeoutMs) => {
    const results = new Map<string, { step: string; status: string; error?: PublicFailure }>();
    let activeStep = 'fetch';
    let context: LeasedTransportContext | undefined;
    let mergeStarted = false;
    let pullIntegrationEnv: NodeJS.ProcessEnv | undefined;
    let hydration: CheckoutHydration | undefined;
    let lfsUploaded = false;
    const step = (name: string, status: string, error?: PublicFailure) => {
      const value: NonNullable<Completion['stepResults']>[number] = { step: name, status };
      if (error) value.error = error;
      results.set(name, value);
    };
    const completion = (state: string, error?: PublicFailure) => {
      const value: Completion = {
        state,
        stepResults: ['fetch', 'pull', 'push'].map((name) => results.get(name) ?? { step: name, status: 'skipped' }),
      };
      if (error) value.error = error;
      if (hydration) value.hydration = hydration;
      return value;
    };
    const syncPlan = (role: 'fetch' | 'push') => ({
      ...plan[role],
      operationId: plan.operationId,
      transportRole: role,
      target: {
        ...plan[role].target, remote: syncRemote(plan[role].target.remote),
        sourceRef: stringInvariant(plan[role].target.sourceRef), destinationRef: stringInvariant(plan[role].target.destinationRef)
      },
    });
    const fetchPlan = syncPlan('fetch');
    let pushPlan = syncPlan('push');
    const headPlan = {
      directory: plan.directory,
      destinationSha: plan.destinationSha,
      target: { destinationRef: plan.target.pull.destinationRef },
    };
    try {
      await revalidate(fetchPlan, controls, deadline);
      await revalidatePullHead(headPlan, controls, deadline);
      await controls.markStepCompleted('validated');
      context = await transport(fetchPlan, controls, deadline);
      if (fetchPlan.transportMode === 'managed') await controls.markStepCompleted('authenticated');
      await revalidate(fetchPlan, controls, deadline);
      await revalidatePullHead(headPlan, controls, deadline);
      await commandResult(fetchPlan, controls, [
        'fetch', '--no-tags', '--no-recurse-submodules', '--', fetchPlan.rawEndpoint,
        singleRefFetchRefspec(fetchPlan.target.sourceRef, fetchPlan.target.destinationRef),
      ], context, deadline, { transfer: true, transferRole: 'fetch' });
      await controls.markStepCompleted('transferred');
      if (await safeRevoke(context, plan.operationId)) {
        throw operationError('UNKNOWN', 'Git fetch credential cleanup failed', 500);
      }
      context = undefined;
      step('fetch', 'succeeded');

      activeStep = 'pull';
      const blockedPull = phaseError(controls, deadline);
      if (blockedPull) throw blockedPull;
      const integrationContext = await localIntegrationContext(plan.directory, controls, deadline);
      pullIntegrationEnv = integrationContext.env;
      await revalidate(fetchPlan, controls, deadline);
      await revalidatePullHead(headPlan, controls, deadline);
      const fetchedSha = String(await awaitPhase(
        () => resolveRefImpl(plan.directory, fetchPlan.target.destinationRef, { controls, deadline }), controls, deadline,
      )).trim();
      if (!SHA_PATTERN.test(fetchedSha)) throw operationError('STALE_CONFIG', 'Fetched ref is invalid', 409);
      const headBefore = String(await awaitPhase(
        () => resolveRefImpl(plan.directory, headPlan.target.destinationRef, { controls, deadline }), controls, deadline,
      )).trim().toLowerCase();
      await withMutationQueue(plan.directory, async () => {
        mergeStarted = true;
        await controls.markIntegrationStarted();
        const fetchedTrackingRef = fetchPlan.target.destinationRef.startsWith('refs/remotes/') ? fetchPlan.target.destinationRef : null;
        await commandResult(fetchPlan, controls, pullRebaseArgs(fetchedSha, fetchedTrackingRef), integrationContext, deadline);
        mergeStarted = false;
        await controls.markStepCompleted('updated-local-repository');
      });
      const hydrated = await hydrateIntegration(fetchPlan, controls, deadline);
      hydration = hydrated.hydration;
      if (hydrated.state !== 'succeeded') {
        step('pull', hydrated.state === 'cancelled' ? 'cancelled' : 'failed', hydrated.error);
        return completion(hydrated.state === 'cancelled' ? 'cancelled' : 'partial', hydrated.error);
      }
      const headAfter = String(await awaitPhase(
        () => resolveRefImpl(plan.directory, headPlan.target.destinationRef, { controls, deadline }), controls, deadline,
      )).trim().toLowerCase();
      step('pull', headAfter === headBefore ? 'skipped' : 'succeeded');

      activeStep = 'push';
      const blockedPush = phaseError(controls, deadline);
      if (blockedPush) throw blockedPush;
      const pushSha = String(await awaitPhase(
        () => resolveRefImpl(plan.directory, pushPlan.target.sourceRef, { controls, deadline }), controls, deadline,
      )).toLowerCase();
      if (!SHA_PATTERN.test(pushSha)) throw operationError('STALE_CONFIG', 'Git push source ref is invalid', 409);
      if (pushSha === fetchedSha.toLowerCase() && !pushPlan.target.forceWithLease
        && pushPlan.rawEndpoint === fetchPlan.rawEndpoint
        && pushPlan.target.destinationRef === fetchPlan.target.sourceRef) {
        step('push', 'skipped');
        return completion('succeeded');
      }
      pushPlan = { ...pushPlan, sourceSha: pushSha };
      pushPlan = { ...pushPlan, transportRevision: await mergedTransportRevision(pushPlan, controls, deadline) };
      await revalidate(pushPlan, controls, deadline);
      lfsUploaded = await prepareLfsPublication(pushPlan, controls, deadline);
      await revalidate(pushPlan, controls, deadline);
      context = await transport(pushPlan, controls, deadline);
      if (pushPlan.transportMode === 'managed') await controls.markStepCompleted('authenticated');
      await revalidate(pushPlan, controls, deadline);
      const lease = pushPlan.target.forceWithLease
        ? [`--force-with-lease=${pushPlan.target.destinationRef}:${pushPlan.target.forceWithLease.expectedRemoteSha}`]
        : [];
      await commandResult(pushPlan, controls, [
        'push', ...lease, '--', pushPlan.rawEndpoint, `${pushSha}:${pushPlan.target.destinationRef}`,
      ], context, deadline, { transfer: true, transferRole: 'push' });
      await withMutationQueue(plan.directory, () => recordRemoteTrackingRef(pushPlan, controls, context, deadline, pushSha));
      if (await safeRevoke(context, plan.operationId)) {
        throw operationError('UNKNOWN', 'Git push credential cleanup failed', 500);
      }
      context = undefined;
      step('push', 'succeeded');
      return completion('succeeded');
    } catch (cause) {
      const cleanupFailed = await safeRevoke(context, plan.operationId);
      const error = requiredErrorFields(cause);
      const output = `${error.stderr ?? ''}\n${error.stdout ?? ''}`;
      const redacted = leadWithRejection(createGitRedactor({
        secrets: [...(context?.secrets ?? []), plan.directory],
      }).error(cause));
      if (activeStep === 'pull' && mergeStarted
        && await probeRebaseConflictOutcome(plan.directory, cause, pullIntegrationEnv)) {
        const publicFailure = publicError('CONFLICT', 'Sync pull left conflicts in the local repository; resolve them and continue the rebase');
        step('pull', 'conflicted', publicFailure);
        return completion('conflicted', publicFailure);
      }
      if (activeStep === 'pull' && mergeStarted
        && (error.cancelled || error.timedOut || controls.isCancellationRequested())) {
        let mergeInProgress = false;
        try { mergeInProgress = await hasMergeState(plan.directory); } catch { void 0; }
        if (mergeInProgress) {
          const publicFailure = publicError('CONFLICT', 'Sync pull was interrupted with an active merge state');
          step('pull', 'conflicted', publicFailure);
          return completion('conflicted', publicFailure);
        }
        const publicFailure = publicError('OUTCOME_UNKNOWN', 'Sync pull integration was interrupted; the local outcome is unknown');
        step('pull', 'cancelled', publicFailure);
        return completion('outcome-unknown', publicFailure);
      }
      if (error.cancelled || error.timedOut || controls.isCancellationRequested()) {
        const unknownPush = activeStep === 'push' && controls.hasTransferStarted('push');
        const publicFailure = publicError(unknownPush ? 'OUTCOME_UNKNOWN' : (error.timedOut ? 'TIMEOUT' : 'CANCELLED'),
          unknownPush
            ? 'Sync push was interrupted after it started; the remote outcome is unknown'
            : error.timedOut ? 'Git sync operation timed out' : 'Git sync operation was cancelled');
        step(activeStep, 'cancelled', publicFailure);
        return completion(unknownPush ? 'outcome-unknown' : 'cancelled', publicFailure);
      }
      if (activeStep === 'push' && pushPlan.target.forceWithLease && isLeaseConflict(output)) {
        const publicFailure = publicError('CONFLICT', 'Sync push force lease no longer matches the remote ref');
        step('push', 'conflicted', publicFailure);
        return completion('conflicted', publicFailure);
      }
      const code = cleanupFailed ? 'UNKNOWN' : [
        'STALE_REPOSITORY', 'STALE_BINDING', 'STALE_CONFIG', 'REMOTE_CHANGED',
        'AUTHENTICATION_REQUIRED', 'AUTHENTICATION_FAILED', 'GIT_LFS_CLIENT_MISSING', 'INVALID_REQUEST', 'UNKNOWN',
      ].some((code) => code === error.code) ? knownErrorCode(error.code) : 'TRANSPORT_FAILED';
      const publicFailure = publicError(code, cleanupFailed ? 'Git sync operation cleanup failed'
        : `${lfsUploaded ? 'LFS objects were uploaded, but Git ref publication failed. ' : ''}${redacted}`);
      const status = code.startsWith('STALE_') || code === 'REMOTE_CHANGED' ? 'conflicted' : 'failed';
      step(activeStep, status, publicFailure);
      if (status === 'conflicted') return completion('conflicted', publicFailure);
      const partial = results.get('fetch')?.status === 'succeeded';
      return completion(partial ? 'partial' : 'failed', partial && ['GIT_LFS_CLIENT_MISSING', 'INVALID_REQUEST'].includes(code)
        ? publicError('TRANSPORT_FAILED', publicFailure.message) : publicFailure);
    }
  };

  const executeContributorFetch = async (plan: ContributorPlan, controls: ExecutionControls, deadline = Date.now() + timeoutMs) => {
    let context;
    try {
      await revalidateContributorSource(plan, controls, deadline);
      await controls.markStepCompleted('validated');
      context = await transport(plan, controls, deadline);
      await controls.markStepCompleted('authenticated');
      await revalidateContributorSource(plan, controls, deadline);
      await commandResult(plan, controls, [
        'fetch', '--no-tags', '--', plan.rawEndpoint, singleRefFetchRefspec(plan.target.sourceRef, plan.target.destinationRef),
      ], context, deadline, { transfer: true });
      await controls.markStepCompleted('transferred');
      const fetchedSha = String(await awaitPhase(
        () => resolveRefImpl(plan.directory, plan.target.destinationRef, { controls, deadline }), controls, deadline,
      )).toLowerCase();
      if (fetchedSha !== plan.expectedSha) throw operationError('STALE_CONFIG', 'Fetched change request head did not match', 409);
      return { state: 'succeeded' };
    } catch (cause) {
      const error = requiredErrorFields(cause);
      if (error.cancelled || error.timedOut || controls.isCancellationRequested()) return cancellationResult(plan, controls, error);
      if (error.code === 'STALE_CONFIG') return terminal('conflicted', 'STALE_CONFIG', error.message);
      if (error.code === 'RUNTIME_UNSUPPORTED') return terminal('failed', 'RUNTIME_UNSUPPORTED', error.message);
      if (error.code === 'UNKNOWN') return terminal('failed', 'UNKNOWN', 'Change request source resolution failed');
      if (error.code === 'TRANSPORT_FAILED') return terminal('failed', 'TRANSPORT_FAILED', error.message);
      return terminal('failed', 'AUTHENTICATION_REQUIRED',
        'The selected account does not authorize the change request head repository');
    } finally {
      await safeRevoke(context, plan.operationId);
    }
  };

  return { executeExisting, executeSync, executeContributorFetch };
}
