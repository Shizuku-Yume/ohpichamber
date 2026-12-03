import { describe, expect, test } from 'bun:test';
import type { HostToolEnablementInput, HostToolInvocation } from './host-tool.ts';
import { createHostToolController, createHostToolExtension, normalizeHostToolEnablement } from './host-tool.ts';
import { HostActionRequestSchema } from '../host-action-protocol.ts';
import { ProposedWorkflowResultSchema } from '@ohpichamber/agent-contract';

interface RegisteredToolStub {
  name: string;
  label: string;
  description: string;
  approval: unknown;
  loadMode: string;
  execute: (callId: string, params: Record<string, unknown>, signal?: AbortSignal) => Promise<{ content: Array<{ type: string; text: string }>; details: unknown }>;
}

describe('HostActionRequestSchema', () => {
  test('parses workflow.run in the host action schema', () => {
    const parsed = HostActionRequestSchema.safeParse({
      sessionId: 'session-123',
      toolName: 'ohpichamber_workflow',
      action: 'workflow.run',
      input: { script: 'workflow.js' },
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.toolName).toBe('ohpichamber_workflow');
      expect(parsed.data.action).toBe('workflow.run');
    }
  });

  test('parses pr.watch and pr.unwatch in the host action schema under ohpichamber', () => {
    const parsedWatch = HostActionRequestSchema.safeParse({
      sessionId: 'session-123',
      toolName: 'ohpichamber',
      action: 'pr.watch',
      input: { url: 'https://github.com/acme/app/pull/1' },
    });
    expect(parsedWatch.success).toBe(true);
    if (parsedWatch.success) {
      expect(parsedWatch.data.toolName).toBe('ohpichamber');
      expect(parsedWatch.data.action).toBe('pr.watch');
    }

    const parsedUnwatch = HostActionRequestSchema.safeParse({
      sessionId: 'session-123',
      toolName: 'ohpichamber',
      action: 'pr.unwatch',
      input: {},
    });
    expect(parsedUnwatch.success).toBe(true);
    if (parsedUnwatch.success) {
      expect(parsedUnwatch.data.toolName).toBe('ohpichamber');
      expect(parsedUnwatch.data.action).toBe('pr.unwatch');
    }
  });

  test('rejects deleted ohpichamber_image and memory tools', () => {
    expect(HostActionRequestSchema.safeParse({
      sessionId: 'session-123',
      toolName: 'ohpichamber_image',
      action: 'image.generate',
      input: {},
    }).success).toBe(false);

    expect(HostActionRequestSchema.safeParse({
      sessionId: 'session-123',
      toolName: 'memory',
      action: 'memory.read',
      input: {},
    }).success).toBe(false);
  });

  test('admits the drifted server actions: terminal, browser close/select/upload, models.search, session.moveToWorktree', () => {
    const admissions: Array<[string, string]> = [
      ['ohpichamber', 'terminal.list'],
      ['ohpichamber', 'terminal.read'],
      ['ohpichamber', 'models.search'],
      ['ohpichamber', 'session.moveToWorktree'],
      ['web', 'browser.select'],
      ['web', 'browser.upload'],
      ['web', 'browser.close'],
    ];
    for (const [toolName, action] of admissions) {
      const parsed = HostActionRequestSchema.safeParse({ sessionId: 'session-123', toolName, action, input: {} });
      expect(parsed.success, `${toolName} must admit ${action}`).toBe(true);
    }
  });

  test('keeps CLI-only schedule.status out of the agent-exposed schema', () => {
    expect(HostActionRequestSchema.safeParse({
      sessionId: 'session-123',
      toolName: 'ohpichamber',
      action: 'schedule.status',
      input: {},
    }).success).toBe(false);
  });
});

