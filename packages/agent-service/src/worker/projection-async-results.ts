import { z } from 'zod';
import type { CustomMessageEntry } from '@oh-my-pi/pi-coding-agent/session/session-entries';
import type { AsyncJobResultJob, NoticePart } from '@ohpichamber/agent-contract';
import type { NativeMessage } from './projection-native.ts';
import { toolResultText } from './projection-parts.ts';

/** `customType` of OMP's owner-routed async job delivery (`ASYNC_RESULT_MESSAGE_TYPE`). */
export const ASYNC_RESULT_CUSTOM_TYPE = 'async-result';
const AsyncResultJobDetailsSchema = z.looseObject({
  jobId: z.string().min(1),
  type: z.string().min(1).optional(),
  status: z.string().min(1).optional(),
  agentId: z.string().min(1).optional(),
  label: z.string().optional(),
  durationMs: z.number().nonnegative().optional(),
});
const AsyncResultDetailsSchema = z.looseObject({
  jobs: z.array(AsyncResultJobDetailsSchema).catch([]),
});
type AsyncResultJobDetails = z.infer<typeof AsyncResultJobDetailsSchema>;

/** A `<` the harness escaped before its own tag names so job output could not forge one. */
const ESCAPED_HARNESS_TAG_RE = /&lt;(?=\s*\/?\s*(?:irc|tangent-notice|system-[a-z][a-z-]*)(?![\w-]))/gi;
function unescapeHarnessTags(text: string): string {
  return text.replace(ESCAPED_HARNESS_TAG_RE, '<');
}

/** `── Job <id> (<headerLabel>) ──` separators the batch template puts between jobs. */
const ASYNC_JOB_SECTION_RE = /^── Job (\S+)(?:\s+\([^)]*\))? ──\s*$/gm;
const TASK_RESULT_BLOCK_RE = /<task-result\b([^>]*)>([\s\S]*?)<\/task-result>/g;
const TASK_RESULT_ID_RE = /\bid="([^"]+)"/;
const ASYNC_AGENT_LINE_RE = /^Agent: (?:agent|history):\/\/\S+.*$/gm;

function taskResultBody(block: string): string {
  // Mirror `useSubagentReports` / upstream `cleanTaskResultBody`: keep every
  // present section in envelope order, not just the first that parses.
  const sections: string[] = [];
  const abort = /<abort-reason>\s*([\s\S]*?)\s*<\/abort-reason>/.exec(block);
  if (abort?.[1]) sections.push(abort[1]);
  const error = /<error>\s*([\s\S]*?)\s*<\/error>/.exec(block);
  if (error?.[1]) sections.push(error[1]);
  const output = /<output>\s*([\s\S]*?)\s*<\/output>/.exec(block);
  const preview = /<preview\b[^>]*>\s*([\s\S]*?)\s*<\/preview>/.exec(block);
  if (output?.[1]) sections.push(output[1]);
  else if (preview?.[1]) sections.push(preview[1]);
  const merge = /<merge-summary>\s*([\s\S]*?)\s*<\/merge-summary>/.exec(block);
  if (merge?.[1]) sections.push(merge[1]);
  if (sections.length > 0) return sections.join('\n\n');
  return block
    .replace(/<meta\b[^>]*\/?>/gi, '')
    .replace(/<\/?(?:output|preview|error|abort-reason|merge-summary)(?:\s[^>]*)?>/gi, '')
    .trim();
}

/**
 * One job's share of the batch text: its `── Job` section in a multi-job
 * delivery, or the whole stripped body when it is the only job.
 */
function asyncJobSection(body: string, jobId: string, single: boolean): string {
  const markers = [...body.matchAll(ASYNC_JOB_SECTION_RE)];
  if (markers.length === 0) return single ? body : '';
  for (const [index, marker] of markers.entries()) {
    if (marker[1] !== jobId) continue;
    const start = marker.index + marker[0].length;
    const end = index + 1 < markers.length ? markers[index + 1]!.index : body.length;
    return body.slice(start, end);
  }
  return '';
}

