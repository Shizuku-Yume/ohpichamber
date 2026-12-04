import { z } from 'zod';
import { parseTrackedItem } from '../tracked-items/items.js';
import type { TrackedThread } from '../tracked-items/contracts.js';
import { escapeAttribute } from '../dispatch-results/runtime.js';
import type { JsonValue } from '../shared/json-values.js';

const parse = <S extends z.ZodType>(schema: S, value: Parameters<S['safeParse']>[0]): z.output<S> | null => {
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

export const PR_WATCH_EVENTS = ['merged', 'closed', 'checks-failed', 'checks-passed', 'conflict', 'behind', 'queue-removed', 'activity'] as const;
export type PrWatchEvent = (typeof PR_WATCH_EVENTS)[number];
export const PR_WATCH_EVENT_TEXT = {
  merged: 'it was merged',
  closed: 'it was closed without merging',
  'checks-failed': 'a check failed',
  'checks-passed': 'every check passed',
  conflict: 'it conflicts with its base branch',
  behind: 'its branch is behind the base branch',
  'queue-removed': 'it was removed from the merge queue',
  activity: 'someone commented or reviewed',
} satisfies Record<PrWatchEvent, string>;

export const prWatchSnapshotSchema = z.object({
  state: z.enum(['open', 'closed', 'merged']),
  headSha: z.string().nullable(),
  checks: z.enum(['success', 'failure', 'pending', 'unknown']).nullable(),
  merge: z.string().nullable(),
  activity: z.number().int().nonnegative().nullable(),
  title: z.string(),
});
export type PrWatchPullSnapshot = z.output<typeof prWatchSnapshotSchema>;

const GITHUB_PULL = /^\/([^/]+)\/([^/]+)\/pull\/(\d+)(?:\/|$)/;
const GITLAB_MERGE_REQUEST = /^\/(.+)\/([^/]+)\/-\/merge_requests\/(\d+)(?:\/|$)/;

export const parsePullRequestUrl = (value: JsonValue | undefined): TrackedThread | null => {
  const address = parse(z.string().trim().min(1), value);
  if (!address || !URL.canParse(address)) return null;
  const url = new URL(address);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const github = GITHUB_PULL.exec(url.pathname);
  if (github) {
    const [, owner, repo, number] = github;
    return parseTrackedItem({ provider: 'github', instance: host === 'github.com' ? undefined : host, kind: 'pull', owner, repo, number: Number(number) });
  }
  const gitlab = GITLAB_MERGE_REQUEST.exec(url.pathname);
  if (gitlab) {
    const [, owner, repo, number] = gitlab;
    return parseTrackedItem({ provider: 'gitlab', instance: url.origin, kind: 'pull', owner, repo, number: Number(number) });
  }
  return null;
};

export const changesBetween = (previous: PrWatchPullSnapshot | null | undefined, next: PrWatchPullSnapshot | null | undefined): PrWatchEvent[] => {
  if (!next) return [];
  if (next.state === 'merged') return ['merged'];
  if (next.state === 'closed') return ['closed'];
  if (!previous) return [];
  const events: PrWatchEvent[] = [];
  const newHead = Boolean(previous.headSha && next.headSha && previous.headSha !== next.headSha);
  if (next.checks === 'failure' && (previous.checks !== 'failure' || newHead)) events.push('checks-failed');
  if (next.checks === 'success' && (previous.checks !== 'success' || newHead)) events.push('checks-passed');
  if (next.merge === 'dirty' && previous.merge !== 'dirty') events.push('conflict');
  if (next.merge === 'behind' && previous.merge !== 'behind') events.push('behind');
  if (next.activity !== null && previous.activity !== null && next.activity > previous.activity) events.push('activity');
  return events;
};

const MAX_NAMES = 8;

const cleanNames = (names: string[]): string[] =>
  Array.from(new Set(names.map((name) => name.replace(/[<>\s]+/g, ' ').trim().slice(0, 80)).filter(Boolean)));

const nameList = (names: string[]): string => {
  const clean = cleanNames(names);
  if (clean.length === 0) return '';
  const shown = clean.slice(0, MAX_NAMES).join(', ');
  return clean.length > MAX_NAMES ? `${shown} and ${clean.length - MAX_NAMES} more` : shown;
};

export type PrWatchWakeDetails = {
  events: PrWatchEvent[];
  failedChecks: string[];
  authors: string[];
  queueRemovalReason?: string | undefined;
};

const describeEvent = (event: PrWatchEvent, wake: PrWatchWakeDetails): string => {
  if (event === 'queue-removed' && wake.queueRemovalReason) return `${PR_WATCH_EVENT_TEXT[event]} (${wake.queueRemovalReason})`;
  const names = event === 'checks-failed' ? nameList(wake.failedChecks) : event === 'activity' ? nameList(wake.authors) : '';
  return names ? `${PR_WATCH_EVENT_TEXT[event]} (${names})` : PR_WATCH_EVENT_TEXT[event];
};

export const buildWakeMessage = (watch: { url: string; item: { number: number } }, wake: PrWatchWakeDetails): string => {
  const number = watch.item.number;
  const changes = wake.events.map((event) => describeEvent(event, wake));
  const finished = wake.events.some((event) => event === 'merged' || event === 'closed');
  const next = finished
    ? 'There is nothing more to wait for.'
    : 'You are no longer watching it. Read what changed and act on it; call pr.watch again when you need to wait for it once more.';
  return `<ohpichamber-pull-request url="${escapeAttribute(watch.url)}" number="${number}">\nPull request #${number}: ${changes.join('; ')}.\n${next}\n</ohpichamber-pull-request>`;
};
