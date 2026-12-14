import { dirname, isAbsolute } from 'node:path';
import { z } from 'zod';
import type { AgentSessionEvent } from '@oh-my-pi/pi-coding-agent/session/agent-session-events';
import type { SessionManager } from '@oh-my-pi/pi-coding-agent/session/session-manager';
import type { EditPreview, EditPreviewFile, JsonObject, JsonValue, Part, TodoPhase, TodoStatus } from '@ohpichamber/agent-contract';
import type { ProjectionInput } from '../projection/protocol.ts';

const PRIVATE_ROOTS_TYPE = 'ohpichamber.private-roots.v1';
const PrivateRootSchema = z.strictObject({ root: z.string().min(1).refine(isAbsolute), label: z.enum(['workspace', 'agent-directory', 'session-storage']) });
const PrivateRootsSchema = z.array(PrivateRootSchema);
export type PrivateRoot = z.infer<typeof PrivateRootSchema>;
const PrivateTextSchema = z.string();
const PRIVATE_PATH_DELIMITERS = ' \t\n\r"\'`=:,;()[]{}<>';
function startsPrivatePath(text: string, index: number, context = ''): boolean {
  const previous = index > 0 ? text[index - 1] : context.at(-1);
  return previous === undefined || PRIVATE_PATH_DELIMITERS.includes(previous)
    || (index >= 7 ? text.startsWith('file://', index - 7) : context.slice(index - 7) + text.slice(0, index) === 'file://');
}
function endsPrivatePath(text: string, index: number): boolean {
  return index === text.length || text[index] === '/' || PRIVATE_PATH_DELIMITERS.includes(text[index]!);
}

export function nativePrivateRootContext(manager: SessionManager): PrivateRoot[] {
  const roots = new Map<string, PrivateRoot>();
  for (const entry of manager.getEntries()) {
    if (entry.type !== 'custom' || entry.customType !== PRIVATE_ROOTS_TYPE) continue;
    for (const value of PrivateRootsSchema.parse(entry.data)) roots.set(value.root, value);
  }
  return [...roots.values()];
}

function storageRoots(manager: SessionManager): PrivateRoot[] {
  const file = manager.getSessionFile();
  if (!file) return [];
  const roots: PrivateRoot[] = [{ root: file, label: 'session-storage' }, { root: dirname(file), label: 'session-storage' }];
  const artifacts = manager.getArtifactsDir();
  if (artifacts !== null) roots.push({ root: artifacts, label: 'session-storage' });
  return roots;
}

/** Private scope context stays in the native tree, never a second transcript store. */
export async function rememberPrivateRoots(manager: SessionManager, scope: { cwd: string; agentDirectory: string }, inherited: readonly PrivateRoot[] = []): Promise<void> {
  const known = new Set(nativePrivateRootContext(manager).map((value) => value.root));
  const added = PrivateRootsSchema.parse([...inherited, { root: scope.cwd, label: 'workspace' }, { root: scope.agentDirectory, label: 'agent-directory' }, ...storageRoots(manager)])
    .filter((value) => { if (known.has(value.root)) return false; known.add(value.root); return true; });
  if (added.length) await manager.appendEntriesAtomically(() => manager.appendCustomEntry(PRIVATE_ROOTS_TYPE, added));
}

type ToolStreamUpdate = Extract<AgentSessionEvent, { type: 'tool_stream_update' }>['update'];
const EditPreviewFileInputSchema = z.looseObject({
  path: z.string().min(1),
  diff: z.string().optional().catch(undefined),
  firstChangedLine: z.number().int().optional().catch(undefined),
  error: z.string().optional().catch(undefined),
  op: z.string().optional().catch(undefined),
  rename: z.string().optional().catch(undefined),
});
const EditPreviewUpdateSchema = z.looseObject({
  files: z.array(z.unknown()),
  streaming: z.boolean().optional().catch(undefined),
  generation: z.number().optional().catch(undefined),
});

export type NativeTodoPhaseInput = {
  readonly name: string;
  readonly tasks: readonly { readonly content: string; readonly status: TodoStatus }[];
};

