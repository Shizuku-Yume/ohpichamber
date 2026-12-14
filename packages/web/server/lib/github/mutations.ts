import { writeDiscussionLabels, writeIssueLabels } from './mutations-labels.js';
import { changeRequestNetworkTarget } from '../source-control/repository-network.js';
import { reviewCommentPosition } from '../source-control/review-position.js';
import { invalidProviderPayload, isProviderString, requireGitHubRepoNetwork } from './mappers.js';
import { isPlainObject, isSafeInteger } from '../shared/guards.js';
import { readPendingReview } from './review-draft.js';
import { ROUTE_OPERATIONS } from './mutation-routes.js';
import { performReviewDismiss, resolveReviewDismissTarget } from './review-dismiss.js';
import { performAssignees, performIssueState } from './mutations-items.js';
import { performChangeRequestWrite } from './mutations-change-request.js';
import { readReviewThread, replyToReviewThread, setReviewThreadResolved } from './review-thread-actions.js';
import { CONVERSATION_COMMENT_KINDS, DISCUSSION_KINDS, ISSUE_KINDS, operationOf, recordKind } from './record-kinds.js';
import type { SourceControlJson, SourceControlJsonObject, SourceControlMutationTarget } from '../source-control/wire-types.js';
import type { AccountIdentity, ProviderDescriptor, ProviderMutationContext, ProviderSession } from '../source-control/provider-contract.js';
import type { MutationCompletion, MutationRecord, MutationResult } from '../source-control/mutation-storage.js';
import type { GitHubResourceOptions } from './resources.js';
import { fieldAt, requireField } from './contracts.js';
import type { ItemState, Octokit } from './contracts.js';
import {
  failureFields,
  statusOf,
  providerRejection,
  graphqlRejection,
  rejected,
  mutationError,
  unknownOutcome,
  graphqlId,
  restId,
  sameNames,
  graphqlWrite,
} from './mutations-support.js';
import { optionalText, normalizeOperation } from './mutations-input.js';
import {
  sameProject,
  pullTargetProject,
  targetMatches,
  requireMutationPullRequest,
  reconcileCreate,
  createPull,
  updatePull,
  markReady,
  convertToDraft,
} from './mutations-pulls.js';
import { performMerge } from './mutations-merge.js';
import {
  requireConversationComment,
  postComment,
  updateIssue,
  updateConversationComment,
  deleteConversationComment,
  setState,
} from './mutations-issues.js';
import {
  readDiscussion,
  readDiscussionComment,
  commentOnDiscussion,
  setDiscussionState,
  updateDiscussionText,
  setDiscussionAnswer,
  updateDiscussionComment,
  deleteDiscussionComment,
} from './mutations-discussions.js';
import {
  requirePendingComment,
  setReviewers,
  addReviewComment,
  updateReviewComment,
  deleteReviewComment,
  discardReview,
  performReview,
} from './mutations-reviews.js';
import { reconcileExisting } from './mutations-reconcile.js';

