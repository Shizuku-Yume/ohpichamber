import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getExtensionUISelectOptionLabel, type ExtensionTheme, type ExtensionContext } from '@oh-my-pi/pi-coding-agent/extensibility/extensions';
import type { ClientBridgePermissionOption, ClientBridgePermissionToolCall } from '@oh-my-pi/pi-coding-agent/session/client-bridge';
import type {
  ExtensionApprovalAnswer,
  ExtensionApprovalPrompt,
  ExtensionAskDialogOption,
  ExtensionAskDialogQuestion,
  ExtensionAskDialogResult,
  ExtensionAskDialogResultItem,
  ExtensionFormDialogResult,
  ExtensionUIDialogOptions,
  ExtensionUIContext,
  ExtensionUISelectItem,
  ToolApprovalRequestedEvent,
  ToolCallEvent,
} from '@oh-my-pi/pi-coding-agent/sdk';
import { ensureTheme } from '@oh-my-pi/pi-coding-agent/ui/theme/service';
import type { Theme } from '@oh-my-pi/pi-tui/theme/contract';
import { currentTheme } from '@oh-my-pi/pi-tui/theme/runtime';
import { bold, inverse, strikethrough, underline } from '@oh-my-pi/pi-tui/theme/theme';
import { JsonObjectSchema, PlanReviewSchema, PlanReviewResponseSchema, type PlanReview, type PlanReviewResponse } from '@ohpichamber/agent-contract';
import type { JsonObject, JsonValue } from '@ohpichamber/agent-contract';
import type { WorkerInteraction as WorkerInteractionMessage } from '../protocol.ts';
import { approvalInputSummary, oneLineApprovalText } from '../interaction/approval-summary.ts';
import { NativeFormDialog } from './form-dialog.ts';
import { ProjectionError } from '../projection/journal.ts';

type ApprovalDecision = 'approve' | 'approve-always' | 'reject';
type PendingApproval = { settle: (decision?: ApprovalDecision) => boolean };
type ApprovalCard = Extract<WorkerInteractionMessage, { kind: 'approval' }>;
type ApprovalContext = Pick<ExtensionContext, 'resolveToolApproval' | 'getPendingToolApprovals'>;
export type NativePermissionChoice = 'once' | 'always' | 'reject';
const ToolCallId = z.string().refine(id => id.trim().length > 0);
type PendingQuestion = { questions: ExtensionAskDialogQuestion[]; resolve: (result: ExtensionAskDialogResult | undefined) => void };

export interface WorkerInteractionCallbacks {
  request: (interaction: WorkerInteractionMessage) => void;
  currentTurn: () => string | undefined;
  /** Resolves an in-flight tool call to the subagent run that owns it. */
  subagentForToolCall?: (toolCallId: string) => { subagentId: string; childSessionId?: string } | undefined;
}

function actionType(toolName: string): 'bash_command' | 'file_write' | 'network_request' | 'custom_tool' {
  if (toolName === 'bash' || toolName === 'shell') return 'bash_command';
  if (toolName === 'edit' || toolName === 'write') return 'file_write';
  if (toolName === 'fetch' || toolName === 'http') return 'network_request';
  return 'custom_tool';
}
const NativeAnswerSchema = z.strictObject({
  results: z.array(z.strictObject({ id: z.string(), selectedOptions: z.array(z.string()), customInput: z.string().optional(), note: z.string().optional() })),
});

function toExtensionTheme(base: Theme): ExtensionTheme {
  return {
    get name() { return base.name; },
    get dark() { return base.dark; },
    get depth() { return base.depth; },
    get symbols() { return base.symbols; },
    style: (tokens, text) => base.style(tokens, text),
    fg: (color, text) => base.fg(color, text),
    fgResolved: (color, text) => base.fgResolved(color, text),
    bg: (color, text) => base.bg(color, text),
    palette: (slot, text) => base.palette(slot, text),
    has: color => base.has(color),
    fgSgr: color => base.fgSgr(color),
    hex: color => base.hex(color),
    bold,
    italic: text => base.style('em', text),
    underline,
    strikethrough,
    inverse,
  };
}