/**
 * A job's report as clean Markdown: for a `task` job the `<task-result>`
 * envelope's payload, for any other job its section with the delivery's
 * boilerplate lines (`Agent:` handles, `<system-notice>` wrapper) stripped.
 */
function asyncJobReportText(job: AsyncResultJobDetails, body: string, single: boolean, taskResults: ReadonlyMap<string, string>): string {
  if (job.type === 'task') {
    const block = taskResults.get(job.jobId)
      ?? (job.agentId !== undefined ? taskResults.get(job.agentId) : undefined)
      ?? (single ? taskResults.values().next().value : undefined);
    if (block !== undefined) return unescapeHarnessTags(taskResultBody(block)).trim();
  }
  const section = asyncJobSection(body, job.jobId, single);
  const cleaned = section
    .replace(TASK_RESULT_BLOCK_RE, (_match, attrs: string, inner: string) => taskResultBody(inner))
    .replace(ASYNC_AGENT_LINE_RE, '')
    // The batch template's delivery headline and resume cue are notice
    // framing, not report.
    .replace(/^(?:\d+ )?background jobs?[^\n]*(?:has|have) completed\.?\s*/i, '')
    .replace(/^Resume your work using the results? below\.?\s*/im, '')
    .trim();
  return unescapeHarnessTags(cleaned);
}

/**
 * The structured half of an `async-result` delivery: `details.jobs` joined
 * with each job's report extracted from the rendered batch text, harness
 * `<system-notice>`/`<task-result>` envelopes already removed.
 */
function asyncJobResultJobs(content: CustomMessageEntry['content'], details: CustomMessageEntry['details']): AsyncJobResultJob[] {
  const parsed = AsyncResultDetailsSchema.safeParse(details ?? {});
  const jobs = parsed.success ? parsed.data.jobs : [];
  if (jobs.length === 0) return [];
  const raw = Array.isArray(content) ? toolResultText(content) : content;
  const notice = /<system-notice[^>]*>([\s\S]*?)<\/system-notice>/.exec(raw);
  const body = (notice?.[1] ?? raw).trim();
  const taskResults = new Map<string, string>();
  for (const match of body.matchAll(TASK_RESULT_BLOCK_RE)) {
    const id = TASK_RESULT_ID_RE.exec(match[1] ?? '')?.[1];
    if (id && !taskResults.has(id)) taskResults.set(id, match[2] ?? '');
  }
  const single = jobs.length === 1;
  return jobs.map((job): AsyncJobResultJob => {
    const reportText = asyncJobReportText(job, body, single, taskResults);
    const status = job.status === 'running' || job.status === 'completed' || job.status === 'failed' || job.status === 'cancelled'
      ? job.status : undefined;
    const subagentId = job.type === 'task' ? job.agentId ?? job.jobId : job.agentId;
    const result: AsyncJobResultJob = { jobId: job.jobId, reportText };
    if (subagentId !== undefined) result.subagentId = subagentId;
    if (job.type !== undefined) result.type = job.type;
    if (status !== undefined) result.status = status;
    if (job.label !== undefined) result.label = job.label;
    if (job.durationMs !== undefined) result.durationMs = job.durationMs;
    return result;
  });
}

export function asyncJobResultNotice(content: CustomMessageEntry['content'], details: CustomMessageEntry['details'], partIdValue: string): NoticePart | undefined {
  const jobs = asyncJobResultJobs(content, details);
  if (jobs.length === 0) return undefined;
  const failed = jobs.some(job => job.status === 'failed');
  return {
    type: 'notice',
    partId: partIdValue,
    noticeType: 'async_job_result',
    level: failed ? 'error' : 'info',
    details: { jobs },
  };
}

export function isAsyncResultMessage(message: NativeMessage): message is Extract<NativeMessage, { role: 'custom' }> {
  return message.role === 'custom' && message.customType === ASYNC_RESULT_CUSTOM_TYPE;
}