export class ProjectionSanitizer {
  private readonly privateRoots: PrivateRoot[];
  private readonly textSuffixes = new Map<string, { suffix: string; context: string }>();

  constructor(manager: SessionManager, privateRoots: readonly PrivateRoot[]) {
    const roots = new Map(nativePrivateRootContext(manager).map((value) => [value.root, value]));
    for (const value of storageRoots(manager)) roots.set(value.root, value);
    for (const value of privateRoots) roots.set(value.root, value);
    const cwd = manager.getHeader()?.cwd;
    if (cwd) roots.set(cwd, { root: cwd, label: 'workspace' });
    this.privateRoots = [...roots.values()].sort((left, right) => right.root.length - left.root.length);
  }

  clearDeltas(): void {
    this.textSuffixes.clear();
  }

  finishDelta(partId: string): void {
    this.textSuffixes.delete(partId);
  }

  publicText(text: string, context = ''): string {
    for (const { root, label } of this.privateRoots) {
      let next = '';
      let copied = 0;
      for (let index = text.indexOf(root); index >= 0; index = text.indexOf(root, index + root.length)) {
        if (!startsPrivatePath(text, index, context) || (!root.endsWith('/') && !endsPrivatePath(text, index + root.length))) continue;
        next += text.slice(copied, index) + `[${label}]`;
        copied = index + root.length;
      }
      if (copied) text = next + text.slice(copied);
    }
    return text;
  }

  private publicJson(value: JsonValue): JsonValue {
    if (Array.isArray(value)) {
      let next: JsonValue[] | undefined;
      for (let index = 0; index < value.length; index++) {
        const item = this.publicJson(value[index]!);
        if (item !== value[index]) { next ??= value.slice(); next[index] = item; }
      }
      return next ?? value;
    }
    if (value instanceof Object) return this.publicJsonObject(value);
    const text = PrivateTextSchema.safeParse(value);
    return text.success ? this.publicText(text.data) : value;
  }

  publicJsonObject(value: JsonObject): JsonObject {
    let next: JsonObject | undefined;
    for (const key of Object.keys(value)) {
      const publicKey = this.publicText(key);
      const item = this.publicJson(value[key]!);
      if (publicKey !== key || item !== value[key]) {
        next ??= { ...value };
        if (publicKey !== key) delete next[key];
        next[publicKey] = item;
      }
    }
    return next ?? value;
  }

  parseEditPreview(update: ToolStreamUpdate): EditPreview | undefined {
    const parsedUpdate = EditPreviewUpdateSchema.safeParse(update);
    if (!parsedUpdate.success) return undefined;
    const files: EditPreviewFile[] = [];
    for (const item of parsedUpdate.data.files) {
      const parsedFile = EditPreviewFileInputSchema.safeParse(item);
      if (!parsedFile.success) continue;
      const file: EditPreviewFile = { path: this.publicText(parsedFile.data.path) };
      if (parsedFile.data.diff !== undefined) file.diff = this.publicText(parsedFile.data.diff);
      if (parsedFile.data.firstChangedLine !== undefined) file.firstChangedLine = parsedFile.data.firstChangedLine;
      if (parsedFile.data.error !== undefined) file.error = this.publicText(parsedFile.data.error);
      if (parsedFile.data.op !== undefined) file.op = this.publicText(parsedFile.data.op);
      if (parsedFile.data.rename !== undefined) file.rename = this.publicText(parsedFile.data.rename);
      files.push(file);
    }
    if (files.length === 0) return undefined;
    const result: EditPreview = { files };
    if (parsedUpdate.data.streaming !== undefined) result.streaming = parsedUpdate.data.streaming;
    if (parsedUpdate.data.generation !== undefined) result.generation = parsedUpdate.data.generation;
    return result;
  }