type MutationTarget = SourceControlMutationTarget;
type Project = Pick<MutationTarget['project'], 'owner' | 'name'>;
type MergeMethod = 'merge' | 'squash' | 'rebase';
type Credential = { accountId: string; credentialRevision: number };
type ReviewPosition = ReturnType<typeof reviewCommentPosition>;
type Discussion = { id: string; closed: boolean; labels: { id: string; name: string }[]; title: string | undefined; body: string | undefined };
interface GitHubMutationOptions {
  descriptor: ProviderDescriptor;
  octokitOf(session: ProviderSession): Octokit & { ohPiChamberHost?: string };
  resolveRepo: GitHubResourceOptions['resolveRepo'];
  resolveNetwork: GitHubResourceOptions['resolveNetwork'];
  invalidatePulls(owner: string, repo: string, octokit: Octokit): Promise<void>;
  onSucceeded(input: { session: ProviderSession; target: MutationTarget }): void;
}
export interface GitHubMutationInput {
  title?: string | undefined; body?: string | undefined; draft?: boolean | undefined; remote?: string | undefined;
  headRemote?: string | undefined; head?: string | undefined; base?: string | undefined; method?: MergeMethod; cancel?: boolean;
  labels?: string[]; addLabels?: string[]; removeLabels?: string[]; reviewers?: string[]; assignees?: string[]; replyTo?: string | undefined; state?: ItemState; reason?: SourceControlJson | undefined;
  commentId?: number | string; answer?: boolean; threadId?: string; resolved?: boolean; verdict?: SourceControlJson | undefined;
  path?: string; side?: ReviewPosition['side']; line?: number; startLine?: number; expectedHeadSha?: string;
  reviewId?: string | number;
  message?: string;
}
export interface GitHubMutationTarget {
  sourceProject?: Project | null;
  discussion?: Discussion;
  pendingReviewId?: unknown;
  pullRequestId?: unknown;
  already?: boolean;
  nodeId?: string | null;
}
export interface MutationStep {
  session: ProviderSession;
  route: string; kind: string;
  input: GitHubMutationInput;
  resolved: { providerTarget: GitHubMutationTarget; target: MutationTarget };
}
export interface MutationPreparation {
  route: string; input: SourceControlJsonObject | null | undefined; context: ProviderMutationContext; actor: AccountIdentity; credential: Credential;
}
export interface MutationResolution {
  session: ProviderSession; context: ProviderMutationContext; kind: string; input: GitHubMutationInput; replayOf?: MutationRecord;
}
export interface NormalizedGitHubMutation { input: GitHubMutationInput; digest(target: MutationTarget): string }
export interface GitHubMutationErrorBody { error: unknown; code: string; current?: unknown }

const repoProject = (repo: { owner: string; repo: string }) => ({ owner: repo.owner, name: repo.repo });