/** Bridges native Promise-based UI calls to JSON IPC while retaining native handles in the worker. */
export class WorkerInteraction {
  private readonly observed = new Map<string, ToolApprovalRequestedEvent>();
  private readonly inputs = new Map<string, { toolName: string; input: JsonObject } | null>();
  private readonly approvalHandles = new Map<string, PendingApproval>();
  private readonly pendingByCall = new Map<string, string>();
  private readonly brokerDialogs = new Set<Promise<void>>();
  private readonly questionHandles = new Map<string, PendingQuestion>();
  private readonly formHandles = new Map<string, { form: NativeFormDialog; resolve: (result: ExtensionFormDialogResult | undefined) => void; options?: ExtensionUIDialogOptions }>();
  private readonly planHandles = new Map<string, (response: PlanReviewResponse | undefined) => void>();
  private closed = false;

  constructor(private readonly callbacks: WorkerInteractionCallbacks) {
    ensureTheme();
  }

  observeToolCall(event: ToolCallEvent): void {
    const { toolCallId, toolName } = event;
    if (this.closed || !ToolCallId.safeParse(toolCallId).success) return;
    if (this.inputs.has(toolCallId) || this.pendingByCall.has(toolCallId)) {
      this.invalidateCall(toolCallId);
      return;
    }
    this.inputs.set(toolCallId, { toolName, input: JsonObjectSchema.parse(JSON.parse(JSON.stringify(event.input))) });
  }

  observeApproval(event: ToolApprovalRequestedEvent, ctx?: ApprovalContext): void {
    const { toolCallId, toolName, approvalId, signal } = event;
    if (this.closed || signal?.aborted || !ToolCallId.safeParse(toolCallId).success) return;
    const captured = this.inputs.get(toolCallId);
    if (this.observed.has(toolCallId) || captured === null || (captured && captured.toolName !== toolName)) {
      this.invalidateCall(toolCallId);
      return;
    }
    this.observed.set(toolCallId, event);
    if (!ctx || !event.answerable) return;
    if (!captured || !approvalId || event.safetyChecks) {
      this.invalidateCall(toolCallId);
      return;
    }
    const isCurrent = () => {
      const matches = ctx.getPendingToolApprovals().filter(open => open.toolCallId === toolCallId);
      const open = matches[0];
      return matches.length === 1 && open?.approvalId === approvalId && open.sessionId === event.sessionId
        && open.toolName === toolName && open.answerable && !open.safetyChecks && !open.signal?.aborted;
    };
    if (!isCurrent()) {
      this.invalidateCall(toolCallId);
      return;
    }
    this.inputs.set(toolCallId, null);
    const card = this.approvalCard(toolCallId, toolName, captured.input, event.reason ?? event.prompt.compact, ['Approve', 'Reject']);
    const dialog = Promise.withResolvers<void>();
    this.brokerDialogs.add(dialog.promise);
    const release = () => { this.brokerDialogs.delete(dialog.promise); dialog.resolve(); };
    try {
      this.offerApproval(card, decision => {
        try {
          if (decision && !isCurrent()) return false;
          return ctx.resolveToolApproval(approvalId, decision === 'approve' || decision === 'approve-always' ? 'once' : 'deny');
        } finally { release(); }
      }, signal);
    } catch (error) {
      release();
      throw error;
    }
  }

  private invalidateCall(toolCallId: string): void {
    this.forgetToolCall(toolCallId);
    this.inputs.set(toolCallId, null);
  }

  forgetToolCall(toolCallId: string): void {
    this.inputs.delete(toolCallId);
    this.observed.delete(toolCallId);
    const pending = this.pendingByCall.get(toolCallId);
    if (pending) this.approvalHandles.get(pending)?.settle();
  }

