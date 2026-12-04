import { isRecord, isString } from '../shared/guards.js';
import type { JsonObject, JsonValue } from '../shared/json-values.js';
import type { BackgroundResult, ToolActivity } from './contracts.js';

const LABEL_CHAR_LIMIT = 60;
const COMMAND_STEP_LIMIT = 4;
const FILES_CHAR_LIMIT = 120;
const COMMANDS_CHAR_LIMIT = 180;
const TOOLS_CHAR_LIMIT = 100;
const RECORD_SHARES = [1, 0.75, 0.5, 0.25, 0];
const SEPARATOR = '; ';
export const STARTED = 'started in background';

export interface AssistEditPreviewFile {
  path?: string | undefined;
  op?: string | undefined;
}

export interface AssistAsyncJobNotice {
  jobId?: string | undefined;
  type?: string | undefined;
  status?: string | undefined;
  label?: string | undefined;
}

export interface AssistAnyPart {
  type: string;
  partId?: string | undefined;
  content?: JsonValue | undefined;
  toolCallId?: string | undefined;
  toolName?: string | undefined;
  input?: JsonValue | undefined;
  status?: string | undefined;
  output?: JsonValue | undefined;
  error?: string | undefined;
  isError?: boolean | undefined;
  errorKind?: string | undefined;
  noticeType?: string | undefined;
  details?: JsonObject | undefined;
  editPreview?: { files?: readonly AssistEditPreviewFile[] | undefined } | undefined;
}

export interface AssistTextPartLike extends AssistAnyPart {
  type: 'text' | 'reasoning';
}

export interface AssistStepSummaryPartLike extends AssistAnyPart {
  type: 'step_summary';
}

export interface AssistAttachmentPartLike extends AssistAnyPart {
  type: 'attachment';
}

export interface AssistToolCallPartLike extends AssistAnyPart {
  type: 'tool_call';
  toolCallId: string;
  toolName: string;
  input: JsonObject;
  status: string;
}

export interface AssistToolResultPartLike extends AssistAnyPart {
  type: 'tool_result';
  toolCallId: string;
  toolName: string;
  output?: JsonValue | undefined;
  isError: boolean;
}

export interface AssistNoticePartLike extends AssistAnyPart {
  type: 'notice';
  noticeType: string;
  details?: JsonObject | undefined;
}

export type AssistSourcePart =
  | AssistTextPartLike
  | AssistStepSummaryPartLike
  | AssistAttachmentPartLike
  | AssistToolCallPartLike
  | AssistToolResultPartLike
  | AssistNoticePartLike
  | AssistAnyPart;

const clip = (text: string): string => (text.length <= LABEL_CHAR_LIMIT ? text : `${text.slice(0, LABEL_CHAR_LIMIT - 1)}…`);
const baseName = (file: string): string => clip(file.split(/[\\/]/).findLast(Boolean) ?? '');

const PROGRAM = /^[\w./@+-]{1,60}$/;
const SUBCOMMAND = /^[a-z][a-z:-]{0,15}$/;
const SCRIPT_FILE = /^[\w./-]{1,60}\.(?:js|mjs|cjs|ts|mts|tsx|py|sh|rb|pl|sql)$/;
const FLAG = /^(?:-[A-Za-z]|--[a-z][a-z-]*)$/;
const SILENT = new Set(['cd', 'echo', 'printf', 'export', 'set', 'sleep', 'true', 'fi', 'done']);

const PLAIN_HEREDOC = /^([^#'"\\`$(<]*)<<[ \t]*(['"])(\w+)\2(?=[ \t\n;|&>])([^#'"\\`$(<\n]*)\n(?:[\s\S]*?\n)??\3(?:\n|$)/;
const QUOTED_OR_COMMENT = /\\[\s\S]|\$'(?:\\[\s\S]|[^'\\])*'|'[^']*'|"(?:\\[\s\S]|[^"\\])*"|(?<=^|[\s;|&(])#[^\n]*/g;