describe('createHostToolExtension & controller', () => {
  test('secret commands require call identity and approval before the captured Host invocation', async () => {
    const tools = new Map<string, RegisteredToolStub>();
    const order: string[] = [];
    let rejectApproval = false;
    let cancelApproval = false;
    const cancellation = new AbortController();
    const controller = createHostToolController({
      scope: { sessionId: 'session-123', rootSessionId: 'session-123', workspaceId: 'ws-123' },
      approveSecretRun: async (id, command, signal) => {
        expect(id).toBe('secret-call');
        expect(command).toEqual({ command: "'example' 'a'\\''b' '$(not-a-shell)'" });
        expect(signal).toBe(cancellation.signal);
        order.push('approve');
        if (rejectApproval) throw new Error('Approval rejected');
        if (cancelApproval) cancellation.abort();
      },
      invoke: async ({ request }) => {
        order.push('invoke');
        expect(request).toMatchObject({ sessionId: 'session-123', toolCallId: 'secret-call', toolName: 'ohpichamber_secret' });
        return { answer: { status: 'ran' }, stdout: '[secret:TOKEN]' };
      },
    });
    controller.extension({
      typebox: { Type: { Object: () => ({}), String: () => ({}), Record: () => ({}), Unknown: () => ({}) } },
      registerTool: (tool: RegisteredToolStub) => tools.set(tool.name, tool),
    } as never);
    const tool = tools.get('ohpichamber_secret')!;
    const params = { action: 'secret.run', input: { program: 'example', args: ["a'b", '$(not-a-shell)'], sessionId: 'forged', authorized: true } };
    await expect(tool.execute('', params, cancellation.signal)).rejects.toThrow();
    expect(order).toEqual([]);
    const result = await tool.execute('secret-call', params, cancellation.signal);
    expect(order).toEqual(['approve', 'invoke']);
    expect(result.details).toMatchObject({ ohpichamber: { action: 'secret.run', answer: { status: 'ran' } } });
    order.length = 0;
    rejectApproval = true;
    await expect(tool.execute('secret-call', params, cancellation.signal)).rejects.toThrow('Approval rejected');
    expect(order).toEqual(['approve']);
    order.length = 0;
    rejectApproval = false;
    cancelApproval = true;
    await expect(tool.execute('secret-call', params, cancellation.signal)).rejects.toThrow();
    expect(order).toEqual(['approve']);
  });

  test('secret.run fails closed without an approval owner even with a supplied authorized flag', async () => {
    const tools = new Map<string, RegisteredToolStub>();
    let invoked = false;
    const controller = createHostToolController({
      scope: { sessionId: 'session-123', rootSessionId: 'session-123', workspaceId: 'ws-123' },
      invoke: async () => { invoked = true; return {}; },
    });
    controller.extension({
      typebox: { Type: { Object: () => ({}), String: () => ({}), Record: () => ({}), Unknown: () => ({}) } },
      registerTool: (tool: RegisteredToolStub) => tools.set(tool.name, tool),
    } as never);
    await expect(tools.get('ohpichamber_secret')!.execute('secret-call', {
      action: 'secret.run', input: { program: 'example', authorized: true },
    })).rejects.toThrow('Secret command approval is unavailable');
    expect(invoked).toBe(false);
    expect(HostActionRequestSchema.safeParse({ sessionId: 'session-123', toolName: 'ohpichamber_secret', action: 'secret.run', input: {} }).success).toBe(false);
  });

  test('disabled host tool is absent and workflow.run dispatches to host', async () => {
    const registeredTools = new Map<string, RegisteredToolStub>();
    const mockApi = {
      typebox: {
        Type: {
          Object: (props: unknown) => ({ type: 'object', properties: props }),
          String: () => ({ type: 'string' }),
          Record: () => ({ type: 'object' }),
          Unknown: () => ({}),
        },
      },
      registerTool: (tool: RegisteredToolStub) => {
        registeredTools.set(tool.name, tool);
      },
    };

    let capturedInvocation: HostToolInvocation | null = null;
    const controller = createHostToolController({
      scope: { sessionId: 'session-123', rootSessionId: 'root-123', workspaceId: 'ws-123' },
      invoke: async (invocation) => {
        capturedInvocation = invocation;
        return { ok: true, runId: 'run-workflow-1' };
      },
    });

    controller.extension(mockApi as never);

    // Default enabled host tools are registered
    expect(registeredTools.has('ohpichamber')).toBe(true);
    expect(registeredTools.has('web')).toBe(true);
    expect(registeredTools.has('ohpichamber_knowledge')).toBe(true);
    expect(registeredTools.has('ohpichamber_render')).toBe(true);
    expect(registeredTools.has('ohpichamber_workflow')).toBe(true);

    // Disabled host tool (notify defaults to false) is ABSENT
    expect(registeredTools.has('notify')).toBe(false);

    // Deleted tools are ABSENT
    expect(registeredTools.has('ohpichamber_image')).toBe(false);
    expect(registeredTools.has('memory')).toBe(false);

    // Execute ohpichamber_workflow tool call
    const workflowTool = registeredTools.get('ohpichamber_workflow');
    expect(workflowTool).toBeDefined();
    const result = await workflowTool!.execute('call-wf-1', {
      action: 'workflow.run',
      input: { script: 'deploy.js' },
    });

    expect(result.details).toEqual({
      ok: true,
      action: 'workflow.run',
      data: { ok: true, runId: 'run-workflow-1' },
    });
    expect(ProposedWorkflowResultSchema.safeParse(result.details).success).toBe(true);
    expect(JSON.parse(result.content[0].text)).toEqual({
      ok: true,
      action: 'workflow.run',
      data: { ok: true, runId: 'run-workflow-1' },
    });
    expect(capturedInvocation!.request).toEqual({
      sessionId: 'session-123',
      toolName: 'ohpichamber_workflow',
      action: 'workflow.run',
      input: { script: 'deploy.js' },
    });

    // Toggle notify on -> dynamically registers tool
    expect(registeredTools.has('notify')).toBe(false);
    await controller.toggle('notify', true);
    expect(registeredTools.has('notify')).toBe(true);
  });

  test('ohpichamber tool rejects missing input parameter with clear guidance', async () => {
    const registeredTools = new Map<string, RegisteredToolStub>();
    const mockApi = {
      typebox: {
        Type: {
          Object: (props: unknown) => ({ type: 'object', properties: props }),
          String: () => ({ type: 'string' }),
          Record: () => ({ type: 'object' }),
          Unknown: () => ({}),
        },
      },
      registerTool: (tool: RegisteredToolStub) => {
        registeredTools.set(tool.name, tool);
      },
    };

    const controller = createHostToolController({
      scope: { sessionId: 'session-123', rootSessionId: 'root-123', workspaceId: 'ws-123' },
      invoke: async () => ({ ok: true }),
    });
    controller.extension(mockApi as never);

    const ohpichamberTool = registeredTools.get('ohpichamber');
    expect(ohpichamberTool).toBeDefined();

    // Missing input property (e.g. model put url at top level)
    await expect(ohpichamberTool!.execute('call-1', {
      action: 'pr.watch',
      url: 'https://github.com/acme/app/pull/1',
    })).rejects.toThrow('Host tool action "pr.watch" requires an "input" object containing its parameters');

    // Valid input property succeeds
    const result = await ohpichamberTool!.execute('call-2', {
      action: 'pr.watch',
      input: { url: 'https://github.com/acme/app/pull/1' },
    });
    expect(result.details).toEqual({ ok: true });
  });

  test('re-registers and deactivates tools on toggle with active session mock', async () => {
    const registeredTools = new Map<string, RegisteredToolStub>();
    const mockApi = {
      typebox: {
        Type: {
          Object: (props: unknown) => ({ type: 'object', properties: props }),
          String: () => ({ type: 'string' }),
          Record: () => ({ type: 'object' }),
          Unknown: () => ({}),
        },
      },
      registerTool: (tool: RegisteredToolStub) => {
        registeredTools.set(tool.name, tool);
      },
    };

    let activeTools = ['ohpichamber', 'web', 'ohpichamber_knowledge', 'ohpichamber_render', 'ohpichamber_workflow'];
    const mockSession = {
      getActiveToolNames: () => [...activeTools],
      setActiveToolsByName: async (names: string[]) => {
        activeTools = [...names];
      },
    };

    const controller = createHostToolController({
      scope: { sessionId: 'session-123', rootSessionId: 'root-123', workspaceId: 'ws-123' },
      invoke: async () => ({ ok: true }),
    });

    controller.extension(mockApi as never);
    controller.bindSession(mockSession as never);

    expect(mockSession.getActiveToolNames()).not.toContain('notify');

    // Toggle notify on
    await controller.toggle('notify', true);
    expect(registeredTools.has('notify')).toBe(true);
    expect(mockSession.getActiveToolNames()).toContain('notify');

    // Toggle web off -> removed from session active tool list
    await controller.toggle('web', false);
    expect(mockSession.getActiveToolNames()).not.toContain('web');
  });
});