  async approveSecretCommand(toolCallId: string, command: JsonObject, signal?: AbortSignal): Promise<boolean> {
    if (this.closed || signal?.aborted || this.inputs.get(toolCallId) === null) return false;
    const choice = await this.requestApproval(
      toolCallId, 'bash', command,
      'Approve this exact command before supplying secrets', ['Approve', 'Reject'], signal,
    );
    return choice === 'Approve';
  }

  readonly ui: ExtensionUIContext = {
    approve: (prompt, dialogOptions) => this.handleApprove(prompt, dialogOptions),
    select: (title, options, dialogOptions) => this.select(title, options, dialogOptions),
    confirm: async (title, message, options) => {
      const result = await this.askDialog([{ id: 'confirm', question: `${title}\n${message}`, options: [{ label: 'Yes' }, { label: 'No' }] }], options);
      return result?.kind === 'submit' && result.results[0]?.selectedOptions.includes('Yes') === true;
    },
    input: async (title, _placeholder, options) => {
      const result = await this.askDialog([{ id: 'input', question: title, options: [] }], options);
      return result?.kind === 'submit' ? result.results[0]?.customInput : undefined;
    },
    askDialog: (questions, dialogOptions) => this.askDialog(questions, dialogOptions),
    formDialog: (html, dialogOptions) => this.formDialog(html, dialogOptions),
    notify: () => { },
    onTerminalInput: () => () => { },
    setStatus: () => { },
    setWorkingMessage: () => { },
    setWidget: () => { },
    setFooter: () => { },
    setHeader: () => { },
    setTitle: () => { },
    custom: async () => { throw new Error('Custom interactive UI is unavailable in the Agent Service worker'); },
    setEditorText: () => { },
    pasteToEditor: () => { },
    getEditorText: () => '',
    editor: async () => { throw new Error('Terminal editor UI is unavailable in the Agent Service worker'); },
    addAutocompleteProvider: () => { },
    refreshTranscript: () => { },
    rerenderMessage: () => { },
    getLinkClicksAvailable: () => false,
    get theme(): ExtensionTheme { ensureTheme(); return toExtensionTheme(currentTheme()); },
    getAllThemes: async () => [],
    getTheme: async () => undefined,
    setTheme: async () => ({ success: false, error: 'Theme UI is unavailable in the Agent Service worker' }),
    getToolsExpanded: () => false,
    setToolsExpanded: () => { },
  };

  private takeApproval(toolCallId: string) {
    const observer = this.observed.get(toolCallId);
    if (!observer || !observer.answerable || observer.safetyChecks || observer.signal?.aborted || this.pendingByCall.has(toolCallId)) return;
    const captured = this.inputs.get(toolCallId);
    if (!captured || captured.toolName !== observer.toolName) return;
    this.observed.delete(toolCallId);
    this.inputs.delete(toolCallId);
    return { observer, input: captured.input };
  }

  private async handleApprove(prompt: ExtensionApprovalPrompt, dialogOptions?: ExtensionUIDialogOptions): Promise<ExtensionApprovalAnswer> {
    const signal = dialogOptions?.signal;
    if (this.closed || signal?.aborted) return 'deny';
    const optionId = dialogOptions && 'toolCallId' in dialogOptions ? dialogOptions.toolCallId : undefined;
    const promptId = 'toolCallId' in prompt ? prompt.toolCallId : undefined;
    if (optionId !== undefined && promptId !== undefined && optionId !== promptId) return 'deny';
    const id = ToolCallId.safeParse(optionId === undefined ? promptId : optionId);
    if (!id.success) {
      // OMP opens a signal-only dialog after notifying extensions; only the broker can answer it.
      if (optionId === undefined && promptId === undefined && signal && this.brokerDialogs.size > 0) {
        const aborted = Promise.withResolvers<void>();
        const onAbort = () => aborted.resolve();
        signal.addEventListener('abort', onAbort, { once: true });
        try { await Promise.race([aborted.promise, Promise.all(this.brokerDialogs)]); }
        finally { signal.removeEventListener('abort', onAbort); }
      }
      return 'deny';
    }
    const call = this.takeApproval(id.data);
    if (!call) return 'deny';
    const reason = call.observer.reason ?? prompt.compact ?? prompt.full;
    const choice = await this.requestApproval(id.data, call.observer.toolName, call.input, reason, ['Approve', 'Reject'], signal);
    return choice === 'Approve' ? 'once' : 'deny';
  }