  publicPart(part: Part): void {
    switch (part.type) {
      case 'text': case 'reasoning':
        part.content = this.publicText(part.content);
        if (part.type === 'text' && part.sessionMentions) for (const mention of part.sessionMentions) {
          if (mention.kind === 'session') mention.title = this.publicText(mention.title);
          else { mention.sessionTitle = this.publicText(mention.sessionTitle); mention.excerpt = this.publicText(mention.excerpt); }
        }
        if (part.type === 'text' && part.metadata !== undefined) part.metadata = this.publicJsonObject(part.metadata);
        if (part.type === 'reasoning' && part.signature !== undefined) part.signature = this.publicText(part.signature);
        break;
      case 'tool_call':
        part.toolCallId = this.publicText(part.toolCallId);
        part.toolName = this.publicText(part.toolName);
        part.input = this.publicJsonObject(part.input);
        if (part.editPreview !== undefined) {
          for (const file of part.editPreview.files) {
            file.path = this.publicText(file.path);
            if (file.diff) file.diff = this.publicText(file.diff);
            if (file.error) file.error = this.publicText(file.error);
            if (file.op) file.op = this.publicText(file.op);
            if (file.rename) file.rename = this.publicText(file.rename);
          }
        }
        break;
      case 'tool_result':
        part.toolCallId = this.publicText(part.toolCallId);
        part.toolName = this.publicText(part.toolName);
        if (part.output !== undefined) part.output = this.publicJson(part.output);
        if (part.error !== undefined) part.error = this.publicText(part.error);
        break;
      case 'attachment': part.name = this.publicText(part.name); part.mediaType = this.publicText(part.mediaType); break;
      case 'step_summary': part.title = this.publicText(part.title); break;
      case 'notice':
        if (part.title !== undefined) part.title = this.publicText(part.title);
        if (part.message !== undefined) part.message = this.publicText(part.message);
        if (part.details !== undefined) {
          part.details = this.publicJson(part.details as unknown as JsonValue) as unknown as typeof part.details;
        }
        break;
    }
  }

  publicEvents(inputs: ProjectionInput[]): ProjectionInput[] {
    for (const { event } of inputs) {
      switch (event.type) {
        case 'part.started': case 'part.updated': case 'part.completed': this.publicPart(event.part); break;
        case 'tool.started': event.toolCallId = this.publicText(event.toolCallId); event.toolName = this.publicText(event.toolName); event.input = this.publicJsonObject(event.input); break;
        case 'tool.completed':
          event.toolCallId = this.publicText(event.toolCallId);
          if (event.output !== undefined) event.output = this.publicJson(event.output);
          if (event.error !== undefined) event.error = this.publicText(event.error);
          break;
        case 'run.failed': event.error = this.publicText(event.error); break;
        case 'message.created': case 'message.updated':
          if (event.providerId !== undefined) event.providerId = this.publicText(event.providerId);
          if (event.modelId !== undefined) event.modelId = this.publicText(event.modelId);
          break;
        case 'session.updated':
          if (event.todos !== undefined) event.todos = this.sanitizeTodoPhases(event.todos);
          break;
        case 'session.compacted':
          if (event.summary !== undefined) event.summary = this.publicText(event.summary);
          if (event.warning !== undefined) event.warning = this.publicText(event.warning);
          break;
        // Text deltas already carry bounded stream context; never reinterpret a chunk as a new path.
        default: break;
      }
    }
    return inputs;
  }

  publicDelta(id: string, delta: string): string {
    const pending = this.textSuffixes.get(id);
    const context = pending?.context ?? '';
    const text = (pending?.suffix ?? '') + delta;
    let length = 0;
    for (const { root } of this.privateRoots) {
      for (let count = Math.min(root.length, text.length); count > length; count--) {
        if (text.endsWith(root.slice(0, count)) && startsPrivatePath(text, text.length - count, context)) { length = count; break; }
      }
    }
    const emitted = length ? text.slice(0, -length) : text;
    const preceding = emitted.length >= 7 ? emitted.slice(-7) : context.slice(-(7 - emitted.length)) + emitted;
    this.textSuffixes.set(id, { suffix: length ? text.slice(-length) : '', context: preceding });
    return this.publicText(emitted, context);
  }

  sanitizeTodoPhases(phases: readonly NativeTodoPhaseInput[]): TodoPhase[] {
    return phases.map((phase) => ({
      name: this.publicText(phase.name),
      tasks: phase.tasks.map((task) => ({
        content: this.publicText(task.content),
        status: task.status,
      })),
    }));
  }
}