export function createGitHubMutations({ descriptor, octokitOf, resolveRepo, resolveNetwork, invalidatePulls, onSucceeded }: GitHubMutationOptions) {
  const resolveNetworkProjects = async (octokit: Octokit, context: ProviderMutationContext) => {
    const primary = (await resolveRepo(context.directory, context.primaryRemote))?.repo;
    if (!primary) throw mutationError('Unable to resolve trusted GitHub primary remote', 'SOURCE_CONTROL_MUTATION_TARGET_INVALID', 409);
    const network = requireGitHubRepoNetwork(
      await resolveNetwork(octokit, context.directory, context.primaryRemote, { strictErrors: true }),
      primary,
    );
    const projects = [repoProject(primary), ...(network ?? []).map(repoProject)];
    if (!changeRequestNetworkTarget(projects, context.target.project, sameProject)) {
      throw mutationError('GitHub mutation target is outside the bound repository network', 'SOURCE_CONTROL_MUTATION_TARGET_INVALID', 409);
    }
    return projects;
  };

  const baseTarget = (context: ProviderMutationContext, project: Project) => ({
    repositoryId: context.repositoryId,
    bindingRevision: context.bindingRevision,
    primaryRemote: context.primaryRemote,
    project: { id: `${project.owner}/${project.name}`, owner: project.owner, name: project.name },
  });

  const resolveNew = async (octokit: ReturnType<GitHubMutationOptions['octokitOf']>, context: ProviderMutationContext, operation: string, input: GitHubMutationInput): Promise<MutationStep['resolved']> => {
    const projects = await resolveNetworkProjects(octokit, context);
    const expectedProject = context.target.project;
    if (operation === 'create') {
      if (input.remote) {
        const selected = (await resolveRepo(context.directory, input.remote))?.repo;
        if (!selected || !sameProject(repoProject(selected), expectedProject)) {
          throw mutationError('remote does not match the mutation target', 'SOURCE_CONTROL_MUTATION_TARGET_INVALID', 409);
        }
      }
      const sourceRepo = (await resolveRepo(context.directory, input.headRemote))?.repo;
      const sourceProject = sourceRepo ? repoProject(sourceRepo) : null;
      if (!sourceProject || !projects.some((project) => sameProject(project, sourceProject))) {
        throw mutationError('GitHub mutation source is outside the bound repository network', 'SOURCE_CONTROL_MUTATION_TARGET_INVALID', 409);
      }
      return {
        providerTarget: { sourceProject },
        target: { ...baseTarget(context, expectedProject), head: requireField(input.head, 'head'), base: requireField(input.base, 'base') },
      };
    }
    const expected = context.target;
    const number = requireField(expected.number, 'number');
    if (DISCUSSION_KINDS.has(operation)) {
      if (expected.head !== undefined || expected.base !== undefined || expected.headSha !== undefined) {
        throw mutationError('Discussion target is invalid');
      }
      const discussion = await readDiscussion(octokit, expectedProject, number);
      const namesComment = operation === 'discussion-answer'
        || operation === 'discussion-comment-update' || operation === 'discussion-comment-delete';
      if (namesComment) {
        await readDiscussionComment(octokit, graphqlId(input.commentId), expectedProject, number);
      }
      if (operation === 'discussion-comment' && input.replyTo !== undefined) {
        const replyTo = await readDiscussionComment(octokit, input.replyTo, expectedProject, number);
        if (replyTo.reply) {
          throw mutationError('A reply answers a comment, not another reply', 'SOURCE_CONTROL_MUTATION_TARGET_INVALID', 409);
        }
      }
      return { providerTarget: { discussion }, target: { ...baseTarget(context, expectedProject), number } };
    }
    if (ISSUE_KINDS.has(operation) && !operation.startsWith('change-request-')) {
      if (expected.head !== undefined || expected.base !== undefined || expected.headSha !== undefined) {
        throw mutationError('Issue target is invalid');
      }
      const issue = (await octokit.rest.issues.get({ owner: expectedProject.owner, repo: expectedProject.name, issue_number: number }))?.data;
      if (!isPlainObject(issue) || issue.number !== expected.number) throw invalidProviderPayload('GitHub returned an invalid issue');
      if (issue.pull_request) throw mutationError('GitHub issue is a pull request', 'SOURCE_CONTROL_MUTATION_TARGET_INVALID', 409);
      if (CONVERSATION_COMMENT_KINDS.has(operation)) {
        await requireConversationComment(octokit, restId(input.commentId), expectedProject, issue.number);
      }
      return { providerTarget: {}, target: { ...baseTarget(context, expectedProject), number: issue.number } };
    }
    const response = await octokit.rest.pulls.get({ owner: expectedProject.owner, repo: expectedProject.name, pull_number: number });
    const pr = requireMutationPullRequest(response?.data, 'GitHub returned an invalid pull request', octokit);
    if (!sameProject(pullTargetProject(pr), expectedProject) || !targetMatches(expected, pr)) {
      throw mutationError('GitHub pull request no longer matches the mutation target', 'SOURCE_CONTROL_MUTATION_TARGET_CHANGED', 409);
    }
    const target = { ...baseTarget(context, expectedProject), number: pr.number, head: pr.head.ref, base: pr.base.ref, headSha: pr.head.sha };
    if (operation === 'thread-reply' || operation === 'thread-resolve') {
      await readReviewThread(octokit, requireField(input.threadId, 'threadId'), expectedProject, target.number, mutationError);
    }
    if (operation === 'review-dismiss') return resolveReviewDismissTarget(octokit, expectedProject, target, Number(requireField(input.reviewId, 'reviewId')), mutationError);
    if (operation === 'review-comment-update' || operation === 'review-comment-delete') {
      await requirePendingComment(octokit, graphqlId(input.commentId), expectedProject, target.number);
    }
    if (CONVERSATION_COMMENT_KINDS.has(operation)) {
      await requireConversationComment(octokit, restId(input.commentId), expectedProject, target.number);
    }
    if (operation === 'review' || operation === 'review-comment' || operation === 'review-discard') {
      const pending = await readPendingReview({ octokit, owner: expectedProject.owner, repo: expectedProject.name, number: target.number });
      if (operation === 'review-discard' && !pending) {
        throw mutationError('There is no review draft on this pull request', 'SOURCE_CONTROL_MUTATION_TARGET_INVALID', 409);
      }
      if (operation === 'review' && input.verdict !== 'comment' && pending && pending.commit !== pr.head.sha) {
        throw mutationError('This review draft was started on an older commit. Send it as a comment, then give your verdict.', 'SOURCE_CONTROL_MUTATION_REJECTED', 409);
      }
      return { providerTarget: { pendingReviewId: pending?.id ?? null, pullRequestId: pr.node_id }, target };
    }
    if (operation === 'ready' || operation === 'draft') {
      const already = operation === 'ready' ? pr.draft === false : pr.draft === true;
      const nodeId = optionalText(pr.node_id, 'pull request node id', true);
      if (!already && !nodeId) throw invalidProviderPayload('GitHub returned an invalid pull request node id');
      return { providerTarget: { already, nodeId: nodeId ?? null }, target };
    }
    if (operation === 'rebase') return { providerTarget: { pullRequestId: requireField(optionalText(pr.node_id, 'pull request node id', true), 'pull request node id') }, target };
    return { providerTarget: {}, target };
  };

  const performOperation = async (octokit: ReturnType<GitHubMutationOptions['octokitOf']>, operation: string, input: GitHubMutationInput, { providerTarget, target }: MutationStep['resolved']): Promise<MutationResult> => {
    const project = target.project;
    const number = () => requireField(target.number, 'number');
    const title = () => requireField(input.title, 'title');
    const body = () => requireField(input.body, 'body');
    const discussion = () => requireField(providerTarget.discussion, 'discussion');
    const threadId = () => requireField(input.threadId, 'threadId');
    const state = () => requireField(input.state, 'state');
    switch (operation) {
      case 'create':
        return createPull(octokit, project, providerTarget, input);
      case 'update':
        return updatePull(octokit, target, input);
      case 'merge':
        return performMerge(octokit, target, input);
      case 'base':
      case 'update-branch':
      case 'rebase':
        return performChangeRequestWrite(operation, octokit, project, target, input, {
          requireMutationPullRequest, sameProject, pullTargetProject, targetMatches, invalidProviderPayload, rejected, isProviderString,
          graphqlWrite: (targetOctokit, query, variables) => graphqlWrite(targetOctokit, query, variables).then(() => undefined),
        }, providerTarget);
      case 'labels':
      case 'issue-labels':
        return writeIssueLabels(octokit, project, number(), input, rejected);
      case 'reviewers':
        return setReviewers(octokit, project, number(), requireField(input.reviewers, 'reviewers'));
      case 'state':
        return setState(() => octokit.rest.pulls.update({ owner: project.owner, repo: project.name, pull_number: number(), state: state() }), state());
      case 'issue-assignees':
        return performAssignees(octokit, project, target, input, { rejected, sameNames, invalidProviderPayload });
      case 'issue-state':
        return performIssueState(octokit, project, target, input, { setState, invalidProviderPayload });
      case 'issue-update':
        return updateIssue(octokit, target, input);
      case 'discussion-update':
        return updateDiscussionText(octokit, discussion().id, title(), input.body);
      case 'comment':
      case 'issue-comment':
        return postComment(octokit, project, number(), body());
      case 'change-request-comment-update':
      case 'issue-comment-update':
        return updateConversationComment(octokit, project, input);
      case 'change-request-comment-delete':
      case 'issue-comment-delete':
        return deleteConversationComment(octokit, project, input);
      case 'discussion-comment-update':
        return updateDiscussionComment(octokit, input);
      case 'discussion-comment-delete':
        return deleteDiscussionComment(octokit, input);
      case 'thread-reply':
        return replyToReviewThread(octokit, threadId(), body(), graphqlRejection);
      case 'thread-resolve':
        return setReviewThreadResolved(octokit, threadId(), requireField(input.resolved, 'resolved'), graphqlRejection);
      case 'discussion-comment':
        return commentOnDiscussion(octokit, discussion().id, input.body, input.replyTo);
      case 'discussion-state':
        return setDiscussionState(octokit, discussion().id, state(), input.reason);
      case 'discussion-answer':
        return setDiscussionAnswer(octokit, graphqlId(input.commentId), requireField(input.answer, 'answer'));
      case 'discussion-labels':
        return writeDiscussionLabels(octokit, project, discussion(), input, graphqlWrite, mutationError);
      case 'review-comment':
        return addReviewComment(octokit, providerTarget, target.headSha, input);
      case 'review-comment-update':
        return updateReviewComment(octokit, graphqlId(input.commentId), input.body);
      case 'review-comment-delete':
        return deleteReviewComment(octokit, graphqlId(input.commentId));
      case 'review-discard':
        return discardReview(octokit, providerTarget.pendingReviewId);
      case 'review-dismiss': return performReviewDismiss(octokit, project, number(), Number(requireField(input.reviewId, 'reviewId')), requireField(input.message, 'message'));
      case 'review':
        return performReview(octokit, target, providerTarget, input);
      case 'ready':
        return markReady(octokit, providerTarget);
      case 'draft':
        return convertToDraft(octokit, providerTarget);
      default:
        throw mutationError('Mutation kind is invalid');
    }
  };

  return Object.freeze({
    routes: Object.freeze(Object.keys(ROUTE_OPERATIONS)),
    prepare: ({ route, input, context, actor, credential }: MutationPreparation) => {
      const operation = fieldAt(ROUTE_OPERATIONS, route);
      if (!operation) throw mutationError('Source control mutation is unsupported');
      if (!isProviderString(operation)) throw mutationError('Mutation kind is invalid');
      const normalized = normalizeOperation(operation, input ?? {}, context, actor, credential, descriptor.limits);
      return { kind: recordKind(operation), input: normalized.input, digest: normalized.digest };
    },
    resolveTarget: async ({ session, context, kind, input, replayOf }: MutationResolution): Promise<MutationStep['resolved']> => {
      const operation = operationOf(kind);
      const octokit = octokitOf(session);
      if (replayOf) {
        if (operation !== 'create') return { providerTarget: {}, target: replayOf.target };
        const sourceRepo = (await resolveRepo(context.directory, input.headRemote))?.repo;
        return { providerTarget: { sourceProject: sourceRepo ? repoProject(sourceRepo) : null }, target: replayOf.target };
      }
      return rejected(() => resolveNew(octokit, context, operation, input));
    },
    afterSuccess: async ({ session, target }: { session: ProviderSession; target: MutationTarget }) => {
      onSucceeded({ session, target });
      await invalidatePulls(target.project.owner, target.project.name, octokitOf(session));
    },
    perform: async ({ session, kind, input, resolved }: MutationStep) => {
      const operation = operationOf(kind);
      return performOperation(octokitOf(session), operation, input, resolved);
    },
    reconcile: async ({ session, kind, input, resolved }: MutationStep): Promise<MutationCompletion> => {
      const operation = operationOf(kind);
      const octokit = octokitOf(session);
      const { target, providerTarget } = resolved;
      return operation === 'create'
        ? providerTarget.sourceProject
          ? await reconcileCreate(octokit, target.project, providerTarget.sourceProject, target.head, target.base)
          : unknownOutcome()
        : await reconcileExisting(octokit, operation, target, input);
    },
    classifyError: (cause: unknown) => {
      const error = failureFields(cause);
      const status = statusOf(error);
      if (error && isSafeInteger(status) && status >= 400 && status <= 499) {
        if (!Number.isSafeInteger(error.status)) error.status = status;
        if (!isProviderString(error.code)) error.code = 'GITHUB_MUTATION_REJECTED';
        return 'failed';
      }
      return 'outcome-unknown';
    },
    presentError: (cause: unknown) => {
      const failure = failureFields(cause);
      const error = failureFields(failure?.response ? providerRejection(cause) : cause);
      const status = isSafeInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : 500;
      const code = isProviderString(error?.code) && error.code ? error.code : 'GITHUB_MUTATION_FAILED';
      const ownMessage = code.startsWith('SOURCE_CONTROL_') || code.startsWith('INVALID_SOURCE_CONTROL_');
      if (!ownMessage && status !== 401) console.warn(`GitHub mutation failed: ${status} ${code} ${error?.name ?? 'unknown'}`);
      const message = ownMessage ? error?.message : status === 401 ? 'GitHub account is unavailable' : 'GitHub mutation failed';
      const body: GitHubMutationErrorBody = { error: message, code };
      if (error?.current !== undefined) body.current = error.current;
      return { status, body };
    },
  });
}