  private async select(title: string, options: ExtensionUISelectItem[], dialogOptions?: ExtensionUIDialogOptions): Promise<string | undefined> {
    if (options.length === 0 || dialogOptions?.signal?.aborted || this.closed) return undefined;
    if (!dialogOptions?.approval) {
      const result = await this.askDialog([{
        id: 'select',
        question: title,
        options: options.map(option => option instanceof Object ? option : { label: option }),
      }], dialogOptions, {
        allowCustom: false,
        ...(dialogOptions?.initialIndex !== undefined ? { initialSelected: [getExtensionUISelectOptionLabel(options[dialogOptions.initialIndex] ?? options[0]!)] } : {}),
        ...(dialogOptions?.selectionMarker !== undefined ? { selectionMarker: dialogOptions.selectionMarker } : {}),
        ...(dialogOptions?.checkedIndices !== undefined ? { checkedIndices: [...dialogOptions.checkedIndices] } : {}),
        ...(dialogOptions?.markableCount !== undefined ? { markableCount: dialogOptions.markableCount } : {}),
      });
      return result?.kind === 'submit' ? result.results[0]?.selectedOptions[0] : undefined;
    }
    const id = ToolCallId.safeParse('toolCallId' in dialogOptions ? dialogOptions.toolCallId : undefined);
    if (!id.success) return undefined;
    const labels = options.map(getExtensionUISelectOptionLabel);
    const approve = labels.filter(label => label === 'Approve Once' || label === 'Approve');
    const reject = labels.filter(label => label === 'Deny' || label === 'Reject');
    if (approve.length !== 1 || reject.length !== 1) return undefined;
    const call = this.takeApproval(id.data);
    if (!call) return undefined;
    return this.requestApproval(id.data, call.observer.toolName, call.input, call.observer.reason ?? '', [approve[0]!, reject[0]!], dialogOptions.signal);
  }

  private approvalCard(toolCallId: string, toolName: string, input: JsonObject, reason: string, choices: [string, string]): ApprovalCard {
    const action = actionType(toolName);
    const subagent = this.callbacks.subagentForToolCall?.(toolCallId);
    return {
      kind: 'approval', approvalId: randomUUID(), toolCallId, toolName, actionType: action,
      commandSummary: approvalInputSummary(action, input),
      details: JsonObjectSchema.parse({ reason: oneLineApprovalText(reason), options: choices, input }),
      policyTarget: { toolName, pattern: JSON.stringify(input) }, turnId: this.callbacks.currentTurn() ?? 'turn-0', permissionRequest: true,
      ...(subagent === undefined ? {} : { subagentId: subagent.subagentId, ...(subagent.childSessionId === undefined ? {} : { childSessionId: subagent.childSessionId }) }),
    };
  }

  private offerApproval(card: ApprovalCard, answer: (decision?: ApprovalDecision) => boolean, signal?: AbortSignal): void {
    const { approvalId, toolCallId } = card;
    if (this.closed || signal?.aborted || !ToolCallId.safeParse(toolCallId).success || this.pendingByCall.has(toolCallId)) {
      if (this.pendingByCall.has(toolCallId)) this.invalidateCall(toolCallId);
      answer();
      return;
    }
    const settle = (decision?: ApprovalDecision) => {
      if (this.pendingByCall.get(toolCallId) !== approvalId) return false;
      this.pendingByCall.delete(toolCallId);
      this.approvalHandles.delete(approvalId);
      signal?.removeEventListener('abort', abort);
      const accepted = answer(decision);
      if (!decision || !accepted) this.callbacks.request({ kind: 'cancel', approvalId });
      return accepted;
    };
    const abort = () => { settle(); };
    this.pendingByCall.set(toolCallId, approvalId);
    this.approvalHandles.set(approvalId, { settle });
    signal?.addEventListener('abort', abort, { once: true });
    try { this.callbacks.request(card); }
    catch (error) {
      this.pendingByCall.delete(toolCallId);
      this.approvalHandles.delete(approvalId);
      signal?.removeEventListener('abort', abort);
      throw error;
    }
  }

