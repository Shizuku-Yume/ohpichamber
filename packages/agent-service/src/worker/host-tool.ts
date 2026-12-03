import type { ExtensionFactory, ExtensionAPI } from '@oh-my-pi/pi-coding-agent/sdk';
import type { AgentSession } from '@oh-my-pi/pi-coding-agent/session/agent-session';
import { z } from 'zod';
import {
  JsonObjectSchema,
  ohpichamberToolDescription,
  resolveHostToolEnablement,
  HOST_TOOLS,
  HOST_TOOL_NAMES,
  hostToolDefinition,
  type JsonObject,
  type JsonValue,
  type HostToolName,
} from '@ohpichamber/agent-contract';
import { HostActionRequestSchema, type HostActionRequest } from '../host-action-protocol.ts';
import { UI_BLOCKS_GUIDANCE } from './ui-blocks-guidance.ts';
import { attachPlanSaveGuidance } from './knowledge-guidance.ts';

export type { HostToolName };
export { HOST_TOOL_NAMES };

const hostToolDescriptions: { -readonly [K in HostToolName]?: string } = {};
for (const tool of HOST_TOOLS) {
  hostToolDescriptions[tool.toolName] = tool.toolName === 'ohpichamber_render' ? `${tool.description}\n\n${UI_BLOCKS_GUIDANCE}` : tool.description;
}
// SAFETY: the loop above assigns every HOST_TOOLS row exactly once, and HostToolName is the union of those rows' toolName literals, so every key is present.
export const HOST_TOOL_DESCRIPTIONS = Object.freeze(hostToolDescriptions) as Record<HostToolName, string>;

const HostToolEnablementInputSchema = z.record(z.string(), z.boolean().optional().catch(undefined)).optional();
export type HostToolEnablementInput = z.infer<typeof HostToolEnablementInputSchema>;

export function normalizeHostToolEnablement(input?: HostToolEnablementInput) {
  const parsed = HostToolEnablementInputSchema.safeParse(input);
  const record = parsed.success ? parsed.data : undefined;
  const defaults = resolveHostToolEnablement(undefined);
  const result: Record<HostToolName, boolean> & { agentScriptWaitsEnabled: boolean } = {
    ...defaults,
    agentScriptWaitsEnabled: false,
  };
  if (!record) return result;
  for (const name of HOST_TOOL_NAMES) {
    if (record[name] !== undefined) result[name] = record[name];
  }
  if (record.agentScriptWaitsEnabled !== undefined) result.agentScriptWaitsEnabled = record.agentScriptWaitsEnabled;
  return result;
}

export interface HostToolScope { sessionId: string; rootSessionId: string; workspaceId: string }
export interface HostToolInvocation extends HostToolScope { request: HostActionRequest; signal: AbortSignal }

function envelopeFor(toolName: HostActionRequest['toolName'], action: string, value: JsonValue): JsonObject | null {
  if (toolName === 'ohpichamber_render' || toolName === 'ohpichamber_secret' || toolName === 'ohpichamber_usage') {
    const data = JsonObjectSchema.safeParse(value);
    if (!data.success) return null;
    const answer = JsonObjectSchema.safeParse(data.data.answer);
    return {
      ok: true, schemaVersion: 1, action,
      ohpichamber: { schemaVersion: 1, ok: true, action, ...(answer.success ? { answer: answer.data } : {}), data: data.data },
    };
  }
  if (toolName === 'ohpichamber_workflow' && action === 'workflow.run') {
    const data = JsonObjectSchema.safeParse(value);
    if (!data.success) return null;
    const runId = typeof data.data.runId === 'string' ? data.data.runId : undefined;
    if (!runId) return null;
    return {
      ok: true,
      action: 'workflow.run',
      data: { ...data.data, runId },
    };
  }
  return null;
}

export interface HostToolController {
  readonly isEnabled: (tool: HostToolName) => boolean;
  readonly toggle: (tool: HostToolName, enabled: boolean) => Promise<void>;
  readonly configure: (tools: Partial<Record<HostToolName, boolean>> & { agentScriptWaitsEnabled?: boolean }) => Promise<void>;
  readonly bindSession: (session: AgentSession) => void;
  readonly rekey: (sessionId: string) => void;
  readonly extension: ExtensionFactory;
}

