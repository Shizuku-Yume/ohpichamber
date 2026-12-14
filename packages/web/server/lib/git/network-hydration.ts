import { fingerprintRemoteUrl, redactRemoteUrl } from '../source-control/url-redaction.js';
import { birthtimeHoldsStill } from './directory-birthtime.js';
import { hydrationTerminalCompletion } from './hydration-completion.js';
import {
  hydrationError, hydrationFailure, parseHydrationSubmodules, resolveHydrationSubmodule, withDerivedFromRemote,
} from './hydration-results.js';
import { createLfsFileScanner, discoverLfs, LFS_DISCOVERY_LIMITS } from './lfs-discovery.js';
import { directoryIdentity } from './network-checkout.js';
import {
  SHA_PATTERN, occupied, errorFields, rethrow, operationError, publicError, terminal, authorityCode,
  cancellationResult, phaseError, awaitPhase, awaitMutation,
} from './network-execution.js';
import { expectedHydrationStatus } from './network-operation-registry.js';
import { createGitlinksStream, SUBMODULE_DISCOVERY_LIMITS } from './submodule-discovery.js';
import type { LfsEndpoint, LfsObjectEntry } from './lfs-discovery.js';
import type { NetworkAuxiliary } from './network-auxiliary.js';
import type { NetworkCheckout } from './network-checkout.js';
import type { NetworkCommands } from './network-commands.js';
import type {
  CheckoutHydration, Completion, ExecutionControls, ExistingPlan, HydrationInspectionInput, HydrationPart,
  HydrationPlan, HydrationRequirementWithEndpoint, LeasedTransportContext,
} from './network-execution-contracts.js';
import type { NetworkInputs } from './network-execution.js';
import type { HydrationRequirement, HydrationTransfer } from './network-plan-contracts.js';
import type { NetworkTransport } from './network-transport.js';

const resolvedLfsEndpoint = (endpoint: LfsEndpoint) => {
  if (endpoint.status !== 'resolved') throw new TypeError('Required LFS endpoint is missing');
  return endpoint;
};

const hasHydrationExistingPlan = (plan: HydrationPlan): plan is HydrationPlan & ExistingPlan => Boolean(plan.target.repositoryId);
const hydrationExistingPlan = (plan: HydrationPlan) => {
  if (!hasHydrationExistingPlan(plan)) throw new TypeError('Bound checkout hydration plan is missing');
  return plan;
};

const INDEX_FILE_MODES = new Set(['100644', '100755', '120000', '160000']);
const INDEX_ENTRY_PATTERN = /^([0-7]{6}) ([0-9a-f]{40}(?:[0-9a-f]{24})?) ([0-3])\t([^]+)$/;
const createIndexFilesStream = (scanner: ReturnType<typeof createLfsFileScanner>) => {
  let remainder: Buffer = Buffer.alloc(0);
  let batch: string[] = [];
  let objectEntries = new Map<string, LfsObjectEntry>();
  let batchBytes = 0;
  let previousStageZeroPath: string | null = null;
  const flush = async () => {
    if (!batch.length) return;
    const pending = batch;
    const pendingObjectEntries = objectEntries;
    batch = [];
    objectEntries = new Map();
    batchBytes = 0;
    await scanner.scanBatch(pending, pendingObjectEntries);
  };
  const add = async (record: Buffer) => {
    const text = record.toString('utf8');
    if (text.includes('\ufffd')) throw operationError('INVALID_REQUEST', 'Tracked-file listing is not valid UTF-8', 409);
    const match = text.match(INDEX_ENTRY_PATTERN);
    if (!match) throw operationError('INVALID_REQUEST', 'Tracked-file listing is invalid', 409);
    if (match[3] !== '0') return;
    const file = occupied(match[4]);
    if (!INDEX_FILE_MODES.has(occupied(match[1])) || previousStageZeroPath === file) {
      throw operationError('INVALID_REQUEST', 'Tracked-file listing is invalid', 409);
    }
    previousStageZeroPath = file;
    if (match[1] === '160000') return;
    const bytes = Buffer.byteLength(file) + 32;
    if (bytes > LFS_DISCOVERY_LIMITS.maxBatchBytes) {
      throw operationError('LFS_DISCOVERY_LIMIT_EXCEEDED', 'Tracked path exceeds its byte limit', 409);
    }
    if (batch.length >= LFS_DISCOVERY_LIMITS.fileBatchSize || batchBytes + bytes > LFS_DISCOVERY_LIMITS.maxBatchBytes) {
      await flush();
    }
    batch.push(file);
    batchBytes += bytes;
    objectEntries.set(file, { oid: occupied(match[2]), type: 'blob' });
  };
  return Object.freeze({
    async write(chunk: Buffer) {
      const input = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      remainder = remainder.length ? Buffer.concat([remainder, input]) : input;
      for (let separator; (separator = remainder.indexOf(0)) >= 0;) {
        const record = remainder.subarray(0, separator);
        remainder = remainder.subarray(separator + 1);
        if (!record.length) throw operationError('INVALID_REQUEST', 'Tracked-file listing is invalid', 409);
        await add(record);
      }
      if (remainder.length > LFS_DISCOVERY_LIMITS.maxBatchBytes) {
        throw operationError('LFS_DISCOVERY_LIMIT_EXCEEDED', 'Tracked-file listing record exceeds its byte limit', 409);
      }
    },
    async complete() {
      if (remainder.length) throw operationError('INVALID_REQUEST', 'Tracked-file listing is incomplete', 409);
      await flush();
      return scanner.result();
    },
  });
};