  private async requestApproval(toolCallId: string, toolName: string, input: JsonObject, reason: string, choices: [string, string], signal?: AbortSignal): Promise<string | undefined> {
    const { promise, resolve } = Promise.withResolvers<string | undefined>();
    this.offerApproval(this.approvalCard(toolCallId, toolName, input, reason, choices), decision => {
      resolve(decision === 'approve' || decision === 'approve-always' ? choices[0] : decision === 'reject' ? choices[1] : undefined);
      return true;
    }, signal);
    return promise;
  }

  private approvalInput(toolCall: ClientBridgePermissionToolCall): JsonObject {
    const parsed = JsonObjectSchema.safeParse(JSON.parse(JSON.stringify(toolCall.rawInput ?? {})));
    return parsed.success ? parsed.data : {};
  }

  /** The native ACP permission gate's four-option prompt, surfaced as a canonical approval. */
  async requestPermission(
    toolCall: ClientBridgePermissionToolCall,
    options: ClientBridgePermissionOption[],
    sessionRuleKey: string | undefined,
    signal?: AbortSignal,
    steeringSignal?: AbortSignal,
  ): Promise<NativePermissionChoice | undefined> {
    const turnId = this.callbacks.currentTurn() ?? 'turn-0';
    if (this.closed || signal?.aborted || steeringSignal?.aborted) return undefined;
    if (!ToolCallId.safeParse(toolCall.toolCallId).success || (toolCall.status && toolCall.status !== 'pending')) return undefined;
    const observed = this.observed.get(toolCall.toolCallId);
    const captured = this.inputs.get(toolCall.toolCallId);
    if (captured === null || (captured && captured.toolName !== toolCall.toolName)
      || (observed && (observed.toolName !== toolCall.toolName || observed.answerable || observed.signal?.aborted))) return undefined;
    const approvalId = randomUUID();
    const input = this.approvalInput(toolCall);
    const action = actionType(toolCall.toolName);
    const names = options.map(option => option.name);
    const subagent = this.callbacks.subagentForToolCall?.(toolCall.toolCallId);
    const card: ApprovalCard = {
      kind: 'approval', approvalId, toolCallId: toolCall.toolCallId, toolName: toolCall.toolName, actionType: action,
      commandSummary: approvalInputSummary(action, input),
      details: JsonObjectSchema.parse({ options: names }),
      policyTarget: { toolName: toolCall.toolName, pattern: JSON.stringify(input) }, turnId, sessionRuleKey,
      permissionRequest: true,
      ...(subagent === undefined ? {} : { subagentId: subagent.subagentId, ...(subagent.childSessionId === undefined ? {} : { childSessionId: subagent.childSessionId }) }),
    };
    const { promise, resolve } = Promise.withResolvers<NativePermissionChoice | undefined>();
    this.offerApproval(card, decision => {
      resolve(decision === 'approve-always' ? 'always' : decision === 'approve' ? 'once' : decision);
      return true;
    }, signal && steeringSignal ? AbortSignal.any([signal, steeringSignal]) : signal ?? steeringSignal);
    return promise;
  }

