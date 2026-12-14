import { invalidProviderPayload, isProviderString, requireProviderArray } from './mappers.js';
import { isPlainObject } from '../shared/guards.js';
import { DISCUSSION_CLOSE_REASONS } from './record-kinds.js';
import type { MutationResult } from '../source-control/mutation-storage.js';
import { fieldAt, gqlPath, requireField } from './contracts.js';
import type { ItemState, Octokit } from './contracts.js';
import type { GitHubMutationInput, GitHubMutationTarget } from './mutations.js';
import { isArray, failureFields, mutationError, graphqlWrite } from './mutations-support.js';
import type { Project } from './mutations-support.js';

type Discussion = NonNullable<GitHubMutationTarget['discussion']>;

const isDiscussionLabelList = (values: unknown): values is Discussion['labels'] => isArray(values)
  && !values.some((label) => !isProviderString(fieldAt(label, 'id')) || !isProviderString(fieldAt(label, 'name')));

const DISCUSSION_QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    discussion(number: $number) { id number title body closed labels(first: 100) { nodes { id name } } }
  }
}`;

export const readDiscussion = async (octokit: Octokit, project: Project, number: number | undefined): Promise<Discussion> => {
  let data: unknown;
  try {
    data = await octokit.graphql(DISCUSSION_QUERY, { owner: project.owner, name: project.name, number });
  } catch (error) {
    const fields = failureFields(error);
    if (!isArray(fields?.errors)) throw error;
    data = fields?.data;
  }
  const discussion = gqlPath(data, 'repository', 'discussion');
  const id = fieldAt(discussion, 'id');
  if (!isPlainObject(discussion) || fieldAt(discussion, 'number') !== number || !isProviderString(id) || !id) {
    throw mutationError('GitHub discussion was not found', 'SOURCE_CONTROL_MUTATION_TARGET_INVALID', 409);
  }
  const labels = requireProviderArray(gqlPath(discussion, 'labels', 'nodes'), 'GitHub returned an invalid label list');
  if (!isDiscussionLabelList(labels)) {
    throw invalidProviderPayload('GitHub returned an invalid label list');
  }
  const title = fieldAt(discussion, 'title');
  const body = fieldAt(discussion, 'body');
  return {
    id,
    closed: fieldAt(discussion, 'closed') === true,
    labels,
    title: isProviderString(title) ? title : undefined,
    body: isProviderString(body) ? body : undefined,
  };
};
const DISCUSSION_COMMENT_QUERY = `query($id: ID!) {
  node(id: $id) {
    __typename
    ... on DiscussionComment { isAnswer body replyTo { id } discussion { number repository { name owner { login } } } }
  }
}`;
export const readDiscussionCommentNode = async (octokit: Octokit, commentId: string) => {
  let data: unknown;
  let errors: unknown[] | undefined;
  try {
    data = await octokit.graphql(DISCUSSION_COMMENT_QUERY, { id: commentId });
  } catch (error) {
    const fields = failureFields(error);
    if (!isArray(fields?.errors)) throw error;
    data = fields?.data;
    errors = fields.errors;
  }
  if (!isPlainObject(data) || !Object.hasOwn(data, 'node')) return { status: 'unknown' as const };
  const node = fieldAt(data, 'node');
  if (node !== null) return { status: 'found' as const, node };
  return errors?.length ? { status: 'unknown' as const } : { status: 'absent' as const };
};
export const discussionCommentGone = async (octokit: Octokit, commentId: string) => {
  try {
    return (await readDiscussionCommentNode(octokit, commentId)).status === 'absent';
  } catch {
    return false;
  }
};
export const readDiscussionComment = async (octokit: Octokit, commentId: string, project: Project, number: number | undefined) => {
  const read = await readDiscussionCommentNode(octokit, commentId);
  if (read.status === 'unknown') throw invalidProviderPayload('GitHub did not answer the comment read');
  const node = read.status === 'found' ? read.node : null;
  const discussion = fieldAt(node, 'discussion');
  const repository = fieldAt(discussion, 'repository');
  const login = gqlPath(repository, 'owner', 'login');
  const name = fieldAt(repository, 'name');
  if (fieldAt(node, '__typename') !== 'DiscussionComment' || fieldAt(requireField(discussion, 'discussion'), 'number') !== number
    || !isProviderString(login) || !isProviderString(name)
    || login.toLowerCase() !== project.owner.toLowerCase()
    || name.toLowerCase() !== project.name.toLowerCase()) {
    throw mutationError('Comment is not on this discussion', 'SOURCE_CONTROL_MUTATION_TARGET_INVALID', 409);
  }
  return { isAnswer: fieldAt(node, 'isAnswer') === true, reply: isPlainObject(fieldAt(node, 'replyTo')) };
};
export const commentOnDiscussion = async (octokit: Octokit, discussionId: string, body: string | undefined, replyTo: string | undefined) => {
  const data = await graphqlWrite(
    octokit,
    'mutation($discussionId: ID!, $body: String!, $replyToId: ID) { addDiscussionComment(input: { discussionId: $discussionId, body: $body, replyToId: $replyToId }) { comment { id } } }',
    { discussionId, body, replyToId: replyTo ?? null },
  );
  if (!isProviderString(gqlPath(data, 'addDiscussionComment', 'comment', 'id'))) throw invalidProviderPayload('GitHub returned an invalid comment');
  return {};
};
export const setDiscussionState = async (octokit: Octokit, discussionId: string, state: ItemState, reason: GitHubMutationInput['reason']) => {
  const data = state === 'closed'
    ? await graphqlWrite(
      octokit,
      'mutation($discussionId: ID!, $reason: DiscussionCloseReason!) { closeDiscussion(input: { discussionId: $discussionId, reason: $reason }) { discussion { closed } } }',
      { discussionId, reason: fieldAt(DISCUSSION_CLOSE_REASONS, String(reason)) },
    )
    : await graphqlWrite(octokit, 'mutation($discussionId: ID!) { reopenDiscussion(input: { discussionId: $discussionId }) { discussion { closed } } }', { discussionId });
  const closed = gqlPath(data, state === 'closed' ? 'closeDiscussion' : 'reopenDiscussion', 'discussion', 'closed');
  if (closed !== (state === 'closed')) throw invalidProviderPayload('GitHub returned an unexpected state');
  return { state };
};
export const updateDiscussionText = async (octokit: Octokit, discussionId: string, title: string, body: string | undefined) => {
  const data = body === undefined
    ? await graphqlWrite(
      octokit,
      'mutation($discussionId: ID!, $title: String!) { updateDiscussion(input: { discussionId: $discussionId, title: $title }) { discussion { id title } } }',
      { discussionId, title },
    )
    : await graphqlWrite(
      octokit,
      'mutation($discussionId: ID!, $title: String!, $body: String!) { updateDiscussion(input: { discussionId: $discussionId, title: $title, body: $body }) { discussion { id title body } } }',
      { discussionId, title, body },
    );
  const updated = gqlPath(data, 'updateDiscussion', 'discussion');
  const id = fieldAt(updated, 'id');
  if (!isProviderString(id) || id !== discussionId || fieldAt(updated, 'title') !== title
    || (body !== undefined && fieldAt(updated, 'body') !== body)) {
    throw invalidProviderPayload('GitHub returned an invalid discussion update');
  }
  return {};
};
export const setDiscussionAnswer = async (octokit: Octokit, commentId: string, answer: boolean) => {
  const field = answer ? 'markDiscussionCommentAsAnswer' : 'unmarkDiscussionCommentAsAnswer';
  const data = await graphqlWrite(octokit, `mutation($id: ID!) { ${field}(input: { id: $id }) { discussion { id } } }`, { id: commentId });
  if (!isProviderString(gqlPath(data, field, 'discussion', 'id'))) throw invalidProviderPayload('GitHub returned an invalid answer');
  return {};
};

export async function updateDiscussionComment(
  octokit: Octokit, input: GitHubMutationInput,
): Promise<MutationResult> {
  const data = await graphqlWrite(
    octokit,
    'mutation($commentId: ID!, $body: String!) { updateDiscussionComment(input: { commentId: $commentId, body: $body }) { comment { id body } } }',
    { commentId: input.commentId, body: input.body },
  );
  const updated = gqlPath(data, 'updateDiscussionComment', 'comment');
  if (!isPlainObject(updated) || fieldAt(updated, 'id') !== input.commentId || fieldAt(updated, 'body') !== input.body) {
    throw invalidProviderPayload('GitHub returned an invalid comment');
  }
  return {};
}

export async function deleteDiscussionComment(
  octokit: Octokit, input: GitHubMutationInput,
): Promise<MutationResult> {
  await graphqlWrite(octokit, 'mutation($id: ID!) { deleteDiscussionComment(input: { id: $id }) { clientMutationId } }', { id: input.commentId });
  return {};
}