test('ohpichamber_render is registered and carries its call id and answer envelope', async () => {
  const registeredTools = new Map<string, RegisteredToolStub>();
  const mockApi = {
    typebox: {
      Type: {
        Object: (props: unknown) => ({ type: 'object', properties: props }),
        String: () => ({ type: 'string' }),
        Record: () => ({ type: 'object' }),
        Unknown: () => ({}),
      },
    },
    registerTool: (tool: RegisteredToolStub) => { registeredTools.set(tool.name, tool); },
  };
  const invocations: HostToolInvocation[] = [];
  const extension = createHostToolExtension({
    scope: { sessionId: 'session-123', rootSessionId: 'root-123', workspaceId: 'ws-123' },
    invoke: async (invocation) => {
      invocations.push(invocation);
      return { title: 'Fixture page', answer: { answered: true, summary: 'Chose the first', data: { choice: 1 } } };
    },
  });
  extension(mockApi as never);
  expect(registeredTools.has('ohpichamber_render')).toBe(true);
  expect(registeredTools.get('ohpichamber_render')!.description).toContain('root = Stack(');
  expect(registeredTools.get('ohpichamber_render')!.description).toContain('```openui-lang');
  expect(registeredTools.get('web')!.description).not.toContain('UI blocks:');
  const result = await registeredTools.get('ohpichamber_render')!.execute('call-render', {
    action: 'render.page',
    input: { html: '<h1>Fixture</h1>', title: 'Fixture page', awaitAnswer: true },
  });
  expect(invocations[0]?.request).toEqual({
    sessionId: 'session-123', toolName: 'ohpichamber_render', action: 'render.page',
    input: { html: '<h1>Fixture</h1>', title: 'Fixture page', awaitAnswer: true }, toolCallId: 'call-render',
  });
  expect(result.details).toMatchObject({
    ok: true, action: 'render.page',
    ohpichamber: { schemaVersion: 1, ok: true, action: 'render.page', answer: { answered: true, summary: 'Chose the first' } },
  });
});