  private async askDialog(questions: ExtensionAskDialogQuestion[], dialogOptions?: ExtensionUIDialogOptions, presentation?: JsonObject): Promise<ExtensionAskDialogResult | undefined> {
    if (this.closed || dialogOptions?.signal?.aborted || questions.length === 0) return undefined;
    const turnId = this.callbacks.currentTurn() ?? 'turn-0';
    const questionId = randomUUID();
    const safeQuestions = questions.map((question): ExtensionAskDialogQuestion => {
      const options = question.options.map((option): ExtensionAskDialogOption => {
        const safeOption: ExtensionAskDialogOption = { label: option.label };
        if (option.description !== undefined) safeOption.description = option.description;
        if (option.preview !== undefined) safeOption.preview = option.preview;
        return safeOption;
      });
      const safeQuestion: ExtensionAskDialogQuestion = {
        id: question.id,
        question: question.question,
        options,
      };
      if (question.header !== undefined) safeQuestion.header = question.header;
      if (question.multi !== undefined) safeQuestion.multi = question.multi;
      if (question.recommended !== undefined) safeQuestion.recommended = question.recommended;
      return safeQuestion;
    });
    const schema: JsonObject = JsonObjectSchema.parse({ type: 'omp.ask', questions: safeQuestions.map(question => ({ ...question, ...presentation })) });
    if (dialogOptions?.timeout !== undefined) schema.timeout = dialogOptions.timeout;
    const callId = dialogOptions && 'toolCallId' in dialogOptions && typeof dialogOptions.toolCallId === 'string'
      ? dialogOptions.toolCallId
      : undefined;
    const subagent = callId ? this.callbacks.subagentForToolCall?.(callId) : undefined;
    const { promise, resolve } = Promise.withResolvers<ExtensionAskDialogResult | undefined>();
    this.questionHandles.set(questionId, { questions, resolve });
    const abort = () => {
      if (!this.questionHandles.delete(questionId)) return;
      this.callbacks.request({ kind: 'cancel', questionId });
      resolve(undefined);
    };
    dialogOptions?.signal?.addEventListener('abort', abort, { once: true });
    try {
      this.callbacks.request({
        kind: 'question', questionId, turnId, prompt: questions.map(question => question.question).join('\n'),
        schema, timeout: dialogOptions?.timeout,
        ...(subagent === undefined ? {} : { subagentId: subagent.subagentId, ...(subagent.childSessionId === undefined ? {} : { childSessionId: subagent.childSessionId }) }),
      });
      return await promise;
    } finally {
      this.questionHandles.delete(questionId);
      dialogOptions?.signal?.removeEventListener('abort', abort);
    }
  }

  private async formDialog(html: string, options?: ExtensionUIDialogOptions): Promise<ExtensionFormDialogResult | undefined> {
    if (this.closed || options?.signal?.aborted) return undefined;
    const turnId = this.callbacks.currentTurn() ?? 'turn-0';
    const form = new NativeFormDialog(html, options?.timeout);
    const questionId = randomUUID();
    const { promise, resolve } = Promise.withResolvers<ExtensionFormDialogResult | undefined>();
    this.formHandles.set(questionId, { form, resolve, options });
    const abort = () => {
      if (!this.formHandles.delete(questionId)) return;
      options?.onAbandon?.(form.abandoned());
      this.callbacks.request({ kind: 'cancel', questionId });
      resolve(undefined);
    };
    options?.signal?.addEventListener('abort', abort, { once: true });
    const callId = options && 'toolCallId' in options && typeof options.toolCallId === 'string'
      ? options.toolCallId
      : undefined;
    const subagent = callId ? this.callbacks.subagentForToolCall?.(callId) : undefined;
    try {
      this.callbacks.request({
        kind: 'question', questionId, turnId, prompt: '', schema: form.schema, timeout: options?.timeout,
        ...(subagent === undefined ? {} : { subagentId: subagent.subagentId, ...(subagent.childSessionId === undefined ? {} : { childSessionId: subagent.childSessionId }) }),
      });
      if (options?.signal?.aborted) abort();
      return await promise;
    } finally {
      this.formHandles.delete(questionId);
      options?.signal?.removeEventListener('abort', abort);
    }
  }

  resolveApproval(approvalId: string, decision: ApprovalDecision): boolean {
    return this.approvalHandles.get(approvalId)?.settle(decision) ?? false;
  }

