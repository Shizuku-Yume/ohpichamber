import { invalidProviderPayload, isProviderString } from './mappers.js';
import { isPlainObject } from '../shared/guards.js';
import type { SourceControlMutationTarget } from '../source-control/wire-types.js';
import type { MutationResult } from '../source-control/mutation-storage.js';
import { fieldAt, requireField } from './contracts.js';
import type { GitHubEnvelope, ItemState, Octokit, RestEndpointMethodTypes } from './contracts.js';
import type { GitHubMutationInput } from './mutations.js';
import { statusOf, rejected, mutationError, restId } from './mutations-support.js';
import type { Project } from './mutations-support.js';

type Rest = RestEndpointMethodTypes;

export const postComment = async (octokit: Octokit, project: Project, number: number, body: string) => {
  const response = await rejected(() => octokit.rest.issues.createComment({ owner: project.owner, repo: project.name, issue_number: number, body }));
  const data = fieldAt(response, 'data');
  if (!isPlainObject(data) || !Number.isSafeInteger(fieldAt(data, 'id'))) throw invalidProviderPayload('GitHub returned an invalid comment');
  return {};
};

const commentUrlTarget = (value: GitHubEnvelope['data']) => {
  if (!isProviderString(value)) return null;
  let pathname;
  try { pathname = new URL(value.trim()).pathname; } catch { return null; }
  const match = /\/(?:repos\/([^/]+)\/([^/]+)\/issues|([^/]+)\/([^/]+)\/(?:issues|pull))\/([1-9]\d*)\/?$/.exec(pathname);
  if (!match) return null;
  const [, apiOwner, apiName, webOwner, webName, number] = match;
  try {
    return { owner: decodeURIComponent(apiOwner ?? requireField(webOwner, 'owner')), name: decodeURIComponent(apiName ?? requireField(webName, 'name')), number: Number(number) };
  } catch {
    return null;
  }
};
export const requireConversationComment = async (octokit: Octokit, commentId: number, project: Project, number: number) => {
  const comment = fieldAt(await rejected(() => octokit.rest.issues.getComment({ owner: project.owner, repo: project.name, comment_id: commentId })), 'data');
  if (!isPlainObject(comment) || !isProviderString(fieldAt(comment, 'body'))) throw invalidProviderPayload('GitHub returned an invalid comment');
  const onTarget = [fieldAt(comment, 'issue_url'), fieldAt(comment, 'html_url')].map(commentUrlTarget)
    .some((target) => target?.number === number
      && target.owner.toLowerCase() === project.owner.toLowerCase()
      && target.name.toLowerCase() === project.name.toLowerCase());
  if (!onTarget) throw mutationError('Comment is not on this issue or pull request', 'SOURCE_CONTROL_MUTATION_TARGET_INVALID', 409);
};
export const readConversationCommentBody = async (octokit: Octokit, project: Project, commentId: number) => {
  try {
    const comment = (await octokit.rest.issues.getComment({ owner: project.owner, repo: project.name, comment_id: commentId }))?.data;
    return isPlainObject(comment) && isProviderString(comment.body) ? comment.body : undefined;
  } catch {
    return undefined;
  }
};
export const conversationCommentGone = async (octokit: Octokit, project: Project, commentId: number) => {
  try {
    await octokit.rest.issues.getComment({ owner: project.owner, repo: project.name, comment_id: commentId });
    return false;
  } catch (error) {
    return statusOf(error) === 404;
  }
};

export const setState = async (update: () => Promise<{ data?: { state?: string } }>, state: ItemState) => {
  const response = await rejected(update);
  if (response?.data?.state !== state) throw invalidProviderPayload('GitHub returned an unexpected state');
  return { state };
};

export async function updateIssue(
  octokit: Octokit, target: SourceControlMutationTarget, input: GitHubMutationInput,
): Promise<MutationResult> {
  const project = target.project;
  const updateInput: Rest['issues']['update']['parameters'] = { owner: project.owner, repo: project.name, issue_number: requireField(target.number, 'number'), title: requireField(input.title, 'title') };
  if (input.body !== undefined) updateInput.body = input.body;
  const updated = fieldAt(await rejected(() => octokit.rest.issues.update(updateInput)), 'data');
  const updatedBody = fieldAt(updated, 'body');
  if (!isPlainObject(updated) || fieldAt(updated, 'number') !== target.number || fieldAt(updated, 'title') !== input.title
    || (input.body !== undefined && (updatedBody === null ? '' : updatedBody) !== input.body)) {
    throw invalidProviderPayload('GitHub returned an invalid issue update');
  }
  return {};
}

export async function updateConversationComment(
  octokit: Octokit, project: Project, input: GitHubMutationInput,
): Promise<MutationResult> {
  const updated = fieldAt(await rejected(() => octokit.rest.issues.updateComment({
    owner: project.owner, repo: project.name, comment_id: restId(input.commentId), body: requireField(input.body, 'body'),
  })), 'data');
  if (!isPlainObject(updated) || fieldAt(updated, 'body') !== input.body) throw invalidProviderPayload('GitHub returned an invalid comment');
  return {};
}

export async function deleteConversationComment(
  octokit: Octokit, project: Project, input: GitHubMutationInput,
): Promise<MutationResult> {
  await rejected(() => octokit.rest.issues.deleteComment({ owner: project.owner, repo: project.name, comment_id: restId(input.commentId) }));
  return {};
}
