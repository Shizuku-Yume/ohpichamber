import { birthtimeHoldsStill } from './directory-birthtime.js';
import { directoryIdentity } from './network-checkout.js';
import {
  occupied, errorFields, requiredErrorFields, operationError, publicError, terminal, cancellationResult,
  phaseError, awaitPhase, awaitMutation,
} from './network-execution.js';
import { createGitRedactor } from './redaction.js';
import type { NetworkCheckout } from './network-checkout.js';
import type { NetworkCommands } from './network-commands.js';
import type {
  ClonePlan, Completion, CopiedCheckoutEntry, ExecutionControls, LeasedTransportContext,
} from './network-execution-contracts.js';
import type { NetworkInputs } from './network-execution.js';
import type { NetworkHydration } from './network-hydration.js';
import type { NetworkTransport } from './network-transport.js';

type CloneOptions = NetworkInputs<
  'fsImpl' | 'pathImpl' | 'timeoutMs',
  'resolveGitIdentity' | 'applyGitIdentity' | 'bindClonedRepository'
>;

export function createCloneExecutor(
  { fsImpl, pathImpl, timeoutMs, resolveGitIdentity, applyGitIdentity, bindClonedRepository }: CloneOptions,
  { commandResult, localGit }: Pick<NetworkCommands, 'commandResult' | 'localGit'>,
  { transport, safeRevoke }: Pick<NetworkTransport, 'transport' | 'safeRevoke'>,
  { copyCheckout, checkoutMatches, quarantineAndClean }: Pick<NetworkCheckout, 'copyCheckout' | 'checkoutMatches' | 'quarantineAndClean'>,
  hydrateCheckout: NetworkHydration['hydrateCheckout'],
) {
  return async (plan: ClonePlan, controls: ExecutionControls, deadline = Date.now() + timeoutMs) => {
    let temporaryIdentity: string | undefined;
    let destinationIdentity: string | undefined;
    let birthtimeHolds = false;
    let context: LeasedTransportContext | undefined;
    let result: Completion | undefined;
    let cleanupFailed = false;
    const copiedEntries: CopiedCheckoutEntry[] = [];
    let checkoutPublished = false;
    try {
      await awaitMutation(() => fsImpl.mkdir(pathImpl.dirname(plan.destination), { recursive: true }), controls, deadline);
      await awaitMutation(() => fsImpl.mkdir(plan.temporaryDirectory), controls, deadline, async () => {
        birthtimeHolds = await birthtimeHoldsStill(fsImpl, pathImpl, plan.temporaryDirectory);
        temporaryIdentity = directoryIdentity(await fsImpl.stat(plan.temporaryDirectory), birthtimeHolds);
      });
      await controls.markStepCompleted('validated');
      if (controls.isCancellationRequested()) result = cancellationResult(plan, controls, {});
      else {
        context = await transport(plan, controls, deadline);
        if (plan.transportMode === 'managed') await controls.markStepCompleted('authenticated');
        await commandResult({ ...plan, directory: pathImpl.dirname(plan.destination) }, controls, [
          'clone', '--no-checkout', '--', occupied(plan.rawEndpoint), plan.temporaryDirectory,
        ], { ...context, env: { ...context.env, GIT_LFS_SKIP_SMUDGE: '1' } }, deadline, { transfer: true });
        await controls.markStepCompleted('transferred');
        if (directoryIdentity(await awaitPhase(() => fsImpl.stat(plan.temporaryDirectory), controls, deadline), birthtimeHolds) !== temporaryIdentity) {
          throw operationError('CONFLICT', 'Clone temporary directory ownership changed', 409);
        }
        if (controls.isCancellationRequested()) result = cancellationResult(plan, controls, {});
        else {
          if (plan.gitIdentityId) {
            if (resolveGitIdentity instanceof Function) {
              const profile = await awaitPhase(() => resolveGitIdentity(occupied(plan.gitIdentityId)), controls, deadline);
              if (!profile?.userName || !profile?.userEmail) throw operationError('RUNTIME_UNSUPPORTED', 'Git identity application is unavailable', 501);
              await commandResult({ ...plan, directory: plan.temporaryDirectory }, controls,
                ['config', '--local', 'user.name', profile.userName], context, deadline);
              await commandResult({ ...plan, directory: plan.temporaryDirectory }, controls,
                ['config', '--local', 'user.email', profile.userEmail], context, deadline);
            } else if (applyGitIdentity instanceof Function) {
              await awaitMutation(() => applyGitIdentity(plan.temporaryDirectory, occupied(plan.gitIdentityId)), controls, deadline);
            } else {
              throw operationError('RUNTIME_UNSUPPORTED', 'Git identity application is unavailable', 501);
            }
          }
          if (controls.isCancellationRequested()) result = cancellationResult(plan, controls, {});
          else {
            if (await safeRevoke(context, plan.operationId)) {
              throw operationError('UNKNOWN', 'Clone credential cleanup failed', 500);
            }
            context = undefined;
            await localGit(plan.temporaryDirectory, ['checkout', '--force'], controls, deadline, { disableLfsFilters: true });
            const hydration = await hydrateCheckout({
              ...plan,
              directory: plan.temporaryDirectory,
              parentEndpoint: plan.rawEndpoint,
              parentRemoteName: 'origin',
            }, controls, deadline);
            if (hydration.status === 'cancelled') {
              const unsupported = [...hydration.submodules, ...hydration.lfs].find((entry) => entry.error?.code === 'RUNTIME_UNSUPPORTED');
              const failure = unsupported?.error ?? publicError(
                controls.isCancellationRequested() ? 'CANCELLED' : 'TIMEOUT', 'Checkout hydration was cancelled',
              );
              result = { state: 'cancelled', error: failure, hydration };
              throw Object.assign(new Error(failure.message), { hydrationHandled: true });
            }
            await awaitMutation(() => fsImpl.mkdir(plan.destination), controls, deadline, async () => {
              destinationIdentity = directoryIdentity(await fsImpl.stat(plan.destination), birthtimeHolds);
            });
            if (directoryIdentity(await awaitPhase(() => fsImpl.stat(plan.temporaryDirectory), controls, deadline), birthtimeHolds) !== temporaryIdentity) {
              throw operationError('CONFLICT', 'Clone temporary directory ownership changed', 409);
            }
            await copyCheckout(plan.temporaryDirectory, plan.destination, copiedEntries, controls, deadline, birthtimeHolds);
            if (directoryIdentity(await awaitPhase(() => fsImpl.lstat(plan.destination), controls, deadline), birthtimeHolds) !== destinationIdentity) {
              throw operationError('CONFLICT', 'Clone destination ownership changed', 409);
            }
            checkoutPublished = true;
            await controls.markStepCompleted('checked-out');
            try {
              const blocked = phaseError(controls, deadline);
              if (blocked) throw blocked;
              if (!(bindClonedRepository instanceof Function)) throw new Error('Clone binding persistence is unavailable');
              await bindClonedRepository({
                directory: plan.destination, approvedEndpoint: occupied(plan.rawEndpoint),
                transportMode: plan.transportMode, credentialId: plan.credentialId,
                unverifiedConfirmed: plan.unverifiedConfirmed,
                providerAccount: plan.providerAccount,
                auxiliaryGrants: plan.auxiliaryGrants.filter((grant) => {
                  const entries = grant.kind === 'submodule' ? hydration.submodules : hydration.lfs;
                  return entries.some((entry) => entry.endpoint?.fingerprint === grant.endpoint.fingerprint);
                }),
              });
              await controls.markStepCompleted('updated-local-repository');
              if (['succeeded', 'not-needed'].includes(hydration.status)) result = { state: 'succeeded', hydration };
              else {
                const specific = [...hydration.submodules, ...hydration.lfs]
                  .find((entry) => ['RUNTIME_UNSUPPORTED', 'CHECKOUT_TOO_LARGE'].some((code) => code === entry.error?.code));
                const failure = specific?.error ?? (hydration.status === 'client-missing'
                  ? publicError('GIT_LFS_CLIENT_MISSING', 'Git LFS is required for this checkout; install git-lfs and retry')
                  : hydration.status === 'authorization-required'
                    ? publicError('AUTHENTICATION_REQUIRED', 'Checkout hydration requires an explicit endpoint grant')
                    : hydration.status === 'invalid'
                      ? publicError('INVALID_REQUEST', 'Checkout hydration configuration is invalid')
                      : publicError('TRANSPORT_FAILED', 'Checkout hydration failed'));
                result = { state: 'partial', error: failure, hydration };
              }
            } catch {
              result = { ...terminal('partial', 'UNKNOWN', 'Checkout retained. Open Git setup to finish repository binding; do not clone again.'), hydration };
            }
          }
        }
      }
    } catch (cause) {
      const error = errorFields(cause);
      if (error?.hydrationHandled) {
        void 0;
      } else if (error?.code === 'EEXIST') result = terminal('conflicted', 'CONFLICT', 'Clone destination already exists');
      else if (requiredErrorFields(cause).cancelled || error.timedOut || controls.isCancellationRequested()) result = cancellationResult(plan, controls, error);
      else {
        const code = error.code === 'CONFLICT' || error.code === 'RUNTIME_UNSUPPORTED' ? error.code : 'TRANSPORT_FAILED';
        result = terminal(code === 'CONFLICT' ? 'conflicted' : 'failed', code, createGitRedactor({
          secrets: [...(context?.secrets ?? []), plan.destination, plan.temporaryDirectory],
        }).error(cause));
      }
    }

    cleanupFailed ||= await safeRevoke(context, plan.operationId);
    let cleanupComplete = true;
    if (!checkoutPublished && destinationIdentity) {
      const cleanup = await quarantineAndClean(plan.destination, plan.operationId,
        (moved) => checkoutMatches(moved, plan.destination, destinationIdentity, copiedEntries, birthtimeHolds));
      cleanupFailed ||= cleanup.failed;
      cleanupComplete &&= cleanup.removed;
    }
    if (temporaryIdentity) {
      const cleanup = await quarantineAndClean(plan.temporaryDirectory, plan.operationId, async (moved) => {
        const stats = await fsImpl.lstat(moved);
        return stats.isDirectory() && directoryIdentity(stats, birthtimeHolds) === temporaryIdentity;
      });
      cleanupFailed ||= cleanup.failed || !cleanup.removed;
      cleanupComplete &&= cleanup.removed;
    }
    if (!cleanupFailed && cleanupComplete && temporaryIdentity) await controls.markStepCompleted('cleaned-up');
    if (cleanupFailed) {
      const cleanupResult = terminal(checkoutPublished ? 'partial' : 'failed', 'UNKNOWN',
        checkoutPublished ? 'Checkout retained. Open Git setup and check clone cleanup; do not clone again.' : 'Clone cleanup failed');
      return result?.hydration ? { ...cleanupResult, hydration: result.hydration } : cleanupResult;
    }
    return result ?? terminal('failed', 'UNKNOWN', 'Clone failed');
  };
}
