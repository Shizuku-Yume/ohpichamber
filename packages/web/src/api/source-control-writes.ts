import type {
  CreateChangeRequestInput,
  MergeChangeRequestInput,
  ReadyChangeRequestInput,
  DraftChangeRequestInput,
  CommentInput,
  CommentUpdateInput,
  CommentDeleteInput,
  DiscussionCommentInput,
  ReviewChangeRequestInput,
  ReviewCommentDeleteInput,
  ReviewCommentInput,
  ReviewCommentUpdateInput,
  ReviewDiscardInput,
  ReviewDismissInput,
  SetDiscussionAnswerInput,
  SetDiscussionStateInput,
  SetStateInput,
  SetLabelsInput,
  SetReviewersInput,
  ThreadReplyInput,
  ThreadResolveInput,
  SourceControlAPI,
  SourceControlExistingMutationTarget,
  UpdateChangeRequestInput,
  UpdateIssueInput,
  UpdateDiscussionInput,
} from '@ohpichamber/ui/lib/api/types';
import { fetchChangeRequestReviewState } from './repository-references';
import { isNonEmptyString } from './boundary-guards';
import {
  type MutationBody,
  type CreateBody,
  type UpdateBody,
  type ReviewBody,
  type SourceControlFetch,
  normalizeIdentity,
  post,
} from './source-control-request';
import {
  type MutationReceiptDTO,
  mutationBody,
  parseMutationReceipt,
  parseEmptyMutationResult,
  parseCreateMutationResult,
  parseMergeMutationResult,
  parseReviewMutationResult,
  parseStateMutationResult,
  parseReadyMutationResult,
  parseDraftMutationResult,
} from './source-control-receipts';
import { isVoteValue } from './source-control-reviews';

