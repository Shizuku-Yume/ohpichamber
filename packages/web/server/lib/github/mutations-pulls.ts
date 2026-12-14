import {
  invalidProviderPayload,
  isProviderString,
  matchesGitHubRepositoryUrl,
  requireGitHubPullRequest,
  requireProviderArray,
} from './mappers.js';
import { isPlainObject, isSafeInteger } from '../shared/guards.js';
import type { SourceControlMutationTarget } from '../source-control/wire-types.js';
import type { MutationCompletion, MutationResult } from '../source-control/mutation-storage.js';
import { fieldAt, gqlPath, requireField } from './contracts.js';
import type { GitHubEnvelope, MutationPull, Octokit, RestEndpointMethodTypes } from './contracts.js';
import type { PullInput } from './mappers.js';
import type { GitHubMutationInput, GitHubMutationTarget } from './mutations.js';
import { isArray, unknownOutcome } from './mutations-support.js';
import type { MutationClient, Project } from './mutations-support.js';

type MutationTarget = SourceControlMutationTarget;

type Rest = RestEndpointMethodTypes;

export const sameProject = (left: { owner?: string | undefined; name?: string | undefined } | null | undefined, right: Project | null | undefined) => left?.owner === right?.owner && left?.name === right?.name;

export const pullTargetProject = (pr: MutationPull) => ({ owner: pr.base.repo.owner.login, name: pr.base.repo.name });
export const targetMatches = (expected: Pick<MutationTarget, 'number' | 'head' | 'base' | 'headSha'>, pr: MutationPull) => pr.number === expected.number
  && (expected.head === undefined || pr.head.ref === expected.head)
  && (expected.base === undefined || pr.base.ref === expected.base)
  && (expected.headSha === undefined || pr.head.sha === expected.headSha);

export const requireMutationPullRequest = (value: GitHubEnvelope['data'], message: string, octokit: MutationClient): MutationPull => {
  const hasPullFields = (raw: unknown): raw is PullInput => isPlainObject(raw);
  const valid = (raw: unknown): raw is MutationPull => {
    if (!hasPullFields(raw)) return false;
    const pr = requireGitHubPullRequest(raw, message);
    const repo = gqlPath(pr.base, 'repo');
    const owner = fieldAt(repo, 'owner');
    const login = fieldAt(owner, 'login');
    const name = fieldAt(repo, 'name');
    const headSha = fieldAt(pr.head, 'sha');
    return isProviderString(headSha) && Boolean(headSha.trim())
      && Object.prototype.toString.call(fieldAt(raw, 'draft')) === '[object Boolean]'
      && Object.prototype.toString.call(fieldAt(raw, 'merged')) === '[object Boolean]'
      && isPlainObject(repo) && isPlainObject(owner)
      && isProviderString(login) && Boolean(login.trim())
      && isProviderString(name) && Boolean(name.trim())
      && matchesGitHubRepositoryUrl(fieldAt(repo, 'html_url'), login, name, octokit?.ohPiChamberHost || '');
  };
  if (!valid(value)) throw invalidProviderPayload(message);
  return value;
};

const stackOnParent = async (octokit: Octokit, project: Project, number: number, base: string | undefined, defaultBranch: MutationPull['base']['repo']['default_branch']) => {
  if (!defaultBranch || base === defaultBranch) return undefined;
  const route = { owner: project.owner, repo: project.name };
  let parent;
  try {
    const listed = await octokit.rest.pulls.list({ ...route, state: 'open', head: `${project.owner}:${base}`, per_page: 5 });
    const pulls: GitHubEnvelope['data'] = listed?.data;
    parent = (isArray(pulls) ? pulls : []).find((pr) => {
      const repo = gqlPath(pr, 'head', 'repo');
      return isPlainObject(pr) && fieldAt(pr, 'number') !== number && gqlPath(pr, 'head', 'ref') === base
        && fieldAt(repo, 'name') === project.name && gqlPath(repo, 'owner', 'login') === project.owner;
    });
  } catch {
    return undefined;
  }
  if (!parent) return undefined;
  try {
    const parentNumber = fieldAt(parent, 'number');
    const listedStacks = await octokit.request('GET /repos/{owner}/{repo}/stacks', { ...route, pull_request: parentNumber });
    const stacks: GitHubEnvelope['data'] = listedStacks?.data;
    const stack = isArray(stacks) ? stacks[0] : null;
    if (isPlainObject(stack) && isSafeInteger(fieldAt(stack, 'number'))) {
      await octokit.request('POST /repos/{owner}/{repo}/stacks/{stack_number}/add', { ...route, stack_number: fieldAt(stack, 'number'), pull_requests: [number] });
    } else {
      await octokit.request('POST /repos/{owner}/{repo}/stacks', { ...route, pull_requests: [parentNumber, number] });
    }
    return true;
  } catch {
    return false;
  }
};

const settleStack = async (octokit: Octokit, project: Project, number: number, base: string | undefined, defaultBranch: MutationPull['base']['repo']['default_branch']) => {
  let listed;
  try {
    listed = await octokit.request('GET /repos/{owner}/{repo}/stacks', { owner: project.owner, repo: project.name, pull_request: number });
  } catch {
    return undefined;
  }
  const stacks: GitHubEnvelope['data'] = listed?.data;
  if (!isArray(stacks)) return undefined;
  if (stacks.some((stack) => isPlainObject(stack) && Number.isSafeInteger(fieldAt(stack, 'number')))) return true;
  return stackOnParent(octokit, project, number, base, defaultBranch);
};

