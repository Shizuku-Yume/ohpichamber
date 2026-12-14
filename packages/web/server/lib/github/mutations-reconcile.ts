import { issueLabelNames, labelsMatch } from './mutations-labels.js';
import { invalidProviderPayload, isProviderString } from './mappers.js';
import { isPlainObject } from '../shared/guards.js';
import { reconcileReviewDismiss } from './review-dismiss.js';
import { reconcileAssignees, reconcileIssueState } from './mutations-items.js';
import { baseReconciled, reconcileUpdateBranch } from './mutations-change-request.js';
import { readReviewThread } from './review-thread-actions.js';
import { CONVERSATION_COMMENT_KINDS, REVIEW_DRAFT_OPERATIONS } from './record-kinds.js';
import type { SourceControlMutationTarget } from '../source-control/wire-types.js';
import type { MutationCompletion } from '../source-control/mutation-storage.js';
import { fieldAt, requireField } from './contracts.js';
import type { GitHubMutationInput } from './mutations.js';
import { mutationError, unknownOutcome, graphqlId, restId, sameNames } from './mutations-support.js';
import type { MutationClient } from './mutations-support.js';
import { requireMutationPullRequest } from './mutations-pulls.js';
import { reconcileMerge } from './mutations-merge.js';
import { readConversationCommentBody, conversationCommentGone } from './mutations-issues.js';
import { readDiscussion, readDiscussionComment, readDiscussionCommentNode, discussionCommentGone } from './mutations-discussions.js';
import { requestedReviewers } from './mutations-reviews.js';

type MutationTarget = SourceControlMutationTarget;

const definiteFailure = (code: string): MutationCompletion => ({ state: 'failed', result: { failureStatus: 409, failureCode: code } });

export const reconcileExisting = async (octokit: MutationClient, operation: string, target: MutationTarget, input: GitHubMutationInput): Promise<MutationCompletion> => {
  if (['comment', 'review', 'issue-comment', 'thread-reply', 'discussion-comment'].includes(operation)) return unknownOutcome();
  if (REVIEW_DRAFT_OPERATIONS.has(operation)) return unknownOutcome();
  if (operation === 'update-branch' || operation === 'rebase') return reconcileUpdateBranch(octokit, target, { requireMutationPullRequest, unknownOutcome });
  const project = target.project;
  if (operation === 'discussion-update') {
    const discussion = await readDiscussion(octokit, project, target.number);
    if (discussion.title === undefined || discussion.body === undefined) return unknownOutcome();
    const matches = discussion.title === input.title && (input.body === undefined || discussion.body === input.body);
    return matches ? { state: 'succeeded', result: {} } : unknownOutcome();
  }
  if (operation === 'issue-update') {
    const current = await octokit.rest.issues.get({ owner: project.owner, repo: project.name, issue_number: target.number });
    const issue = current?.data;
    if (!isPlainObject(issue) || !isProviderString(issue.title)) return unknownOutcome();
    const issueBody = issue.body ?? '';
    const matches = issue.title === input.title && (input.body === undefined || issueBody === input.body);
    return matches ? { state: 'succeeded', result: {} } : unknownOutcome();
  }
  if (CONVERSATION_COMMENT_KINDS.has(operation)) {
    if (operation.endsWith('-update')) {
      const body = await readConversationCommentBody(octokit, project, restId(input.commentId));
      return body === input.body ? { state: 'succeeded', result: {} } : unknownOutcome();
    }
    return (await conversationCommentGone(octokit, project, restId(input.commentId)))
      ? { state: 'succeeded', result: {} } : unknownOutcome();
  }
  if (operation === 'discussion-comment-update') {
    try {
      const read = await readDiscussionCommentNode(octokit, graphqlId(input.commentId));
      return read.status === 'found' && fieldAt(read.node, 'body') === input.body ? { state: 'succeeded', result: {} } : unknownOutcome();
    } catch {
      return unknownOutcome();
    }
  }
  if (operation === 'discussion-comment-delete') {
    return (await discussionCommentGone(octokit, graphqlId(input.commentId))) ? { state: 'succeeded', result: {} } : unknownOutcome();
  }
  if (operation === 'discussion-state') {
    const discussion = await readDiscussion(octokit, project, target.number);
    const state = discussion.closed ? 'closed' : 'open';
    return state === input.state ? { state: 'succeeded', result: { state } } : definiteFailure('SOURCE_CONTROL_MUTATION_NOT_APPLIED');
  }
  if (operation === 'discussion-answer') {
    const comment = await readDiscussionComment(octokit, graphqlId(input.commentId), project, target.number);
    return comment.isAnswer === input.answer ? { state: 'succeeded', result: {} } : unknownOutcome();
  }
  if (operation === 'discussion-labels') {
    const names = (await readDiscussion(octokit, project, target.number)).labels.map((label) => label.name);
    return labelsMatch(names, input, sameNames) ? { state: 'succeeded', result: {} } : unknownOutcome();
  }
  if (operation === 'thread-resolve') {
    const thread = await readReviewThread(octokit, requireField(input.threadId, 'threadId'), project, requireField(target.number, 'number'), mutationError);
    return thread.isResolved === input.resolved ? { state: 'succeeded', result: {} } : unknownOutcome();
  }
  if (operation === 'review-dismiss') return reconcileReviewDismiss(octokit, project, requireField(target.number, 'number'), Number(requireField(input.reviewId, 'reviewId')));
  if (operation === 'labels' || operation === 'issue-labels') {
    const names = await issueLabelNames(octokit, project, requireField(target.number, 'number'));
    return names && labelsMatch(names, input, sameNames) ? { state: 'succeeded', result: {} } : unknownOutcome();
  }
  if (operation === 'reviewers') {
    return sameNames(await requestedReviewers(octokit, project, requireField(target.number, 'number')), requireField(input.reviewers, 'reviewers')) ? { state: 'succeeded', result: {} } : unknownOutcome();
  }
  if (operation === 'issue-assignees') return reconcileAssignees(octokit, target, input, { invalidProviderPayload, sameNames, unknownOutcome });
  if (operation === 'issue-state') return reconcileIssueState(octokit, target, input, { unknownOutcome, definiteFailure });
  const current = await octokit.rest.pulls.get({ owner: project.owner, repo: project.name, pull_number: requireField(target.number, 'number') });
  const pr = requireMutationPullRequest(current?.data, 'GitHub returned an invalid pull request', octokit);
  if (operation === 'merge') return reconcileMerge(octokit, target, input, pr);
  if (operation === 'state') {
    if (pr.state === input.state) return { state: 'succeeded', result: { state: pr.state } };
    if (pr.state === 'open' || pr.state === 'closed') return definiteFailure('SOURCE_CONTROL_MUTATION_NOT_APPLIED');
  } else if (operation === 'ready') {
    if (pr.draft === false) return { state: 'succeeded', result: { ready: true } };
    if (pr.draft === true && pr.state === 'open') return definiteFailure('SOURCE_CONTROL_MUTATION_NOT_APPLIED');
  } else if (operation === 'draft') {
    if (pr.draft === true) return { state: 'succeeded', result: { draft: true } };
    if (pr.draft === false && pr.state === 'open') return definiteFailure('SOURCE_CONTROL_MUTATION_NOT_APPLIED');
  } else if (operation === 'base') {
    return baseReconciled(pr, input) ?? unknownOutcome();
  }
  return unknownOutcome();
};