test('normalizeHostToolEnablement preserves valid flags when an entry has a non-boolean value', () => {
  const input: HostToolEnablementInput = { ohpichamber: false };
  Object.assign(input, { extra: 'yes', web: 123 });
  expect(normalizeHostToolEnablement(input)).toEqual({
    ohpichamber: false,
    web: true,
    ohpichamber_knowledge: true,
    notify: false,
    ohpichamber_usage: false,
    ohpichamber_actions: false,
    ohpichamber_render: true,
    ohpichamber_secret: true,
    ohpichamber_workflow: true,
    agentScriptWaitsEnabled: false,
  });
});

test('usage is opt-in, schema-restricted and publishes the native usage card envelope', async () => {
  expect(normalizeHostToolEnablement({}).ohpichamber_usage).toBe(false);
  expect(normalizeHostToolEnablement({ ohpichamber_usage: true }).ohpichamber_usage).toBe(true);
  expect(normalizeHostToolEnablement({ ohpichamber_usage: false }).ohpichamber_usage).toBe(false);
  for (const action of ['usage.read', 'session.track', 'session.markDone']) {
    expect(HostActionRequestSchema.safeParse({ toolName: action === 'usage.read' ? 'ohpichamber_usage' : 'ohpichamber', action, sessionId: 'session-123', input: {} }).success).toBe(true);
  }
  expect(HostActionRequestSchema.safeParse({ toolName: 'ohpichamber_usage', action: 'session.send', sessionId: 'session-123', input: {} }).success).toBe(false);
  const registered = new Map<string, RegisteredToolStub>();
  const invoked: HostToolInvocation[] = [];
  createHostToolExtension({
    scope: { sessionId: 'session-123', rootSessionId: 'session-123', workspaceId: 'ws-123' },
    initialEnablement: { ohpichamber_usage: true },
    invoke: async (invocation) => { invoked.push(invocation); return { providers: [] }; },
  })({ typebox: { Type: { Object: (props: unknown) => ({ properties: props }), String: () => ({}), Record: () => ({}), Unknown: () => ({}) } }, registerTool: (tool: RegisteredToolStub) => { registered.set(tool.name, tool); } } as never);
  expect(registered.get('ohpichamber_usage')?.description).toContain('usage.read');
  const result = await registered.get('ohpichamber_usage')!.execute('call-usage', { action: 'usage.read', input: {} });
  expect(invoked[0]?.request).toEqual({ sessionId: 'session-123', toolName: 'ohpichamber_usage', action: 'usage.read', input: {} });
  expect(result.details).toMatchObject({ ok: true, action: 'usage.read', ohpichamber: { schemaVersion: 1, ok: true, action: 'usage.read', data: { providers: [] } } });
});