  requestPlanReview(review: PlanReview, resolved: (response: PlanReviewResponse | undefined) => void): void {
    const turnId = this.callbacks.currentTurn();
    if (this.closed || !turnId) throw new Error('Plan review requires an active worker turn');
    if (this.planHandles.size > 0) throw new Error('A plan is already awaiting review');
    const schema = PlanReviewSchema.parse(review);
    const questionId = randomUUID();
    this.planHandles.set(questionId, resolved);
    try {
      this.callbacks.request({ kind: 'question', questionId, turnId, prompt: schema.title, schema });
    } catch (error) {
      this.planHandles.delete(questionId);
      throw error;
    }
  }

  resolveQuestion(questionId: string, action: 'answer' | 'cancel' | 'update' | 'timeout', response?: JsonValue): boolean {
    const pendingForm = this.formHandles.get(questionId);
    if (pendingForm) {
      if (action === 'answer' || action === 'update') {
        if (!pendingForm.form.update(response, action === 'answer')) throw new ProjectionError(400, 'INVALID_REQUEST', pendingForm.form.validationError ?? 'Form response violates its native controls');
        if (action === 'update') { pendingForm.options?.onTimeoutReset?.(); return true; }
      }
      this.formHandles.delete(questionId);
      if (action === 'timeout') pendingForm.options?.onTimeout?.();
      pendingForm.resolve(action === 'cancel' ? undefined : pendingForm.form.result(action === 'timeout'));
      return true;
    }
    if (action === 'update' || action === 'timeout') return false;
    const plan = this.planHandles.get(questionId);
    if (plan) {
      const parsed = action === 'answer' ? PlanReviewResponseSchema.safeParse(response) : undefined;
      if (parsed && !parsed.success) return false;
      this.planHandles.delete(questionId);
      plan(parsed?.success ? parsed.data : undefined);
      return true;
    }
    const pending = this.questionHandles.get(questionId);
    if (!pending) return false;
    if (action === 'cancel') {
      this.questionHandles.delete(questionId);
      pending.resolve(undefined);
      return true;
    }
    const parsed = NativeAnswerSchema.safeParse(response);
    if (!parsed.success || parsed.data.results.length !== pending.questions.length) return false;
    for (const [index, item] of parsed.data.results.entries()) {
      const question = pending.questions[index];
      if (!question || item.id !== question.id) return false;
      const labels = question.options.map(option => option.label);
      if (item.selectedOptions.some(label => !labels.includes(label))) return false;
      if (new Set(item.selectedOptions).size !== item.selectedOptions.length) return false;
      if (item.customInput !== undefined && item.customInput.trim().length === 0) return false;
      if (!question.multi && item.selectedOptions.length + (item.customInput === undefined ? 0 : 1) !== 1) return false;
    }
    const results = parsed.data.results.map((item, index): ExtensionAskDialogResultItem => {
      const question = pending.questions[index]!;
      const result: ExtensionAskDialogResultItem = {
        id: item.id,
        question: question.question,
        options: question.options.map(option => option.label),
        multi: question.multi ?? false,
        selectedOptions: item.selectedOptions,
      };
      if (item.customInput !== undefined) result.customInput = item.customInput;
      if (item.note !== undefined) result.note = item.note;
      return result;
    });
    this.questionHandles.delete(questionId);
    pending.resolve({ kind: 'submit', results });
    return true;
  }

  cancelAll(): void {
    for (const pending of this.formHandles.values()) pending.resolve(undefined);
    this.formHandles.clear();
    for (const pending of this.approvalHandles.values()) pending.settle();
    for (const pending of this.questionHandles.values()) pending.resolve(undefined);
    for (const resolve of this.planHandles.values()) resolve(undefined);
    this.planHandles.clear();
    this.approvalHandles.clear();
    this.pendingByCall.clear();
    this.questionHandles.clear();
    this.observed.clear();
    this.inputs.clear();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.cancelAll();
  }
}
