import { cancelWaitingMerge, enableMergeWhenReady, readWaitingMerge } from './merge-when-ready.js';
import { invalidProviderPayload, isProviderString } from './mappers.js';
import { isPlainObject } from '../shared/guards.js';
import type { SourceControlMutationTarget } from '../source-control/wire-types.js';
import type { MutationCompletion, MutationResult } from '../source-control/mutation-storage.js';
import { fieldAt, requireField } from './contracts.js';
import type { GitHubEnvelope, MutationPull, Octokit } from './contracts.js';
import type { GitHubMutationInput } from './mutations.js';
import { failureFields, statusOf, providerRejection, graphqlRejection, mutationError, unknownOutcome } from './mutations-support.js';
import type { Project } from './mutations-support.js';

type MergeMethod = NonNullable<GitHubMutationInput['method']>;

const MERGE_ASYNC_POLL_MS = 1000;
const MERGE_ASYNC_WAIT_MS = 20_000;
const isMergeAsyncStatus = (value: unknown): value is 'pending' | 'merged' | 'enqueued' | 'failed' =>
  value === 'pending' || value === 'merged' || value === 'enqueued' || value === 'failed';
const isMergeAsyncAnswer = (data: unknown): data is { status: 'pending' | 'merged' | 'enqueued' | 'failed'; details?: unknown } =>
  isPlainObject(data) && isMergeAsyncStatus(fieldAt(data, 'status'));
const mergeAsyncAnswer = (data: GitHubEnvelope['data']) => {
  if (!isMergeAsyncAnswer(data)) throw invalidProviderPayload('GitHub returned an invalid merge result');
  const details = isPlainObject(data.details) ? data.details : {};
  const uuid = fieldAt(details, 'uuid');
  const message = fieldAt(details, 'message');
  return {
    status: data.status,
    uuid: isProviderString(uuid) ? uuid : null,
    message: isProviderString(message) ? message : null,
  };
};
type MergeTarget = Parameters<typeof readWaitingMerge>[2];
const mergeClassic = async (octokit: Octokit, project: Project, target: MergeTarget, method: MergeMethod) => {
  const merged = await octokit.rest.pulls.merge({
    owner: project.owner, repo: project.name, pull_number: target.number, merge_method: method, sha: target.headSha,
  });
  const data = merged?.data;
  if (!isPlainObject(data) || Object.prototype.toString.call(data.merged) !== '[object Boolean]'
    || (data.message !== undefined && !isProviderString(data.message))) {
    throw invalidProviderPayload('GitHub returned an invalid merge result');
  }
  return { merged: data.merged };
};
const mergePullRequest = async (octokit: Octokit, project: Project, target: MergeTarget, method: MergeMethod): Promise<MutationResult> => {
  const whenReady = async () => {
    try { return await enableMergeWhenReady(octokit, project, target, method); }
    catch (error) { throw graphqlRejection(error); }
  };
  const route = { owner: project.owner, repo: project.name, pull_number: target.number };
  let answer;
  try {
    const response = await octokit.request('PUT /repos/{owner}/{repo}/pulls/{pull_number}/merge-async', {
      ...route, merge_method: method, sha: target.headSha, bypass_rules: true,
    });
    answer = mergeAsyncAnswer(response?.data);
  } catch (error) {
    const status = statusOf(error);
    if (status === 404) {
      try { return await mergeClassic(octokit, project, target, method); }
      catch (classicError) {
        const classicStatus = statusOf(classicError);
        if (classicStatus === 403 || classicStatus === 405 || classicStatus === 422) {
          const waiting = await whenReady();
          if (waiting) return waiting;
        }
        throw providerRejection(classicError);
      }
    }
    if (status === 400 || status === 403 || status === 405 || status === 422) {
      const waiting = await whenReady();
      if (waiting) return waiting;
    }
    const data = failureFields(failureFields(error)?.response)?.data;
    if (status !== 409 || !isMergeAsyncAnswer(data)) throw providerRejection(error);
    answer = mergeAsyncAnswer(data);
  }
  const deadline = Date.now() + MERGE_ASYNC_WAIT_MS;
  while (answer.status === 'pending' && answer.uuid && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, MERGE_ASYNC_POLL_MS));
    try {
      const response = await octokit.request('GET /repos/{owner}/{repo}/pulls/{pull_number}/merge-async/{uuid}', { ...route, uuid: answer.uuid });
      answer = mergeAsyncAnswer(response?.data);
    } catch {
      return { merged: false, outcome: 'merging' };
    }
  }
  if (answer.status === 'failed') {
    const waiting = await whenReady();
    if (waiting) return waiting;
    throw mutationError(answer.message ?? 'GitHub could not merge the pull request', 'SOURCE_CONTROL_MUTATION_REJECTED', 422);
  }
  if (answer.status === 'merged') return { merged: true };
  return { merged: false, outcome: answer.status === 'enqueued' ? 'queued' : 'merging' };
};

export async function performMerge(octokit: Octokit, target: SourceControlMutationTarget, input: GitHubMutationInput): Promise<MutationResult> {
  const project = target.project;
  if (input.cancel) {
    try { return await cancelWaitingMerge(octokit, project, target); }
    catch (error) { throw graphqlRejection(error); }
  }
  return mergePullRequest(octokit, project, target, requireField(input.method, 'method'));
}

export async function reconcileMerge(
  octokit: Octokit, target: SourceControlMutationTarget, input: GitHubMutationInput, pr: MutationPull,
): Promise<MutationCompletion> {
  const project = target.project;
  if (pr.merged === true || isProviderString(pr.merged_at)) return { state: 'succeeded', result: { merged: true } };
  const { pull } = await readWaitingMerge(octokit, project, target);
  if (input.cancel) return !pull.isInMergeQueue && !pull.autoMergeRequest
    ? { state: 'succeeded', result: { merged: false, outcome: 'cancelled' } } : unknownOutcome();
  if (pull.isInMergeQueue) return { state: 'succeeded', result: { merged: false, outcome: 'queued' } };
  if (pull.autoMergeRequest) return { state: 'succeeded', result: { merged: false, outcome: 'auto-merge' } };
  return unknownOutcome();
}