export const createChangeWrites = (fetch: SourceControlFetch) => ({
  changeRequestCreate: async (payload: CreateChangeRequestInput) => {
    const identity = normalizeIdentity(payload);
    const context = mutationBody(payload, identity, 'create');
    const body: CreateBody = {
      ...context,
      title: payload.title,
    };
    if (payload.body !== undefined) body.body = payload.body;
    if (payload.draft !== undefined) body.draft = payload.draft;
    if (payload.remote) body.remote = payload.remote;
    if (payload.headRemote) body.headRemote = payload.headRemote;
    const result = await post<MutationReceiptDTO>(fetch, identity, '/pr/create', body);
    return parseMutationReceipt(result, payload, identity, parseCreateMutationResult);
  },
  issueUpdate: async (payload: UpdateIssueInput) => {
    const identity = normalizeIdentity(payload);
    const body: UpdateBody = { ...mutationBody(payload, identity, 'existing'), title: payload.title };
    if (payload.body !== undefined) body.body = payload.body;
    const result = await post<MutationReceiptDTO>(fetch, identity, '/issues/update', body);
    return parseMutationReceipt(result, payload, identity, parseEmptyMutationResult);
  },
  changeRequestCommentUpdate: async (payload: CommentUpdateInput) => {
    const identity = normalizeIdentity(payload);
    const result = await post<MutationReceiptDTO>(fetch, identity, '/pr/comment/update', {
      ...mutationBody(payload, identity, 'existing'), commentId: payload.commentId, body: payload.body,
    });
    return parseMutationReceipt(result, payload, identity, parseEmptyMutationResult);
  },
  changeRequestCommentDelete: async (payload: CommentDeleteInput) => {
    const identity = normalizeIdentity(payload);
    const result = await post<MutationReceiptDTO>(fetch, identity, '/pr/comment/delete', {
      ...mutationBody(payload, identity, 'existing'), commentId: payload.commentId,
    });
    return parseMutationReceipt(result, payload, identity, parseEmptyMutationResult);
  },
  issueCommentUpdate: async (payload: CommentUpdateInput) => {
    const identity = normalizeIdentity(payload);
    const result = await post<MutationReceiptDTO>(fetch, identity, '/issues/comment/update', {
      ...mutationBody(payload, identity, 'existing'), commentId: payload.commentId, body: payload.body,
    });
    return parseMutationReceipt(result, payload, identity, parseEmptyMutationResult);
  },
  issueCommentDelete: async (payload: CommentDeleteInput) => {
    const identity = normalizeIdentity(payload);
    const result = await post<MutationReceiptDTO>(fetch, identity, '/issues/comment/delete', {
      ...mutationBody(payload, identity, 'existing'), commentId: payload.commentId,
    });
    return parseMutationReceipt(result, payload, identity, parseEmptyMutationResult);
  },
  discussionCommentUpdate: async (payload: CommentUpdateInput) => {
    const identity = normalizeIdentity(payload);
    const result = await post<MutationReceiptDTO>(fetch, identity, '/discussions/comment/update', {
      ...mutationBody(payload, identity, 'existing'), commentId: payload.commentId, body: payload.body,
    });
    return parseMutationReceipt(result, payload, identity, parseEmptyMutationResult);
  },
  discussionCommentDelete: async (payload: CommentDeleteInput) => {
    const identity = normalizeIdentity(payload);
    const result = await post<MutationReceiptDTO>(fetch, identity, '/discussions/comment/delete', {
      ...mutationBody(payload, identity, 'existing'), commentId: payload.commentId,
    });
    return parseMutationReceipt(result, payload, identity, parseEmptyMutationResult);
  },
  changeRequestUpdate: async (payload: UpdateChangeRequestInput) => {
    const identity = normalizeIdentity(payload);
    const body: UpdateBody = { ...mutationBody(payload, identity, 'existing'), title: payload.title };
    if (payload.body !== undefined) body.body = payload.body;
    const result = await post<MutationReceiptDTO>(fetch, identity, '/pr/update', body);
    return parseMutationReceipt(result, payload, identity, parseEmptyMutationResult);
  },
  changeRequestMerge: async (payload: MergeChangeRequestInput) => {
    const identity = normalizeIdentity(payload);
    const result = await post<MutationReceiptDTO>(fetch, identity, '/pr/merge', {
      ...mutationBody(payload, identity, 'existing'), method: payload.method,
      cancel: payload.cancel,
    });
    return parseMutationReceipt(result, payload, identity, parseMergeMutationResult);
  },
  changeRequestReady: async (payload: ReadyChangeRequestInput) => {
    const identity = normalizeIdentity(payload);
    const result = await post<MutationReceiptDTO>(fetch, identity, '/pr/ready', mutationBody(payload, identity, 'existing'));
    return parseMutationReceipt(result, payload, identity, parseReadyMutationResult);
  },
  changeRequestDraft: async (payload: DraftChangeRequestInput) => {
    const identity = normalizeIdentity(payload);
    const result = await post<MutationReceiptDTO>(fetch, identity, '/pr/draft', mutationBody(payload, identity, 'existing'));
    return parseMutationReceipt(result, payload, identity, parseDraftMutationResult);
  },
  changeRequestComment: async (payload: CommentInput) => {
    const identity = normalizeIdentity(payload);
    const result = await post<MutationReceiptDTO>(fetch, identity, '/pr/comment', {
      ...mutationBody(payload, identity, 'existing'), body: payload.body,
    });
    return parseMutationReceipt(result, payload, identity, parseEmptyMutationResult);
  },
  changeRequestStartThread: async (payload: CommentInput) => {
    const identity = normalizeIdentity(payload);
    const result = await post<MutationReceiptDTO>(fetch, identity, '/pr/thread/start', {
      ...mutationBody(payload, identity, 'existing'), body: payload.body,
    });
    return parseMutationReceipt(result, payload, identity, parseEmptyMutationResult);
  },
  changeRequestReplyToThread: async (payload: ThreadReplyInput) => {
    const identity = normalizeIdentity(payload);
    const result = await post<MutationReceiptDTO>(fetch, identity, '/pr/thread/reply', {
      ...mutationBody(payload, identity, 'existing'), threadId: payload.threadId, body: payload.body,
    });
    return parseMutationReceipt(result, payload, identity, parseEmptyMutationResult);
  },
  changeRequestResolveThread: async (payload: ThreadResolveInput) => {
    const identity = normalizeIdentity(payload);
    const result = await post<MutationReceiptDTO>(fetch, identity, '/pr/thread/resolve', {
      ...mutationBody(payload, identity, 'existing'), threadId: payload.threadId, resolved: payload.resolved,
    });
    return parseMutationReceipt(result, payload, identity, parseEmptyMutationResult);
  },
  changeRequestReview: async (payload: ReviewChangeRequestInput) => {
    const identity = normalizeIdentity(payload);
    const context = mutationBody(payload, identity, 'existing');

    let body: ReviewBody;
    if (payload.votes !== undefined) {
      const entries = Object.entries(payload.votes);
      if (payload.verdict !== undefined || (entries.length === 0 && payload.publishDrafts !== true)
        || entries.some(([label, value]) => !isNonEmptyString(label) || !isVoteValue(value))) {
        throw new Error('Source control review input is invalid');
      }
      body = { ...context, votes: Object.fromEntries(entries), publishDrafts: payload.publishDrafts };
    } else {
      body = { ...context, verdict: payload.verdict };
    }
    if (payload.body !== undefined) body.body = payload.body;
    const result = await post<MutationReceiptDTO>(fetch, identity, '/pr/review', body);
    return parseMutationReceipt(result, payload, identity, parseReviewMutationResult);
  },
  changeRequestReviewState: (context, ref) => fetchChangeRequestReviewState(fetch, context, ref),
  changeRequestReviewComment: async (payload: ReviewCommentInput) => {
    const identity = normalizeIdentity(payload);
    const position = payload.line === undefined
      ? { path: payload.path }
      : { path: payload.path, side: payload.side, line: payload.line, startLine: payload.startLine };
    const result = await post<MutationReceiptDTO>(fetch, identity, '/pr/review/comment', {
      ...mutationBody(payload, identity, 'existing'), ...position, body: payload.body,
    });
    return parseMutationReceipt(result, payload, identity, parseEmptyMutationResult);
  },
  changeRequestReviewCommentUpdate: async (payload: ReviewCommentUpdateInput) => {
    const identity = normalizeIdentity(payload);
    const result = await post<MutationReceiptDTO>(fetch, identity, '/pr/review/comment/update', {
      ...mutationBody(payload, identity, 'existing'), commentId: payload.commentId, body: payload.body,
    });
    return parseMutationReceipt(result, payload, identity, parseEmptyMutationResult);
  },
  changeRequestReviewCommentDelete: async (payload: ReviewCommentDeleteInput) => {
    const identity = normalizeIdentity(payload);
    const result = await post<MutationReceiptDTO>(fetch, identity, '/pr/review/comment/delete', {
      ...mutationBody(payload, identity, 'existing'), commentId: payload.commentId,
    });
    return parseMutationReceipt(result, payload, identity, parseEmptyMutationResult);
  },
  changeRequestReviewDiscard: async (payload: ReviewDiscardInput) => {
    const identity = normalizeIdentity(payload);
    const result = await post<MutationReceiptDTO>(fetch, identity, '/pr/review/discard', mutationBody(payload, identity, 'existing'));
    return parseMutationReceipt(result, payload, identity, parseEmptyMutationResult);
  },
  changeRequestDismissReview: async (payload: ReviewDismissInput) => {
    const identity = normalizeIdentity(payload);
    const body = { ...mutationBody(payload, identity, 'existing'), reviewId: payload.reviewId, message: payload.message, dismissed: payload.dismissed };
    return parseMutationReceipt(await post<MutationReceiptDTO>(fetch, identity, '/pr/review/dismiss', body), payload, identity, parseEmptyMutationResult);
  },
  changeRequestSetState: async (payload: SetStateInput) => {
    const identity = normalizeIdentity(payload);
    const result = await post<MutationReceiptDTO>(fetch, identity, '/pr/state', {
      ...mutationBody(payload, identity, 'existing'), state: payload.state,
    });
    return parseMutationReceipt(result, payload, identity, parseStateMutationResult);
  },
} satisfies Partial<SourceControlAPI>);