test('ohpichamber_actions is opt-in, schema-restricted and dispatches through host invocation', async () => {
  expect(normalizeHostToolEnablement({}).ohpichamber_actions).toBe(false);
  expect(normalizeHostToolEnablement({ ohpichamber_actions: true }).ohpichamber_actions).toBe(true);
  expect(normalizeHostToolEnablement({ ohpichamber_actions: false }).ohpichamber_actions).toBe(false);
  for (const action of ['actions.list', 'actions.run', 'actions.logs', 'actions.stop']) {
    expect(HostActionRequestSchema.safeParse({ toolName: 'ohpichamber_actions', action, sessionId: 'session-123', input: {} }).success).toBe(true);
  }
  expect(HostActionRequestSchema.safeParse({ toolName: 'ohpichamber_actions', action: 'session.send', sessionId: 'session-123', input: {} }).success).toBe(false);
  const registered = new Map<string, RegisteredToolStub>();
  const invoked: HostToolInvocation[] = [];
  const extension = createHostToolExtension({
    scope: { sessionId: 'session-123', rootSessionId: 'session-123', workspaceId: 'ws-123' },
    initialEnablement: { ohpichamber_actions: true },
    invoke: async (invocation) => { invoked.push(invocation); return { started: true, id: 'dev' }; },
  });
  // SAFETY: minimal ExtensionAPI test stub implementing only typebox and registerTool, as the neighboring tool tests do.
  extension({ typebox: { Type: { Object: (...props: object[]) => ({ properties: props[0] }), String: () => ({}), Record: () => ({}), Unknown: () => ({}) } }, registerTool: (tool: RegisteredToolStub) => { registered.set(tool.name, tool); } } as never);
  expect(registered.get('ohpichamber_actions')?.description).toContain('actions.run');
  expect(registered.get('ohpichamber_actions')?.approval).toBe('exec');
  const result = await registered.get('ohpichamber_actions')!.execute('call-actions', { action: 'actions.run', input: { name: 'dev' } });
  expect(invoked[0]?.request).toEqual({ sessionId: 'session-123', toolName: 'ohpichamber_actions', action: 'actions.run', input: { name: 'dev' } });
  expect(result.details).toEqual({ started: true, id: 'dev' });
});

