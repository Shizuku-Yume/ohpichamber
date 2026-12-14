import { invalidProviderPayload, isProviderString } from './mappers.js';
import { REVIEW_EVENTS } from './record-kinds.js';
import type { SourceControlMutationTarget } from '../source-control/wire-types.js';
import type { MutationResult } from '../source-control/mutation-storage.js';
import { fieldAt, gqlPath, requireField } from './contracts.js';
import type { Octokit, RestEndpointMethodTypes } from './contracts.js';
import type { GitHubMutationInput, GitHubMutationTarget } from './mutations.js';
import { isArray, failureFields, rejected, mutationError, graphqlWrite } from './mutations-support.js';
import type { Project } from './mutations-support.js';

type Rest = RestEndpointMethodTypes;

const PENDING_COMMENT_QUERY = `query($id: ID!) {
  node(id: $id) {
    __typename
    ... on PullRequestReviewComment { state viewerDidAuthor pullRequest { number repository { name owner { login } } } }
  }
}`;
export const requirePendingComment = async (octokit: Octokit, commentId: string, project: Project, number: number) => {
  let data: unknown;
  try {
    data = await octokit.graphql(PENDING_COMMENT_QUERY, { id: commentId });
  } catch (error) {
    const fields = failureFields(error);
    if (!isArray(fields?.errors)) throw error;
    data = fields?.data;
  }
  const node = fieldAt(data, 'node');
  const pull = fieldAt(node, 'pullRequest');
  const repository = fieldAt(pull, 'repository');
  const login = gqlPath(repository, 'owner', 'login');
  const name = fieldAt(repository, 'name');
  if (fieldAt(node, '__typename') !== 'PullRequestReviewComment' || fieldAt(node, 'state') !== 'PENDING' || fieldAt(node, 'viewerDidAuthor') !== true
    || fieldAt(requireField(pull, 'pullRequest'), 'number') !== number
    || !isProviderString(login) || !isProviderString(name)
    || login.toLowerCase() !== project.owner.toLowerCase()
    || name.toLowerCase() !== project.name.toLowerCase()) {
    throw mutationError('Review comment is not a draft of yours on this pull request', 'SOURCE_CONTROL_MUTATION_TARGET_INVALID', 409);
  }
};
const pendingReview = async (octokit: Octokit, { pendingReviewId, pullRequestId }: GitHubMutationTarget, headSha: string | undefined) => {
  if (pendingReviewId) return pendingReviewId;
  const data = await graphqlWrite(
    octokit,
    'mutation($pullRequestId: ID!, $commitOID: GitObjectID!) { addPullRequestReview(input: { pullRequestId: $pullRequestId, commitOID: $commitOID }) { pullRequestReview { id } } }',
    { pullRequestId, commitOID: headSha },
  );
  const id = gqlPath(data, 'addPullRequestReview', 'pullRequestReview', 'id');
  if (!isProviderString(id) || !id) throw invalidProviderPayload('GitHub returned an invalid review');
  return id;
};
export const addReviewComment = async (octokit: Octokit, providerTarget: GitHubMutationTarget, headSha: string | undefined, { path, side, startLine, line, body }: Pick<GitHubMutationInput, 'path' | 'side' | 'startLine' | 'line' | 'body'>) => {
  const pullRequestReviewId = await pendingReview(octokit, providerTarget, headSha);
  const diffSide = side === 'old' ? 'LEFT' : 'RIGHT';
  const position = line === undefined
    ? { subjectType: 'FILE' }
    : { subjectType: 'LINE', line, side: diffSide, startLine, startSide: startLine === undefined ? undefined : diffSide };
  const data = await graphqlWrite(
    octokit,
    'mutation($input: AddPullRequestReviewThreadInput!) { addPullRequestReviewThread(input: $input) { thread { id } } }',
    { input: { pullRequestReviewId, path, body, ...position } },
  );
  if (!isProviderString(gqlPath(data, 'addPullRequestReviewThread', 'thread', 'id'))) throw invalidProviderPayload('GitHub returned an invalid review comment');
  return {};
};
export const updateReviewComment = async (octokit: Octokit, commentId: string, body: string | undefined) => {
  const data = await graphqlWrite(
    octokit,
    'mutation($commentId: ID!, $body: String!) { updatePullRequestReviewComment(input: { pullRequestReviewCommentId: $commentId, body: $body }) { pullRequestReviewComment { id } } }',
    { commentId, body },
  );
  if (gqlPath(data, 'updatePullRequestReviewComment', 'pullRequestReviewComment', 'id') !== commentId) throw invalidProviderPayload('GitHub returned an invalid review comment');
  return {};
};
export const deleteReviewComment = async (octokit: Octokit, commentId: string) => {
  await graphqlWrite(
    octokit,
    'mutation($commentId: ID!) { deletePullRequestReviewComment(input: { id: $commentId }) { clientMutationId } }',
    { commentId },
  );
  return {};
};
export const discardReview = async (octokit: Octokit, pendingReviewId: GitHubMutationTarget['pendingReviewId']) => {
  await graphqlWrite(
    octokit,
    'mutation($id: ID!) { deletePullRequestReview(input: { pullRequestReviewId: $id }) { clientMutationId } }',
    { id: pendingReviewId },
  );
  return {};
};
const submitReview = async (octokit: Octokit, pendingReviewId: GitHubMutationTarget['pendingReviewId'], event: string, body: string | undefined) => {
  const data = await graphqlWrite(
    octokit,
    'mutation($id: ID!, $event: PullRequestReviewEvent!, $body: String) { submitPullRequestReview(input: { pullRequestReviewId: $id, event: $event, body: $body }) { pullRequestReview { state } } }',
    { id: pendingReviewId, event, body: body ?? null },
  );
  return gqlPath(data, 'submitPullRequestReview', 'pullRequestReview', 'state');
};