export const reconcileCreate = async (octokit: MutationClient, expectedProject: Project, sourceProject: Project, head: string | undefined, base: string | undefined): Promise<MutationCompletion> => {
  const params = {
    owner: expectedProject.owner, repo: expectedProject.name, state: 'all' as const, head: `${sourceProject.owner}:${head}`, base, per_page: 100,
  };
  const response = await octokit.rest.pulls.list(params);
  const candidates = requireProviderArray(response?.data, 'GitHub returned an invalid pull request list')
    .map((pr) => requireMutationPullRequest(pr, 'GitHub returned an invalid pull request', octokit))
    .filter((pr) => pr.head.ref === head && pr.base.ref === base)
    .filter((pr) => sameProject(pullTargetProject(pr), expectedProject))
    .filter((pr) => pr.head.repo && sameProject({ owner: pr.head.repo.owner.login, name: pr.head.repo.name }, sourceProject));
  if (candidates.length !== 1) return unknownOutcome();
  const found = requireField(candidates[0], 'candidate');
  const stacked = sameProject(sourceProject, expectedProject)
    ? await settleStack(octokit, expectedProject, found.number, base, found.base?.repo?.default_branch)
    : undefined;
  return { state: 'succeeded', result: stacked === undefined ? { number: found.number } : { number: found.number, stacked } };
};

export async function createPull(
  octokit: MutationClient, project: Project, providerTarget: GitHubMutationTarget, input: GitHubMutationInput,
): Promise<MutationResult> {
  const sourceProject = requireField(providerTarget.sourceProject, 'sourceProject');
  const head = requireField(input.head, 'head');
  const base = requireField(input.base, 'base');
  const createInput: Rest['pulls']['create']['parameters'] = {
    owner: project.owner,
    repo: project.name,
    title: requireField(input.title, 'title'),
    head: sameProject(sourceProject, project) ? head : `${sourceProject.owner}:${head}`,
    base,
  };
  if (input.body !== undefined) createInput.body = input.body;
  if (input.draft !== undefined) createInput.draft = input.draft;
  const response = await octokit.rest.pulls.create(createInput);
  const created = requireMutationPullRequest(response?.data, 'GitHub returned an invalid created pull request', octokit);
  const createdSource = created.head.repo ? { owner: created.head.repo.owner.login, name: created.head.repo.name } : null;
  if (!targetMatches({ number: created.number, head, base }, created)
    || !sameProject(pullTargetProject(created), project)
    || !sameProject(createdSource, sourceProject)) {
    throw invalidProviderPayload('GitHub returned a created pull request with an unexpected target');
  }
  const stacked = sameProject(sourceProject, project)
    ? await stackOnParent(octokit, project, created.number, base, created.base?.repo?.default_branch)
    : undefined;
  return stacked === undefined ? { number: created.number } : { number: created.number, stacked };
}

export async function updatePull(
  octokit: MutationClient, target: MutationTarget, input: GitHubMutationInput,
): Promise<MutationResult> {
  const project = target.project;
  const updateInput: Rest['pulls']['update']['parameters'] = { owner: project.owner, repo: project.name, pull_number: requireField(target.number, 'number'), title: requireField(input.title, 'title') };
  if (input.body !== undefined) updateInput.body = input.body;
  const updated = requireMutationPullRequest((await octokit.rest.pulls.update(updateInput))?.data, 'GitHub returned an invalid updated pull request', octokit);
  if (!sameProject(pullTargetProject(updated), project) || !targetMatches(target, updated)) {
    throw invalidProviderPayload('GitHub returned an updated pull request with an unexpected target');
  }
  return {};
}

export async function markReady(
  octokit: Octokit, providerTarget: GitHubMutationTarget,
): Promise<MutationResult> {
  if (!providerTarget.already) {
    const ready = await octokit.graphql<unknown>(
      `mutation($pullRequestId: ID!) {\n  markPullRequestReadyForReview(input: { pullRequestId: $pullRequestId }) {\n    pullRequest {\n      id\n      isDraft\n    }\n  }\n}`,
      { pullRequestId: providerTarget.nodeId },
    );
    const result = gqlPath(ready, 'markPullRequestReadyForReview', 'pullRequest');
    if (!isPlainObject(result) || fieldAt(result, 'id') !== providerTarget.nodeId || fieldAt(result, 'isDraft') !== false) {
      throw invalidProviderPayload('GitHub returned an invalid ready-for-review result');
    }
  }
  return { ready: true };
}

export async function convertToDraft(
  octokit: Octokit, providerTarget: GitHubMutationTarget,
): Promise<MutationResult> {
  if (!providerTarget.already) {
    const draft = await octokit.graphql<unknown>(
      `mutation($pullRequestId: ID!) {\n  convertPullRequestToDraft(input: { pullRequestId: $pullRequestId }) {\n    pullRequest {\n      id\n      isDraft\n    }\n  }\n}`,
      { pullRequestId: providerTarget.nodeId },
    );
    const result = gqlPath(draft, 'convertPullRequestToDraft', 'pullRequest');
    if (!isPlainObject(result) || fieldAt(result, 'id') !== providerTarget.nodeId || fieldAt(result, 'isDraft') !== true) {
      throw invalidProviderPayload('GitHub returned an invalid convert-to-draft result');
    }
  }
  return { draft: true };
}