export const createLabelWrites = (fetch: SourceControlFetch) => ({
  changeRequestSetLabels: async (payload: SetLabelsInput) => {
    const identity = normalizeIdentity(payload);
    const result = await post<MutationReceiptDTO>(fetch, identity, '/pr/labels', {
      ...mutationBody(payload, identity, 'existing'), labels: payload.labels,
    });
    return parseMutationReceipt(result, payload, identity, parseEmptyMutationResult);
  },
  issueSetLabels: async (payload: SetLabelsInput) => {
    const identity = normalizeIdentity(payload);
    const result = await post<MutationReceiptDTO>(fetch, identity, '/issues/labels', {
      ...mutationBody(payload, identity, 'existing'), labels: payload.labels,
    });
    return parseMutationReceipt(result, payload, identity, parseEmptyMutationResult);
  },
  changeRequestSetReviewers: async (payload: SetReviewersInput) => {
    const identity = normalizeIdentity(payload);
    const result = await post<MutationReceiptDTO>(fetch, identity, '/pr/reviewers', {
      ...mutationBody(payload, identity, 'existing'), reviewers: payload.reviewers,
    });
    return parseMutationReceipt(result, payload, identity, parseEmptyMutationResult);
  },
} satisfies Partial<SourceControlAPI>);

export const createConversationWrites = (fetch: SourceControlFetch) => ({
  issueComment: async (payload: CommentInput) => {
    const identity = normalizeIdentity(payload);
    const result = await post<MutationReceiptDTO>(fetch, identity, '/issues/comment', {
      ...mutationBody(payload, identity, 'existing'), body: payload.body,
    });
    return parseMutationReceipt(result, payload, identity, parseEmptyMutationResult);
  },
  discussionComment: async (payload: DiscussionCommentInput) => {
    const identity = normalizeIdentity(payload);

    const body: MutationBody<SourceControlExistingMutationTarget> & { body: string; replyTo?: string } = {
      ...mutationBody(payload, identity, 'existing'), body: payload.body,
    };
    if (payload.replyTo) body.replyTo = payload.replyTo;
    const result = await post<MutationReceiptDTO>(fetch, identity, '/discussions/comment', body);
    return parseMutationReceipt(result, payload, identity, parseEmptyMutationResult);
  },
  discussionSetState: async (payload: SetDiscussionStateInput) => {
    const identity = normalizeIdentity(payload);
    const context = mutationBody(payload, identity, 'existing');

    const result = await post<MutationReceiptDTO>(fetch, identity, '/discussions/state', payload.state === 'closed'
      ? { ...context, state: 'closed', reason: payload.reason }
      : { ...context, state: 'open' });
    return parseMutationReceipt(result, payload, identity, parseStateMutationResult);
  },
  discussionSetAnswer: async (payload: SetDiscussionAnswerInput) => {
    const identity = normalizeIdentity(payload);
    const result = await post<MutationReceiptDTO>(fetch, identity, '/discussions/answer', {
      ...mutationBody(payload, identity, 'existing'), commentId: payload.commentId, answer: payload.answer,
    });
    return parseMutationReceipt(result, payload, identity, parseEmptyMutationResult);
  },
  discussionUpdate: async (payload: UpdateDiscussionInput) => {
    const identity = normalizeIdentity(payload);
    const body: UpdateBody = { ...mutationBody(payload, identity, 'existing'), title: payload.title };
    if (payload.body !== undefined) body.body = payload.body;
    const result = await post<MutationReceiptDTO>(fetch, identity, '/discussions/update', body);
    return parseMutationReceipt(result, payload, identity, parseEmptyMutationResult);
  },
  discussionSetLabels: async (payload: SetLabelsInput) => {
    const identity = normalizeIdentity(payload);
    const result = await post<MutationReceiptDTO>(fetch, identity, '/discussions/labels', {
      ...mutationBody(payload, identity, 'existing'), labels: payload.labels,
    });
    return parseMutationReceipt(result, payload, identity, parseEmptyMutationResult);
  },
} satisfies Partial<SourceControlAPI>);
