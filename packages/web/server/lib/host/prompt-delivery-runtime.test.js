import { describe, expect, it, vi } from 'vitest';
import { PromptRequestSchema } from '@ohpichamber/agent-contract';
import { assertRootPromptAdmission } from '../message-queue/prompt-admission.js';
import { createHostPromptDeliveryRuntime } from './prompt-delivery-runtime.js';

describe('createHostPromptDeliveryRuntime', () => {
  const scope = {
    sessionId: 'ses_1',
    rootSessionId: 'ses_1',
    projectId: 'proj_1',
    workspaceId: 'ws_1',
    cwd: '/repo',
  };

  const setup = (overrides = {}) => {
    const resolveSessionScope = vi.fn(async (sessionId) => (sessionId === 'ses_1' ? scope : null));
    const resolvePendingForSession = vi.fn(async () => ({ text: '', signature: '' }));
    const markUserMessageSent = vi.fn();
    const scheduledTasksRuntime = {
      recordExecutionStarted: vi.fn(),
      recordExecutionCompleted: vi.fn(),
    };

    const runtime = createHostPromptDeliveryRuntime({
      resolveSessionScope,
      sessionKnowledgeRuntime: { resolvePendingForSession },
      sessionRuntime: { markUserMessageSent },
      scheduledTasksRuntime,
      ...overrides,
    });

    return {
      runtime,
      resolveSessionScope,
      resolvePendingForSession,
      markUserMessageSent,
    };
  };

  it('passes prompt model options through verbatim without rewriting them', async () => {
    // With Auto model routing deleted the Host no longer resolves a model at the
    // send boundary: whatever selection the caller resolved — already the
    // default model when nothing was chosen — is forwarded untouched.
    const { runtime } = setup();

    const request = PromptRequestSchema.parse({
      input: { text: 'implement complex feature', attachments: [], context: [] },
      options: {
        providerId: 'anthropic',
        modelId: 'claude-3-7-sonnet',
        agentId: null,
        variant: null,
        reasoningEffort: 'high',
      },
    });

    const captured = await runtime.capturePrompt(scope, request);

    expect(captured.options).toMatchObject({
      providerId: 'anthropic',
      modelId: 'claude-3-7-sonnet',
      agentId: null,
      reasoningEffort: 'high',
      variant: null,
    });

    // Enforces Host prompt admission cleanly
    expect(() => assertRootPromptAdmission(captured)).not.toThrow();
  });

  it('normalizes a captured Auto sentinel selection to no selection', async () => {
    // The retired Auto sentinel names no real provider: a stored or captured
    // `ohpichamber/auto` selection is normalized to none at the send boundary,
    // so downstream default-model resolution applies instead of routing nowhere.
    const { runtime } = setup();

    const request = PromptRequestSchema.parse({
      input: { text: 'implement complex feature', attachments: [], context: [] },
      options: {
        providerId: 'ohpichamber',
        modelId: 'auto',
        agentId: null,
        variant: 'fast',
        reasoningEffort: 'high',
      },
    });

    const captured = await runtime.capturePrompt(scope, request);

    expect(captured.options).toMatchObject({
      providerId: null,
      modelId: null,
      variant: null,
      reasoningEffort: null,
    });
  });

  it('leaves prompt options intact while enforcing null agentId admission', async () => {
    const { runtime } = setup();

    const request = PromptRequestSchema.parse({
      input: { text: 'simple question', attachments: [], context: [] },
      options: {
        providerId: 'openai',
        modelId: 'gpt-4o',
        agentId: null,
        variant: null,
        reasoningEffort: null,
      },
    });

    const captured = await runtime.capturePrompt(scope, request);

    expect(captured.options).toMatchObject({
      providerId: 'openai',
      modelId: 'gpt-4o',
      agentId: null,
      reasoningEffort: null,
      variant: null,
    });
    expect(() => assertRootPromptAdmission(captured)).not.toThrow();
  });
});