type HydrationOptions = NetworkInputs<'fsImpl' | 'pathImpl' | 'timeoutMs', 'onCheckoutHydrated'>;

export type NetworkHydration = ReturnType<typeof createNetworkHydration>;

export function createNetworkHydration(
  { fsImpl, pathImpl, timeoutMs, onCheckoutHydrated }: HydrationOptions,
  { localGit, commandResult }: Pick<NetworkCommands, 'localGit' | 'commandResult'>,
  { revalidate, safeRevoke }: Pick<NetworkTransport, 'revalidate' | 'safeRevoke'>,
  { auxiliaryTransport, auxiliaryTransfer }: Pick<NetworkAuxiliary, 'auxiliaryTransport' | 'auxiliaryTransfer'>,
  quarantineAndClean: NetworkCheckout['quarantineAndClean'],
) {
  const nullConfigRecords = (output: string, pattern: RegExp) => output ? output.split('\0').filter(Boolean).flatMap((record) => {
    const separator = record.indexOf('\n');
    if (separator < 1) return [];
    const key = record.slice(0, separator);
    return pattern.test(key) ? [{ key, value: record.slice(separator + 1) }] : [];
  }) : [];
  const inspectSubmoduleDirectory = async (directory: string, relativePath: string) => {
    const parts = relativePath.split('/');
    let current = directory;
    for (let index = 0; index < parts.length; index += 1) {
      current = pathImpl.join(current, occupied(parts[index]));
      let stats;
      try {
        stats = await fsImpl.lstat(current);
      } catch (cause) {
        if (errorFields(cause)?.code === 'ENOENT') {
          return { path: pathImpl.join(directory, relativePath), exists: false };
        }
        throw cause;
      }
      if (stats.isSymbolicLink() || !stats.isDirectory()) {
        throw Object.assign(new Error('Submodule checkout path is not a real directory'), { code: 'INVALID_SUBMODULE_GITLINK' });
      }
    }
    try {
      await fsImpl.lstat(pathImpl.join(current, '.git'));
    } catch (cause) {
      if (errorFields(cause)?.code === 'ENOENT') return { path: current, exists: true, ownsRepository: false };
      throw cause;
    }
    return { path: current, exists: true, ownsRepository: true };
  };
  const ensureSubmoduleParentDirectories = async (directory: string, relativePath: string, controls: ExecutionControls, deadline: number) => {
    const parts = relativePath.split('/');
    let current = directory;
    for (const part of parts.slice(0, -1)) {
      current = pathImpl.join(current, part);
      let stats;
      try {
        stats = await fsImpl.lstat(current);
      } catch (cause) {
        if (errorFields(cause)?.code !== 'ENOENT') throw cause;
        await awaitMutation(() => fsImpl.mkdir(current), controls, deadline);
        stats = await awaitPhase(() => fsImpl.lstat(current), controls, deadline);
      }
      if (stats.isSymbolicLink() || !stats.isDirectory()) {
        throw Object.assign(new Error('Submodule checkout path is not a real directory'), { code: 'INVALID_SUBMODULE_GITLINK' });
      }
    }
  };

  const inspectSingleCheckoutHydration = async ({ directory, parentEndpoint, parentRemoteName, prefix = '', controls, deadline = Date.now() + timeoutMs }: HydrationInspectionInput & { prefix?: string }) => {
    const headSha = (await localGit(directory, ['rev-parse', '--verify', 'HEAD'], controls, deadline)).trim().toLowerCase();
    if (!SHA_PATTERN.test(headSha)) throw operationError('STALE_CONFIG', 'Checkout HEAD is invalid', 409);
    const configOutput = await localGit(directory, [
      'config', '--blob', 'HEAD:.gitmodules', '--null', '--get-regexp', '^submodule\\..*\\.(path|url|update)$',
    ], controls, deadline, { allowedCodes: [0, 1, 128] });
    const gitlinks = createGitlinksStream();
    await localGit(directory, ['ls-tree', '-rz', '--full-tree', 'HEAD'], controls, deadline, { onStdout: (chunk) => gitlinks.write(chunk) });
    const manifest = parseHydrationSubmodules({ gitmodulesConfig: configOutput, gitlinks: gitlinks.complete(), recursionDepth: 0 }, prefix);
    const scanner = createLfsFileScanner((args, input) => localGit(directory, args, controls, deadline,
      { input, maxOutputBytes: LFS_DISCOVERY_LIMITS.maxBatchBytes, rawOutput: true }), manifest.modules.map((module) => module.path));
    const files = createIndexFilesStream(scanner);
    await localGit(directory, ['ls-files', '-z', '--stage'], controls, deadline, { onStdout: (chunk) => files.write(chunk) });
    const scan = await files.complete();
    const children = manifest.modules.map((module) => {
      if (!parentEndpoint || !parentRemoteName) return { path: module.path, gitlink: module.gitlink };
      const resolved = resolveHydrationSubmodule(module, parentEndpoint, prefix);
      return { path: module.path, gitlink: module.gitlink, endpoint: resolved.endpoint };
    });
    const requirements: HydrationRequirementWithEndpoint[] = [];
    let sourceRequired = children.some((child) => !child.endpoint);
    if ((scan.attributesOutput || scan.pointerSamples.length || !scan.pointerScanComplete)
      && (!parentEndpoint || !parentRemoteName)) {
      sourceRequired = true;
    } else if (scan.attributesOutput || scan.pointerSamples.length || !scan.pointerScanComplete) {
      const lfsConfigOutput = await localGit(directory, [
        'config', '--blob', 'HEAD:.lfsconfig', '--null', '--get-regexp', '^(lfs\\.url|remote\\..*\\.lfsurl)$',
      ], controls, deadline, { allowedCodes: [0, 1, 128] });
      const effectiveConfigOutput = await localGit(directory, [
        'config', '--includes', '--null', '--get-regexp', '^(lfs\\.|filter\\.lfs\\.|remote\\..*\\.lfsurl$)',
      ], controls, deadline, { allowedCodes: [0, 1] });
      const remoteLfsUrls = nullConfigRecords(effectiveConfigOutput, /^remote\..*\.lfsurl$/i).map((record) => ({
        remote: record.key.slice('remote.'.length, -'.lfsurl'.length), url: record.value,
      }));
      const binaryResult = await localGit(directory, ['lfs', 'version'], controls, deadline, { allowedCodes: [0, 1, 128] });
      const discovery = discoverLfs({
        ...scan,
        lfsConfigOutput,
        effectiveConfigOutput,
        gitRemoteName: occupied(parentRemoteName),
        gitRemoteUrl: occupied(parentEndpoint),
        remoteLfsUrls,
        lfsBinaryAvailable: Boolean(binaryResult.trim()),
      });
      if (discovery.needed) {
        requirements.push(withDerivedFromRemote({
          kind: 'lfs',
          path: '.',
          rawEndpoint: resolvedLfsEndpoint(discovery.endpoint).candidate.endpoint,
          transferReady: discovery.client.status !== 'missing',
          endpoint: {
            displayUrl: redactRemoteUrl(resolvedLfsEndpoint(discovery.endpoint).candidate.endpoint),
            fingerprint: fingerprintRemoteUrl(resolvedLfsEndpoint(discovery.endpoint).candidate.endpoint),
          },
        }, resolvedLfsEndpoint(discovery.endpoint).source === 'git-remote' ? parentEndpoint : undefined));
      }
    }
    const currentHead = (await localGit(directory, ['rev-parse', '--verify', 'HEAD'], controls, deadline)).trim().toLowerCase();
    if (currentHead !== headSha) throw operationError('STALE_CONFIG', 'Checkout changed during hydration inspection', 409);
    return Object.freeze({ headSha, requirements, children, sourceRequired });
  };

  const inspectCheckoutHydration = async (input: HydrationInspectionInput) => {
    const requirements: HydrationRequirement[] = [];
    const transfers: HydrationTransfer[] = [];
    let requirementCount = 0;
    let sourceRequired = false;
    const controls = input.controls;
    const deadline = input.deadline ?? Date.now() + timeoutMs;
    const visit = async (directory: string, parentEndpoint: string | undefined, parentRemoteName: string | undefined, prefix: string, depth: number): Promise<string> => {
      if (depth > SUBMODULE_DISCOVERY_LIMITS.maxRecursionDepth) {
        throw operationError('INVALID_REQUEST', 'Submodule recursion exceeds its depth limit', 400);
      }
      const inspection = await inspectSingleCheckoutHydration({
        ...input, directory, parentEndpoint, parentRemoteName, prefix, deadline,
      });
      sourceRequired ||= inspection.sourceRequired;
      for (const requirement of inspection.requirements) {
        requirementCount += 1;
        if (requirementCount > SUBMODULE_DISCOVERY_LIMITS.maxPublicRecords) {
          throw operationError('INVALID_REQUEST', 'Checkout hydration requirement limit exceeded', 400);
        }
        const path = prefix && requirement.path !== '.' ? `${prefix}/${requirement.path}` : prefix || requirement.path;
        const { rawEndpoint, transferReady = true, derivedFromRemote, ...publicRequirement } = requirement;
        requirements.push({ ...publicRequirement, path });
        if (transferReady) transfers.push(withDerivedFromRemote({ ...publicRequirement, path, rawEndpoint }, derivedFromRemote));
      }
      for (const child of inspection.children) {
        const resultPath = prefix ? `${prefix}/${child.path}` : child.path;
        let location;
        try {
          location = await inspectSubmoduleDirectory(directory, child.path);
        } catch (cause) {
          if (errorFields(cause)?.code === 'INVALID_SUBMODULE_GITLINK') continue;
          throw cause;
        }
        if (!location.ownsRepository) {
          if (child.endpoint) {
            requirementCount += 1;
            if (requirementCount > SUBMODULE_DISCOVERY_LIMITS.maxPublicRecords) {
              throw operationError('INVALID_REQUEST', 'Checkout hydration requirement limit exceeded', 400);
            }
            const endpoint = {
              displayUrl: redactRemoteUrl(child.endpoint),
              fingerprint: fingerprintRemoteUrl(child.endpoint),
            };
            requirements.push({ kind: 'submodule', path: resultPath, endpoint });
            transfers.push({ kind: 'submodule', path: resultPath, endpoint, rawEndpoint: child.endpoint });
          }
          continue;
        }
        const childDirectory = location.path;
        let childHead;
        try {
          childHead = (await localGit(
            childDirectory, ['rev-parse', '--verify', 'HEAD'], controls, deadline,
          )).trim().toLowerCase();
        } catch (cause) {
          const error = errorFields(cause);
          if (error?.cancelled || error?.timedOut) throw cause;
          continue;
        }
        if (childHead === child.gitlink && child.endpoint) {
          await visit(childDirectory, child.endpoint, 'origin', resultPath, depth + 1);
        }
      }
      return inspection.headSha;
    };
    const headSha = await visit(input.directory, input.parentEndpoint, input.parentRemoteName, '', 0);
    return Object.freeze({ headSha, requirements, transfers, sourceRequired });
  };

  const hydrateCheckout = async (hydrationPlan: HydrationPlan, controls: ExecutionControls, deadline: number): Promise<CheckoutHydration> => {
    const submodules: HydrationPart[] = [];
    const lfs: HydrationPart[] = [];
    const diagnostics: HydrationPart[] = [];
    let moduleCount = 0;
    const childPlan = (directory: string) => ({ ...hydrationPlan, directory, authorityDirectory: hydrationPlan.directory });
    const visit = async (directory: string, parentEndpoint: string | undefined, parentRemoteName: string | undefined, prefix: string, depth: number, foundAfterPlanning = false): Promise<void> => {
      if (depth > SUBMODULE_DISCOVERY_LIMITS.maxRecursionDepth) {
        throw Object.assign(new Error('Submodule recursion exceeds its depth limit'), { code: 'SUBMODULE_DISCOVERY_LIMIT_EXCEEDED' });
      }
      const configOutput = await localGit(directory, [
        'config', '--blob', 'HEAD:.gitmodules', '--null', '--get-regexp', '^submodule\\..*\\.(path|url|update)$',
      ], controls, deadline, { allowedCodes: [0, 1, 128] });
      const gitlinks = createGitlinksStream();
      await localGit(directory, ['ls-tree', '-rz', '--full-tree', 'HEAD'], controls, deadline, { onStdout: (chunk) => gitlinks.write(chunk) });
      const manifest = parseHydrationSubmodules({ gitmodulesConfig: configOutput, gitlinks: gitlinks.complete(), recursionDepth: depth }, prefix);
      for (const module of hydrationPlan.hydrateSubmodules === false ? [] : manifest.modules) {
        if (phaseError(controls, deadline)) throw phaseError(controls, deadline);
        moduleCount += 1;
        if (moduleCount > SUBMODULE_DISCOVERY_LIMITS.maxPublicRecords) {
          throw Object.assign(new Error('Submodule result limit exceeded'), { code: 'SUBMODULE_DISCOVERY_LIMIT_EXCEEDED' });
        }
        const resultPath = prefix ? `${prefix}/${module.path}` : module.path;
        let endpoint;
        try {
          if (!parentEndpoint || !parentRemoteName) {
            submodules.push({
              path: resultPath, status: 'invalid', error: publicError(
                'SUBMODULE_SOURCE_LOCAL', 'Submodules weren\'t fetched: OhPiChamber fetches them only through a network remote, and this worktree has none to use. The repository\'s remote is a folder on this computer, it has no remote, or its branch tracks none. Work in the repository folder itself, or start the worktree from a branch whose upstream is a network remote.',
              )
            });
            continue;
          }
          endpoint = resolveHydrationSubmodule(module, parentEndpoint, prefix);
          const publicEndpoint = { displayUrl: redactRemoteUrl(endpoint.endpoint), fingerprint: fingerprintRemoteUrl(endpoint.endpoint) };
          const location = await inspectSubmoduleDirectory(directory, module.path);
          const childDirectory = location.path;
          let childHead = '';
          const childExists = location.exists;
          if (location.ownsRepository) {
            childHead = (await localGit(
              childDirectory, ['rev-parse', '--verify', 'HEAD'], controls, deadline,
            )).trim().toLowerCase();
          }
          if (childHead && childHead !== module.gitlink) {
            throw Object.assign(new Error('Existing submodule checkout does not match its gitlink'), { code: 'INVALID_SUBMODULE_GITLINK' });
          }
          const clonesChild = !childHead;
          if (clonesChild) {
            const transfer = await auxiliaryTransport(
              childPlan(directory), 'submodule', endpoint.endpoint, controls, deadline, foundAfterPlanning,
            );
            if (transfer.authority.transportMode === 'managed') await controls.markStepCompleted('authenticated');
            let keepChild = childExists;
            let childIdentity: string | undefined;
            let childBirthtimeHolds = false;
            let leasedContext: LeasedTransportContext | undefined = transfer.context;
            let clonedGitIdentity: string | undefined;
            let clonedGitBirthtimeHolds = false;
            try {
              if (!childExists) {
                await ensureSubmoduleParentDirectories(directory, module.path, controls, deadline);
                await awaitMutation(() => fsImpl.mkdir(childDirectory), controls, deadline, async () => {
                  const stats = await fsImpl.lstat(childDirectory);
                  if (stats.isSymbolicLink() || !stats.isDirectory()) {
                    throw operationError('CONFLICT', 'Submodule checkout path ownership changed', 409);
                  }
                  childBirthtimeHolds = await birthtimeHoldsStill(fsImpl, pathImpl, childDirectory);
                  childIdentity = directoryIdentity(await fsImpl.lstat(childDirectory), childBirthtimeHolds);
                });
              }
              await auxiliaryTransfer(transfer, hydrationPlan, controls, [
                'clone', '--no-checkout', '--no-tags', '--', endpoint.endpoint, childDirectory,
              ], { ...transfer.context, env: { ...transfer.context.env, GIT_LFS_SKIP_SMUDGE: '1' } }, deadline);
              if (childExists) {
                const clonedGit = pathImpl.join(childDirectory, '.git');
                clonedGitBirthtimeHolds = await birthtimeHoldsStill(fsImpl, pathImpl, clonedGit);
                clonedGitIdentity = directoryIdentity(await fsImpl.lstat(clonedGit), clonedGitBirthtimeHolds);
              }
              await controls.markStepCompleted('transferred');
              const gitlinkObject = await localGit(childDirectory, ['cat-file', '--batch-check'], controls, deadline,
                { input: Buffer.from(`${module.gitlink}\n`) });
              if (gitlinkObject === `${module.gitlink} missing\n`) {
                leasedContext = undefined;
                if (await safeRevoke(transfer.context, hydrationPlan.operationId)) rethrow(operationError('UNKNOWN', 'Submodule credential cleanup failed', 500));
                const fetchTransfer = await auxiliaryTransport(
                  childPlan(childDirectory), 'submodule', endpoint.endpoint, controls, deadline, foundAfterPlanning,
                );
                leasedContext = fetchTransfer.context;
                await auxiliaryTransfer(fetchTransfer, hydrationPlan, controls, [
                  'fetch', '--no-tags', '--no-recurse-submodules', '--', endpoint.endpoint, module.gitlink,
                ], fetchTransfer.context, deadline, { ownAudit: true });
              }
              await localGit(childDirectory, ['checkout', '--force', '--detach', module.gitlink], controls, deadline, { disableLfsFilters: true });
              childHead = (await localGit(childDirectory, ['rev-parse', '--verify', 'HEAD'], controls, deadline)).trim().toLowerCase();
              if (childHead !== module.gitlink) {
                throw Object.assign(new Error('Submodule checkout does not match its gitlink'), { code: 'INVALID_SUBMODULE_GITLINK' });
              }
              keepChild = true;
            } finally {
              const cleanupFailed = await safeRevoke(leasedContext, hydrationPlan.operationId);
              if (!keepChild && childIdentity) {
                const cleanup = await quarantineAndClean(childDirectory, hydrationPlan.operationId, async (moved) => {
                  const stats = await fsImpl.lstat(moved);
                  return stats.isDirectory() && directoryIdentity(stats, childBirthtimeHolds) === childIdentity;
                });
                if (!cleanup.removed) rethrow(operationError('UNKNOWN', 'Submodule checkout cleanup failed', 500));
              }
              if (childHead !== module.gitlink && clonedGitIdentity) {
                const cleanup = await quarantineAndClean(pathImpl.join(childDirectory, '.git'), hydrationPlan.operationId, async (moved) => {
                  const stats = await fsImpl.lstat(moved);
                  return stats.isDirectory() && directoryIdentity(stats, clonedGitBirthtimeHolds) === clonedGitIdentity;
                });
                if (!cleanup.removed) rethrow(operationError('UNKNOWN', 'Submodule checkout cleanup failed', 500));
              }
              if (cleanupFailed) rethrow(operationError('UNKNOWN', 'Submodule credential cleanup failed', 500));
            }
          }
          submodules.push({ path: resultPath, status: 'succeeded', endpoint: publicEndpoint });
          await visit(childDirectory, endpoint.endpoint, 'origin', resultPath, depth + 1, foundAfterPlanning || clonesChild);
        } catch (error) {
          const failure = hydrationError(error);
          const existing = submodules.findIndex((entry) => entry.path === resultPath);
          if (existing !== -1 && occupied(submodules[existing]).status === 'succeeded' && failure.status !== 'cancelled') {
            submodules[existing] = { path: resultPath, ...failure, endpoint: occupied(submodules[existing]).endpoint };
          } else if (existing === -1) {
            const failedModule: HydrationPart = { path: resultPath, ...failure };
            if (endpoint) failedModule.endpoint = {
              displayUrl: redactRemoteUrl(endpoint.endpoint),
              fingerprint: fingerprintRemoteUrl(endpoint.endpoint),
            };
            submodules.push(failedModule);
          }
          const detail = hydrationFailure(error).submodules[0];
          if (detail && detail.path !== resultPath) diagnostics.push(detail);
          if (failure.status === 'cancelled') throw error;
        }
      }

      const scanner = createLfsFileScanner((args, input) => localGit(directory, args, controls, deadline,
        { input, maxOutputBytes: LFS_DISCOVERY_LIMITS.maxBatchBytes, rawOutput: true }), manifest.modules.map((module) => module.path));
      const files = createIndexFilesStream(scanner);
      await localGit(directory, ['ls-files', '-z', '--stage'], controls, deadline, { onStdout: (chunk) => files.write(chunk) });
      const scan = await files.complete();
      const lfsPath = prefix || '.';
      if (!scan.attributesOutput && !scan.pointerSamples.length && scan.pointerScanComplete) {
        lfs.push({ path: lfsPath, status: 'not-needed' });
        return;
      }
      if (!parentEndpoint || !parentRemoteName) {
        lfs.push({
          path: lfsPath, status: 'invalid', error: publicError(
            'LFS_SOURCE_LOCAL', 'Git LFS files weren\'t fetched: OhPiChamber fetches them only through a network remote, and this worktree has none to use. The repository\'s remote is a folder on this computer, it has no remote, or its branch tracks none. Work in the repository folder itself, or start the worktree from a branch whose upstream is a network remote.',
          )
        });
        return;
      }
      const lfsConfigOutput = await localGit(directory, [
        'config', '--blob', 'HEAD:.lfsconfig', '--null', '--get-regexp', '^(lfs\\.url|remote\\..*\\.lfsurl)$',
      ], controls, deadline, { allowedCodes: [0, 1, 128] });
      const effectiveConfigOutput = await localGit(directory, [
        'config', '--includes', '--null', '--get-regexp', '^(lfs\\.|filter\\.lfs\\.|remote\\..*\\.lfsurl$)',
      ], controls, deadline, { allowedCodes: [0, 1] });
      const remoteLfsUrls = nullConfigRecords(effectiveConfigOutput, /^remote\..*\.lfsurl$/i).map((record) => ({
        remote: record.key.slice('remote.'.length, -'.lfsurl'.length), url: record.value,
      }));
      const binaryResult = await localGit(directory, ['lfs', 'version'], controls, deadline, { allowedCodes: [0, 1, 128] });
      const discovery = discoverLfs({
        ...scan, lfsConfigOutput, effectiveConfigOutput,
        gitRemoteName: parentRemoteName, gitRemoteUrl: parentEndpoint, remoteLfsUrls,
        lfsBinaryAvailable: Boolean(binaryResult.trim()),
      });
      if (!discovery.needed) lfs.push({ path: lfsPath, status: 'not-needed' });
      else if (discovery.client.status === 'missing') lfs.push({
        path: lfsPath, status: 'client-missing',
        error: publicError('GIT_LFS_CLIENT_MISSING', 'Install Git LFS on the server if needed, then run git lfs install and retry.'),
      });
      else {
        const { candidate: { endpoint: rawEndpoint }, source } = resolvedLfsEndpoint(discovery.endpoint);
        const endpoint = { displayUrl: redactRemoteUrl(rawEndpoint), fingerprint: fingerprintRemoteUrl(rawEndpoint) };
        try {
          const transfer = await auxiliaryTransport(childPlan(directory), 'lfs', rawEndpoint, controls, deadline, foundAfterPlanning, source === 'git-remote' ? parentEndpoint : undefined);
          if (transfer.authority.transportMode === 'managed') await controls.markStepCompleted('authenticated');
          try {
            const context = { ...transfer.context, env: { ...transfer.context.env, GIT_LFS_SKIP_SMUDGE: '1' } };
            await auxiliaryTransfer(transfer, hydrationPlan, controls, [
              '-c', `lfs.url=${rawEndpoint}`, 'lfs', 'fetch', parentRemoteName, 'HEAD',
            ], context, deadline);
            await controls.markStepCompleted('transferred');
            await commandResult(transfer.auxiliaryPlan, controls, [
              '-c', `lfs.url=${rawEndpoint}`,
              ...(discovery.cleanFilter ? ['-c', `filter.lfs.clean=${discovery.cleanFilter}`] : []),
              'lfs', 'checkout',
            ], context, deadline);
          } finally {
            if (await safeRevoke(transfer.context, hydrationPlan.operationId)) {
              rethrow(operationError('UNKNOWN', 'Git LFS credential cleanup failed', 500));
            }
          }
          lfs.push({ path: lfsPath, status: 'succeeded', endpoint });
        } catch (error) {
          lfs.push({ path: lfsPath, ...hydrationError(error), endpoint });
        }
      }
    };
    let visitError: unknown;
    try {
      await visit(hydrationPlan.directory, hydrationPlan.parentEndpoint, hydrationPlan.parentRemoteName, '', 0);
    } catch (error) {
      visitError = error;
    }
    submodules.push(...diagnostics.slice(0, Math.max(0, SUBMODULE_DISCOVERY_LIMITS.maxPublicRecords - submodules.length)));
    if (visitError !== undefined) {
      const failure = hydrationFailure(visitError);
      if (!submodules.some((entry) => entry.status === failure.status)
        && !lfs.some((entry) => entry.status === failure.status)) {
        submodules.push(...failure.submodules);
        lfs.push(...failure.lfs);
      }
    }
    return Object.freeze({ status: expectedHydrationStatus([...submodules, ...lfs]), submodules, lfs });
  };

  const executeHydration = async (plan: HydrationPlan, controls: ExecutionControls, deadline = Date.now() + timeoutMs): Promise<Completion> => {
    const plannedHydration = Array.isArray(plan.plannedTransfers);
    if (plan.preparedHydrationFailure) {
      const hydration = plan.preparedHydrationFailure;
      const error = occupied([...hydration.submodules, ...hydration.lfs][0]).error;
      return { state: hydration.status === 'cancelled' ? 'cancelled' : error?.code === 'STALE_BINDING' ? 'conflicted' : 'failed', error, hydration };
    }
    if (plannedHydration) {
      try {
        if (plan.target.repositoryId) await revalidate(hydrationExistingPlan(plan), controls, deadline);
        const inspection = await inspectCheckoutHydration({
          directory: plan.directory,
          parentEndpoint: plan.parentEndpoint,
          parentRemoteName: plan.parentRemoteName,
          controls,
          deadline,
        });
        if (inspection.headSha !== plan.expectedHeadSha
          || inspection.sourceRequired !== plan.plannedSourceRequired
          || JSON.stringify(inspection.requirements) !== JSON.stringify(plan.plannedRequirements)
          || JSON.stringify(inspection.transfers) !== JSON.stringify(plan.plannedTransfers)) {
          return terminal('conflicted', 'STALE_CONFIG', 'Checkout hydration requirements changed; plan again');
        }
        await controls.markStepCompleted('validated');
      } catch (cause) {
        const error = errorFields(cause);
        if (error?.cancelled || error?.timedOut || controls.isCancellationRequested()) {
          return cancellationResult(plan, controls, error);
        }
        const code = ['STALE_REPOSITORY', 'STALE_BINDING', 'STALE_CONFIG', 'REMOTE_CHANGED'].some((code) => code === error?.code)
          ? error.code : authorityCode(error);
        return code === 'AUTHENTICATION_REQUIRED'
          ? terminal('failed', code, 'Checkout hydration needs the repository access fixed')
          : terminal('conflicted', code, 'Checkout hydration authority changed; plan again');
      }
    }
    const hydration = await hydrateCheckout(plan, controls, deadline);
    if (['succeeded', 'not-needed'].includes(hydration.status)) {
      if (plan.target.operation === 'checkout-hydration') {
        await controls.markStepCompleted('checked-out');
        if (plan.target.repositoryId && onCheckoutHydrated instanceof Function) await onCheckoutHydrated(plan.directory);
      }
      return { state: 'succeeded', hydration };
    }
    return hydrationTerminalCompletion(hydration);
  };

  const hydrateIntegration = (plan: ExistingPlan, controls: ExecutionControls, deadline: number) => executeHydration({
    operationId: plan.operationId,
    directory: plan.directory,
    target: plan.target,
    parentEndpoint: plan.rawEndpoint,
    parentRemoteName: plan.target.remote.name,
    hydrateSubmodules: false,
    repositoryAuthority: {
      directory: plan.directory,
      repositoryId: plan.target.repositoryId,
      bindingRevision: plan.target.bindingRevision,
      configRevision: plan.target.configRevision,
    },
  }, { ...controls, updateTransportMetadata: () => { } }, deadline);

  return { inspectCheckoutHydration, hydrateCheckout, executeHydration, hydrateIntegration };
}