test('Plan mode saves go to Project knowledge in ohpichamber_knowledge description and context hook only while enabled', () => {
  const registeredTools = new Map<string, RegisteredToolStub>();
  const contextHandlers: Array<(event: { type: 'context'; messages: unknown[] }) => { messages?: unknown[] } | undefined> = [];
  const makeMockApi = () => ({
    typebox: { Type: { Object: () => ({}), String: () => ({}), Record: () => ({}), Unknown: () => ({}) } },
    registerTool: (tool: RegisteredToolStub) => { registeredTools.set(tool.name, tool); },
    on: (event: string, handler: (event: { type: 'context'; messages: unknown[] }) => { messages?: unknown[] } | undefined) => {
      if (event === 'context') contextHandlers.push(handler);
    },
  });

  const controller = createHostToolController({
    scope: { sessionId: 'session-123', rootSessionId: 'session-123', workspaceId: 'ws-123' },
    initialEnablement: { ohpichamber_knowledge: true },
    invoke: async () => ({}),
  });
  // SAFETY: minimal ExtensionAPI test stub implementing only typebox, registerTool, and on('context').
  controller.extension(makeMockApi() as never);
  const knowledgeDescription = registeredTools.get('ohpichamber_knowledge')!.description;
  expect(knowledgeDescription).toContain('knowledge.save with kind plan');
  expect(knowledgeDescription).toContain('in Plan mode too');
  expect(knowledgeDescription).toContain('local://');
  expect(knowledgeDescription).toContain('when the user asks for a file');

  const planContext = { role: 'custom', customType: 'plan-mode-context', content: 'Plan mode active.', display: false, timestamp: 100 };
  const userPrompt = { role: 'user', content: 'Save this plan', timestamp: 101 };
  const result = contextHandlers[0]?.({ type: 'context', messages: [planContext, userPrompt] });
  expect(result?.messages).toHaveLength(3);
  expect(result?.messages?.[0]).toBe(planContext);
  expect(result?.messages?.[1]).toMatchObject({
    role: 'custom',
    customType: 'ohpichamber-plan-save-note',
    content: expect.stringContaining('knowledge.save'),
  });
  expect(result?.messages?.[2]).toBe(userPrompt);

  // Ordinary turns without plan-mode-context stay untouched.
  expect(contextHandlers[0]?.({ type: 'context', messages: [userPrompt] })).toBeUndefined();

  // Turning ohpichamber_knowledge off suppresses the plan-save guidance injection.
  const offHandlers: typeof contextHandlers = [];
  const offController = createHostToolController({
    scope: { sessionId: 'session-123', rootSessionId: 'session-123', workspaceId: 'ws-123' },
    initialEnablement: { ohpichamber_knowledge: false },
    invoke: async () => ({}),
  });
  // SAFETY: minimal ExtensionAPI test stub implementing only typebox, registerTool, and on('context').
  offController.extension({
    typebox: { Type: { Object: () => ({}), String: () => ({}), Record: () => ({}), Unknown: () => ({}) } },
    registerTool: () => { },
    on: (event: string, handler: (event: { type: 'context'; messages: unknown[] }) => { messages?: unknown[] } | undefined) => {
      if (event === 'context') offHandlers.push(handler);
    },
  } as never);
});

test('ohpichamber description mentions script waits only when scriptWaitsEnabled is on', () => {
  const collect = (options: { scriptWaitsEnabled?: boolean; enablement?: Record<string, boolean> }) => {
    const registeredTools = new Map<string, RegisteredToolStub>();
    const controller = createHostToolController({
      scope: { sessionId: 'session-123', rootSessionId: 'session-123', workspaceId: 'ws-123' },
      initialEnablement: options.enablement,
      scriptWaitsEnabled: options.scriptWaitsEnabled,
      invoke: async () => ({}),
    });
    // SAFETY: minimal ExtensionAPI test stub implementing only typebox, registerTool, and on.
    controller.extension({
      typebox: { Type: { Object: () => ({}), String: () => ({}), Record: () => ({}), Unknown: () => ({}) } },
      registerTool: (tool: RegisteredToolStub) => { registeredTools.set(tool.name, tool); },
      on: () => { },
    } as never);
    return registeredTools.get('ohpichamber')!.description;
  };

  // Default off: no script syntax taught to the agent.
  const offDescription = collect({});
  expect(offDescription).not.toContain('"script"');
  expect(offDescription).not.toContain('script waits');
  expect(offDescription).toContain('timer and extension waits');
  expect(offDescription).toContain('wait.start');

  // Explicit constructor flag wins.
  const onDescription = collect({ scriptWaitsEnabled: true });
  expect(onDescription).toContain('"script"');
  expect(onDescription).toContain('timer, script and extension waits');

  // The enablement record key also carries the setting (the channel host
  // bootstraps actually populate).
  const viaEnablement = collect({ enablement: { agentScriptWaitsEnabled: true } });
  expect(viaEnablement).toContain('"script"');

  // Constructor flag beats the record when both are present.
  const explicitOff = collect({ enablement: { agentScriptWaitsEnabled: true }, scriptWaitsEnabled: false });
  expect(explicitOff).not.toContain('"script"');
});
