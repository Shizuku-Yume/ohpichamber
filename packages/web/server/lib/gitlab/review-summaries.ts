import { z } from 'zod';
import { dismissReview, reconcileReviewDismiss } from './review-dismiss.js';
import type { SourceControlProjectRef, SourceControlReviewSummary } from 'ohpichamber-sdk';
import type { createGitLabClient } from './client.js';

type Client = ReturnType<typeof createGitLabClient>;

const approvalEntrySchema = z.object({
  user: z.object({
    username: z.string(),
    avatar_url: z.string().optional(),
    avatarUrl: z.string().optional(),
  }).passthrough().nullable().optional(),
  approved_at: z.string().nullable().optional(),
}).passthrough();

const approvalsAnswerSchema = z.object({
  approved_by: z.array(z.unknown()),
}).passthrough();

type ApprovalEntry = z.infer<typeof approvalEntrySchema>;
interface ReviewAuthor { login: string; avatarUrl?: string }

const approverOf = (entry: ApprovalEntry): SourceControlReviewSummary | null => {
  const user = entry.user;
  if (!user || !user.username) return null;
  const avatarUrl = user.avatar_url ?? user.avatarUrl;
  const author: ReviewAuthor = { login: user.username };
  if (avatarUrl !== undefined) author.avatarUrl = avatarUrl;
  return {
    id: `approval:${user.username}`,
    state: 'approved',
    author,
    submittedAt: entry.approved_at ?? null,
  };
};

const approversOf = (entries: unknown[]): Array<SourceControlReviewSummary | null> => entries.map((entry) => {
  const parsed = approvalEntrySchema.safeParse(entry);
  return parsed.success ? approverOf(parsed.data) : null;
});
// external: https://docs.gitlab.com/api/merge_request_approvals/#retrieve-approval-state-for-a-merge-request `/approvals` lists every approver on all tiers; `/approval_state` is Premium-only and omits approvals outside the rules.
export const readReviewSummaries = async (
  client: Client, project: SourceControlProjectRef, number: number,
): Promise<SourceControlReviewSummary[] | undefined> => {
  let approvals: unknown;
  try {
    approvals = await client.MergeRequestApprovals.showConfiguration(project.id, { mergerequestIId: number });
  } catch {
    return undefined;
  }
  const answer = approvalsAnswerSchema.safeParse(approvals);
  if (!answer.success) return undefined;
  const approvers = approversOf(answer.data.approved_by);
  const seen = new Set<string>();
  const summaries = approvers.filter((approver): approver is SourceControlReviewSummary => {
    if (!approver || seen.has(approver.id)) return false;
    seen.add(approver.id);
    return true;
  });
  return summaries.length === 0 && approvers.length > 0 ? undefined : summaries;
};

const currentUserSchema = z.object({
  username: z.string(),
  avatar_url: z.string().nullable().optional(),
}).passthrough();

export const toReviewPerson = (value: Awaited<ReturnType<Client['Users']['showCurrentUser']>> | undefined) => {
  const parsed = currentUserSchema.safeParse(value);
  if (!parsed.success || !parsed.data.username) return null;
  return { login: parsed.data.username, avatarUrl: parsed.data.avatar_url ?? undefined };
};

export const gitlabReviewMethods = <Target extends { projectId: string; number: number }>(client: Client) => ({
  dismissReview: (payload: { providerTarget: Target }) => dismissReview(client, payload.providerTarget),
  reconcileReviewDismiss: (providerTarget: Target) => reconcileReviewDismiss(client, providerTarget),
});

export const reviewField = (reviews: SourceControlReviewSummary[] | undefined) => (reviews === undefined ? {} : { reviews });