export const requestedReviewers = async (octokit: Octokit, project: Project, number: number) => {
  const response = await octokit.rest.pulls.listRequestedReviewers({ owner: project.owner, repo: project.name, pull_number: number });
  const users = response?.data?.users;
  if (!Array.isArray(users) || users.some((user) => !isProviderString(user?.login))) {
    throw invalidProviderPayload('GitHub returned an invalid reviewer list');
  }
  return users.map((user) => user.login);
};
export const setReviewers = async (octokit: Octokit, project: Project, number: number, reviewers: string[]) => {
  const current = await requestedReviewers(octokit, project, number);
  const add = reviewers.filter((login) => !current.includes(login));
  const remove = current.filter((login) => !reviewers.includes(login));
  const pull = { owner: project.owner, repo: project.name, pull_number: number };
  await rejected(async () => {
    if (add.length) await octokit.rest.pulls.requestReviewers({ ...pull, reviewers: add });
    if (remove.length) await octokit.rest.pulls.removeRequestedReviewers({ ...pull, reviewers: remove });
  });
  return {};
};

export async function performReview(
  octokit: Octokit, target: SourceControlMutationTarget, providerTarget: GitHubMutationTarget, input: GitHubMutationInput,
): Promise<MutationResult> {
  const project = target.project;
  const isReviewEvent = (value: unknown): value is typeof REVIEW_EVENTS[keyof typeof REVIEW_EVENTS] =>
    value === REVIEW_EVENTS.approve || value === REVIEW_EVENTS['request-changes'] || value === REVIEW_EVENTS.comment;
  const entry = fieldAt(REVIEW_EVENTS, String(input.verdict));
  if (!isReviewEvent(entry)) throw new TypeError('GitHub review event is unavailable');
  const { event, state } = entry;
  if (providerTarget.pendingReviewId) {
    if (await submitReview(octokit, providerTarget.pendingReviewId, event, input.body) !== state) {
      throw invalidProviderPayload('GitHub returned an invalid review');
    }
    return { commented: input.body !== undefined };
  }
  if (input.verdict === 'comment' && input.body === undefined) {
    throw mutationError('A review with no comments needs text', 'SOURCE_CONTROL_MUTATION_REJECTED', 422);
  }
  const reviewInput: Rest['pulls']['createReview']['parameters'] = {
    owner: project.owner,
    repo: project.name,
    pull_number: requireField(target.number, 'number'),
    commit_id: requireField(target.headSha, 'headSha'),
    event,
  };
  if (input.body !== undefined) reviewInput.body = input.body;
  const response = await rejected(() => octokit.rest.pulls.createReview(reviewInput));
  if (gqlPath(response, 'data', 'state') !== state) {
    throw invalidProviderPayload('GitHub returned an invalid review');
  }
  return { commented: input.body !== undefined };
}
