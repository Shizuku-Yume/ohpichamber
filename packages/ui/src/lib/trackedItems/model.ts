import { z } from 'zod';
import { sourceControlProviderIdSchema } from '@/lib/source-control/providerId';
import type { DiscussionLiveSummary, IssueLiveSummary, ChangeRequestLiveSummary } from '@/lib/api/types';
import { joinProjectPath } from '@/lib/source-control/projectPath';

export type TrackedThreadKind = 'pull' | 'issue' | 'discussion';
export type TrackedThread<Kind extends TrackedThreadKind = TrackedThreadKind> = {
  provider: string;
  instance: string;
  kind: Kind;
  owner: string;
  repo: string;
  number: number;
  accountId?: string;
};
export type TrackedItem = TrackedThread<'pull'> | TrackedThread<'issue'> | TrackedThread<'discussion'>;

export const trackedItemKey = (item: TrackedItem): string => {
  const thread = `${item.kind}|${joinProjectPath(item.owner, item.repo)}#${item.number}`.toLowerCase();
  const account = item.accountId ? `@${item.accountId}` : '';
  return `${item.provider}|${item.instance.toLowerCase()}|${thread}${account}`;
};

const checksSchema = z.object({
  state: z.enum(['success', 'failure', 'pending', 'unknown']),
  total: z.number(),
  success: z.number(),
  failure: z.number(),
  pending: z.number(),
  inProgress: z.number().optional(),
  queued: z.number().optional(),
  startedAt: z.string().optional(),
});

const pullSummarySchema = z.object({
  owner: z.string(),
  repo: z.string(),
  number: z.number(),
  state: z.enum(['open', 'closed', 'merged']),
  draft: z.boolean(),
  title: z.string(),
  headSha: z.string().optional(),
  base: z.string().optional(),
  mergeable: z.boolean().nullable(),
  mergeableState: z.string().nullable(),
  isInMergeQueue: z.boolean().optional(),
  mergeQueueEntry: z.object({ state: z.string(), position: z.number().int().nonnegative() }).nullish(),
  autoMergeRequest: z.object({ enabledAt: z.string(), mergeMethod: z.string() }).nullish(),
  checks: checksSchema.nullable(),
}) satisfies z.ZodType<ChangeRequestLiveSummary>;

const issueSummarySchema = z.object({
  owner: z.string(),
  repo: z.string(),
  number: z.number(),
  title: z.string(),
  state: z.enum(['open', 'completed', 'not_planned']),
}) satisfies z.ZodType<IssueLiveSummary>;

const discussionSummarySchema = z.object({
  owner: z.string(),
  repo: z.string(),
  number: z.number(),
  title: z.string(),
  state: z.enum(['open', 'resolved', 'outdated', 'duplicate']),
  answered: z.boolean().nullable(),
}) satisfies z.ZodType<DiscussionLiveSummary>;

const legacyGitHubThreadSchema = z.looseObject({ provider: z.literal('github'), instance: z.undefined() });

const trackedThreadSchema = z.object({
  provider: sourceControlProviderIdSchema,
  instance: z.string().min(1),
  owner: z.string(),
  repo: z.string().min(1),
  number: z.number().int().positive(),
  kind: z.enum(['pull', 'issue', 'discussion']),
  accountId: z.string().min(1).optional(),
});

const trackedItemSchema = z.preprocess((value) => {
  const legacy = legacyGitHubThreadSchema.safeParse(value);
  return legacy.success ? { ...legacy.data, instance: 'github.com' } : value;
}, trackedThreadSchema) satisfies z.ZodType<TrackedItem>;

export type TrackedItemState =
  | { type: 'pull'; item: TrackedThread<'pull'>; state: ChangeRequestLiveSummary | null; fetchedAt: number }
  | { type: 'issue'; item: TrackedThread<'issue'>; state: IssueLiveSummary | null; fetchedAt: number }
  | { type: 'discussion'; item: TrackedThread<'discussion'>; state: DiscussionLiveSummary | null; fetchedAt: number };

const recordSchema = z.object({ key: z.string(), item: trackedItemSchema, state: z.unknown(), fetchedAt: z.number() });

type ParsedRecord = { key: string; record: TrackedItemState };

const toRecord = ({ key, item, state, fetchedAt }: z.infer<typeof recordSchema>): ParsedRecord | null => {
  if (key !== trackedItemKey(item)) return null;
  if (item.kind === 'pull') {
    const summary = state === null ? null : pullSummarySchema.safeParse(state);
    if (summary && !summary.success) return null;
    return { key, record: { type: 'pull', item: { ...item, kind: 'pull' as const }, state: summary ? summary.data : null, fetchedAt } };
  }
  if (item.kind === 'discussion') {
    const summary = state === null ? null : discussionSummarySchema.safeParse(state);
    if (summary && !summary.success) return null;
    return { key, record: { type: 'discussion', item: { ...item, kind: 'discussion' as const }, state: summary ? summary.data : null, fetchedAt } };
  }
  const summary = state === null ? null : issueSummarySchema.safeParse(state);
  if (summary && !summary.success) return null;
  return { key, record: { type: 'issue', item: { ...item, kind: 'issue' as const }, state: summary ? summary.data : null, fetchedAt } };
};

export const trackedItemRecordSchema = recordSchema.transform(toRecord).nullable().catch(null);

export const trackedItemRecordsSchema = z.array(z.unknown()).catch([]).transform((values) => values.flatMap((value) => {
  const parsed = trackedItemRecordSchema.parse(value);
  return parsed ? [parsed] : [];
}));