export function createHostToolController({
  scope,
  invoke,
  initialEnablement,
  approveSecretRun,
  scriptWaitsEnabled,
}: {
  scope: HostToolScope;
  invoke: (request: HostToolInvocation) => Promise<JsonValue>;
  initialEnablement?: (Partial<Record<HostToolName, boolean>> & { agentScriptWaitsEnabled?: boolean }) | ((tool: HostToolName) => boolean);
  approveSecretRun?: (toolCallId: string, command: JsonObject, signal: AbortSignal) => Promise<void>;
  scriptWaitsEnabled?: boolean;
}): HostToolController {
  const captured: HostToolScope = { ...scope };
  const defaults = resolveHostToolEnablement(undefined);
  const enablement: Record<HostToolName, boolean> = { ...defaults };
  let scriptWaits = scriptWaitsEnabled === true;
  if (typeof initialEnablement === 'function') {
    for (const name of HOST_TOOL_NAMES) enablement[name] = initialEnablement(name);
  } else if (initialEnablement) {
    for (const name of HOST_TOOL_NAMES) {
      if (typeof initialEnablement[name] === 'boolean') enablement[name] = initialEnablement[name]!;
    }
    if (scriptWaitsEnabled === undefined && initialEnablement.agentScriptWaitsEnabled === true) scriptWaits = true;
  }

  let registeredApi: ExtensionAPI | undefined;
  let boundSession: AgentSession | undefined;
  const registeredWithApi = new Set<HostToolName>();

  const registerSingleTool = (api: ExtensionAPI, toolName: HostToolName) => {
    const parameters = api.typebox.Type.Object({
      action: api.typebox.Type.String({ description: 'The action to invoke, for example "pr.watch" or "session.list"' }),
      input: api.typebox.Type.Record(api.typebox.Type.String(), api.typebox.Type.Unknown(), { description: 'Action-specific parameters object, e.g. {"url":"..."}' }),
    });
    api.registerTool<typeof parameters>({
      name: toolName,
      label: toolName,
      description: toolName === 'ohpichamber'
        ? ohpichamberToolDescription({ scriptWaits })
        : HOST_TOOL_DESCRIPTIONS[toolName],
      parameters,
      approval: toolName === 'ohpichamber_secret' ? { tier: 'exec', policy: 'allow', reason: 'Secret commands require a separate exact-command Bash receipt at execution' } : 'exec',
      loadMode: 'essential',
      async execute(toolCallId, params, signal) {
        const cancellation = signal ?? new AbortController().signal;
        cancellation.throwIfAborted();
        const input = JsonObjectSchema.safeParse(params);
        if (!input.success) {
          throw new Error('Host tool parameters must be an object with "action" and "input", e.g. {"action":"...","input":{}}');
        }
        const action = z.string().min(1).safeParse(input.data.action);
        if (!action.success) {
          throw new Error('Host tool parameters require a non-empty "action" string, e.g. {"action":"...","input":{}}');
        }
        const toolInput = JsonObjectSchema.safeParse(input.data.input);
        if (!toolInput.success) {
          throw new Error(`Host tool action "${action.data}" requires an "input" object containing its parameters, e.g. {"action":"${action.data}","input":{...}}`);
        }
        const parsed = HostActionRequestSchema.parse({
          sessionId: captured.sessionId,
          toolName,
          action: action.data,
          input: toolInput.data,
          ...((toolName === 'ohpichamber_render' || toolName === 'ohpichamber_secret') && toolCallId ? { toolCallId } : {}),
        });
        if (parsed.toolName === 'ohpichamber_secret' && parsed.action === 'secret.run') {
          const command = z.object({
            program: z.string().trim().min(1).refine(value => !value.includes('\0')),
            args: z.array(z.string().refine(value => !value.includes('\0'))).max(64).default([]),
          }).parse(parsed.input);
          if (!approveSecretRun) throw new Error('Secret command approval is unavailable');
          const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
          await approveSecretRun(toolCallId, { command: [command.program, ...command.args].map(quote).join(' ') }, cancellation);
          cancellation.throwIfAborted();
        }
        const value = await invoke({ ...captured, request: parsed, signal: cancellation });
        cancellation.throwIfAborted();
        const envelope = envelopeFor(toolName, parsed.action, value);
        return { content: [{ type: 'text', text: JSON.stringify(envelope ?? value) }], details: envelope ?? value };
      },
    });
    registeredWithApi.add(toolName);
  };

  const extension: ExtensionFactory = (api: ExtensionAPI) => {
    registeredApi = api;
    for (const toolName of HOST_TOOL_NAMES) {
      if (enablement[toolName]) {
        registerSingleTool(api, toolName);
      }
    }
    api.on?.('context', (event) => {
      if (!enablement.ohpichamber_knowledge) return undefined;
      const messages = attachPlanSaveGuidance(event.messages);
      return messages ? { messages } : undefined;
    });
  };

  const toggle = async (tool: HostToolName, enabled: boolean): Promise<void> => {
    enablement[tool] = enabled;
    if (enabled && registeredApi && !registeredWithApi.has(tool)) {
      registerSingleTool(registeredApi, tool);
    }
    if (boundSession) {
      const currentEnabled = typeof boundSession.getEnabledToolNames === 'function'
        ? boundSession.getEnabledToolNames()
        : boundSession.getActiveToolNames();
      const currentMounted = typeof boundSession.getMountedToolCommandNames === 'function'
        ? boundSession.getMountedToolCommandNames()
        : [];
      const nextEnabled = enabled
        ? (currentEnabled.includes(tool) ? currentEnabled : [...currentEnabled, tool])
        : currentEnabled.filter(name => name !== tool);
      const nextMounted = currentMounted.filter(name => name !== tool);
      if (typeof boundSession.setActiveToolPresentation === 'function') {
        await boundSession.setActiveToolPresentation(nextEnabled, nextMounted);
      } else {
        await boundSession.setActiveToolsByName(nextEnabled);
      }
    }
  };

  const configure = async (tools: Partial<Record<HostToolName, boolean>> & { agentScriptWaitsEnabled?: boolean }): Promise<void> => {
    if (tools.agentScriptWaitsEnabled !== undefined) scriptWaits = tools.agentScriptWaitsEnabled;
    for (const [key, value] of Object.entries(tools)) {
      if (typeof value === 'boolean' && hostToolDefinition(key) !== undefined) {
        await toggle(key as HostToolName, value);
      }
    }
  };

  return {
    isEnabled: (tool: HostToolName) => enablement[tool] === true,
    toggle,
    configure,
    bindSession: (session: AgentSession) => { boundSession = session; },
    rekey: sessionId => { captured.sessionId = sessionId; captured.rootSessionId = sessionId; },
    extension,
  };
}

export function createHostToolExtension(options: {
  scope: HostToolScope;
  invoke: (request: HostToolInvocation) => Promise<JsonValue>;
  initialEnablement?: (Partial<Record<HostToolName, boolean>> & { agentScriptWaitsEnabled?: boolean }) | ((tool: HostToolName) => boolean);
}): ExtensionFactory {
  return createHostToolController(options).extension;
}