function commandWords(step: string): string[] {
  const [program, next, script] = step.replace(/\d?>.*$/s, '').trim().replace(/^(?:\w+=\S*\s+(?:§\s+)?)+/, '').split(/\s+/, 3);
  if (!program || program.startsWith('-') || !PROGRAM.test(program) || SILENT.has(program)) return [];
  const words = [baseName(program)];
  if (!next) return words;
  if (SCRIPT_FILE.test(next)) return [...words, baseName(next)];
  if (!SUBCOMMAND.test(next) && !FLAG.test(next)) return words;
  words.push(next);
  if (next === 'run' && script && SUBCOMMAND.test(script)) words.push(script);
  return words;
}

function commandStep(step: string): string {
  const target = step.match(/(?:^|[^\d&])>>?\s*([\w./-]{1,60})/)?.[1];
  const written = target && target !== '/dev/null' ? `> ${baseName(target)}` : '';
  return [...commandWords(step), written].filter(Boolean).join(' ');
}

function describeCommand(command: string) {
  const withoutBody = command.replace(PLAIN_HEREDOC, '$1$4\n');
  const [direct = ''] = withoutBody.split(/[$<>](?:\\\n)*\(|`/, 1);
  const readable = direct
    .replace(QUOTED_OR_COMMENT, (match) => (match.startsWith('#') || match === '\\\n' ? '' : ' § '))
    .replace(/\d?>&\d|&>/g, '');
  const bare = readable.replace(/(?:<<|['"\\])[\s\S]*$/, '');
  const parsed = bare.trim().split(/&&|\|\||[;|&\n]/).map((step) => commandStep(step.trim()));
  const steps = [...new Set(parsed.filter(Boolean))];
  const kept = steps.slice(0, COMMAND_STEP_LIMIT).join(', ');
  const label = clip(kept || 'shell command') + (steps.length > COMMAND_STEP_LIMIT ? ', …' : '');
  const chain = bare.trim();
  const lastShown = Boolean(kept) && label === kept && steps.at(-1) === parsed.at(-1);
  let coverage: ToolActivity['coverage'] = parsed.length > 1 ? 'every' : 'one';
  if (/[;|\n]/.test(chain)) coverage = lastShown ? 'last' : 'none';
  if (/(?<!&)&(?!&)|\|\|/.test(chain)) coverage = 'none';
  else if (direct !== withoutBody || bare !== readable) coverage = 'part';
  return { label, coverage };
}

function resultDetails(result: AssistSourcePart | undefined): JsonObject {
  if (!result || !isRecord(result.output)) return {};
  return isRecord(result.output.details) ? result.output.details : {};
}

function commandOutcome(callStatus: string | undefined, result: AssistSourcePart | undefined): string {
  const details = resultDetails(result);
  const asyncInfo = isRecord(details.async) ? details.async : {};
  const errorKind = result?.errorKind;
  if (
    callStatus === 'cancelled'
    || callStatus === 'denied'
    || errorKind === 'interrupted'
    || errorKind === 'timeout'
    || details.interrupted === true
    || details.killed === true
    || details.timedOut === true
    || details.timeout === true
    || asyncInfo.state === 'cancelled'
    || isString(details.signal)
  ) return 'stopped';
  if (asyncInfo.state === 'running' || details.status === 'running') return STARTED;
  const exit = Number.isInteger(details.exitCode)
    ? details.exitCode
    : Number.isInteger(details.exit)
      ? details.exit
      : null;
  if (exit !== null) return exit === 0 ? 'ok' : `failed, exit ${exit}`;
  if (callStatus === 'failed' || result?.isError === true) return 'failed';
  if (callStatus === 'completed' || (result && result.isError === false)) return 'finished';
  return 'unfinished';
}

function changedFiles(
  name: string,
  failed: boolean,
  unfinished: boolean,
  input: JsonObject,
  part: AssistSourcePart,
  result: AssistSourcePart | undefined,
): string[] {
  const files: string[] = [];
  const seen = new Set<string>();
  const pushFile = (filePath: string, deleted = false) => {
    const label = baseName(filePath) + (deleted ? ' (deleted)' : '');
    if (!seen.has(label)) {
      seen.add(label);
      files.push(label);
    }
  };
  const previewFiles = part.editPreview?.files ?? [];
  for (const file of previewFiles) {
    if (isString(file.path)) pushFile(file.path, file.op === 'delete');
  }
  const details = resultDetails(result);
  const detailFiles = Array.isArray(details.files) ? details.files : [];
  for (const diff of detailFiles) {
    if (!isRecord(diff) || !isString(diff.file)) continue;
    pushFile(diff.file, diff.status === 'deleted');
  }
  if (!files.length && isRecord(details.diff) && isString(details.diff.path)) {
    pushFile(details.diff.path, details.diff.status === 'deleted');
  }
  if (!files.length && !failed && !unfinished && (name === 'write' || name === 'edit') && isString(input.path)) {
    pushFile(input.path);
  }
  return files;
}

function readNestedCalls(details: JsonObject): Array<{ tool: string; status: JsonValue | undefined }> {
  const calls: Array<{ tool: string; status: JsonValue | undefined }> = [];
  for (const call of Array.isArray(details.toolCalls) ? details.toolCalls : []) {
    if (isRecord(call) && isString(call.tool)) calls.push({ tool: call.tool, status: call.status });
  }
  return calls;
}

function asyncNoticeOutcome(status: string | undefined): string {
  if (status === 'cancelled') return 'stopped';
  if (status === 'failed') return 'failed';
  return 'finished';
}

export function readBackgroundResults(parts: readonly AssistSourcePart[]): BackgroundResult[] {
  const results: BackgroundResult[] = [];
  for (const part of parts) {
    if (part.type !== 'notice' || part.noticeType !== 'async_job_result') continue;
    const jobs = Array.isArray(part.details?.jobs) ? part.details.jobs : [];
    for (const job of jobs) {
      if (!isRecord(job) || !isString(job.jobId) || job.status === 'running') continue;
      results.push({ jobID: job.jobId, outcome: asyncNoticeOutcome(isString(job.status) ? job.status : undefined) });
    }
  }
  return results;
}

function asyncJobId(details: JsonObject): string | undefined {
  const asyncInfo = isRecord(details.async) ? details.async : {};
  if (isString(asyncInfo.jobId)) return asyncInfo.jobId;
  if (isString(details.jobID)) return details.jobID;
  if (isString(details.jobId)) return details.jobId;
  if (isString(details.shellID)) return details.shellID;
  if (isString(details.sessionID)) return details.sessionID;
  return undefined;
}

export function readActivity(parts: readonly AssistSourcePart[]): ToolActivity[] {
  const resultsByCallId = new Map<string, AssistSourcePart>();
  for (const part of parts) {
    if (part.type === 'tool_result' && isString(part.toolCallId)) {
      resultsByCallId.set(part.toolCallId, part);
    }
  }

  const activity: ToolActivity[] = [];
  const pushTool = (name: string, failed: boolean) => activity.push({ kind: 'tool', label: clip(name), outcome: failed ? 'failed' : 'ok' });

  for (const part of parts) {
    if (part.type !== 'tool_call' || !isString(part.toolName)) continue;
    const name = part.toolName;
    const input = isRecord(part.input) ? part.input : {};
    const result = isString(part.toolCallId) ? resultsByCallId.get(part.toolCallId) : undefined;
    const details = resultDetails(result);
    const jobID = asyncJobId(details);
    const asyncInfo = isRecord(details.async) ? details.async : {};

    if ((name === 'bash' || name === 'shell') && isString(input.command)) {
      const entry: ToolActivity = {
        kind: 'command',
        ...describeCommand(input.command),
        outcome: commandOutcome(part.status, result),
      };
      if (jobID) entry.jobID = jobID;
      activity.push(entry);
      continue;
    }

    if ((name === 'task' || name === 'subagent') && (isString(input.description) || isString(input.task) || isString(input.agent))) {
      const description = isString(input.description)
        ? input.description
        : isString(input.task)
          ? input.task
          : String(input.agent);
      const entry: ToolActivity = {
        kind: 'command',
        label: clip(`subagent "${description}"`),
        outcome: commandOutcome(part.status, result),
      };
      if (jobID) entry.jobID = jobID;
      activity.push(entry);
      continue;
    }

    if (jobID && (part.status === 'running' || !result || details.status === 'running' || asyncInfo.state === 'running')) {
      activity.push({ kind: 'command', label: clip(`${name} job`), outcome: STARTED, jobID });
      continue;
    }
    const failed = part.status === 'failed'
      || part.status === 'denied'
      || part.status === 'cancelled'
      || result?.isError === true
      || details.error === true;
    const unfinished = !failed && part.status !== 'completed' && (!result || result.isError !== false);
    const files = changedFiles(name, failed, unfinished, input, part, result);
    for (const file of files) activity.push({ kind: 'file', label: file, outcome: 'ok' });
    const nestedCalls = readNestedCalls(details);
    for (const call of nestedCalls) pushTool(call.status === 'running' ? `${call.tool} (unfinished)` : call.tool, call.status === 'error' || call.status === 'failed');
    if (failed || unfinished || (!files.length && !nestedCalls.length)) {
      pushTool(unfinished ? `${name} (unfinished)` : name, failed);
    }
  }
  return activity;
}

const EXIT_ZERO = { one: 'ok', every: 'ok', last: 'last step ok', none: 'result unknown', part: 'whole script exit 0, not all steps shown' };

function shownOutcome({ outcome, coverage = 'one' }: ToolActivity): string {
  if (outcome === 'ok') return EXIT_ZERO[coverage];
  return coverage !== 'one' && outcome.startsWith('failed') ? `a step ${outcome}` : outcome;
}

function fit(items: string[], limit: number): string {
  const kept: string[] = [];
  let length = 0;
  for (const item of items) {
    length += item.length + SEPARATOR.length;
    if ((kept.length || limit < 0) && length > limit) break;
    kept.push(item);
  }
  const hidden = items.length - kept.length;
  return [...kept, ...(hidden ? [`+${hidden} more`] : [])].join(SEPARATOR);
}

export function renderActivity(activity: readonly ToolActivity[], charBudget = Infinity): string {
  if (!activity.length) return 'none';
  const files = new Set<string>();
  const commands = new Set<string>();
  const tools = new Map<string, { count: number; failed: number }>();
  for (const entry of activity.toReversed()) {
    const { kind, label, outcome } = entry;
    if (kind === 'file') files.add(label);
    else if (kind === 'command') {
      commands.add(`${label} (${shownOutcome(entry)})`);
    } else {
      const seen = tools.get(label) ?? { count: 0, failed: 0 };
      tools.set(label, { count: seen.count + 1, failed: seen.failed + (outcome === 'failed' ? 1 : 0) });
    }
  }
  const toolEntries = [...tools].sort(([, a], [, b]) => Number(b.failed > 0) - Number(a.failed > 0));
  const toolLabels = toolEntries.map(([label, { count, failed }]) => `${label} x${count}${failed ? ` (${failed} failed)` : ''}`);
  const render = (share: number) => [
    files.size ? `Files changed: ${fit([...files], FILES_CHAR_LIMIT * share)}` : '',
    commands.size ? `Ran, newest first: ${fit([...commands], COMMANDS_CHAR_LIMIT * share)}` : '',
    tools.size ? `Tools: ${fit(toolLabels, TOOLS_CHAR_LIMIT * share)}` : '',
  ].filter(Boolean).join('\n');
  return RECORD_SHARES.map(render).find((record) => record.length <= charBudget) ?? render(-1);
}
