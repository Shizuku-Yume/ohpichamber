import { describe, expect, test } from 'bun:test';
import type { ShellStartRequest, SkillsCatalogState, SteerRequest } from '@ohpichamber/agent-contract';
import { canonicalClient } from '@/api/canonicalClient';
import { getRuntimeApiBaseUrl, getRuntimeKey, switchRuntimeEndpoint } from '@/lib/runtime-switch';
import { useSkillsStore } from '@/stores/useSkillsStore';
import { useCommandsStore } from '@/stores/useCommandsStore';
import { useConfigStore } from '@/stores/useConfigStore';
import { useSessionUIStore } from './session-ui-store';
import { routeMessage } from './session-send-path';
import { submitSessionMessage } from './draft-submit';
import { buildComposerContext, buildOutgoingMessage, queuedContextToParts } from '@/components/chat/composer/submit/buildOutgoingMessage';
import type { OutgoingMessageDeps } from '@/components/chat/composer/submit/buildOutgoingMessage';
import { deferred } from './session-message-loader-test-fixtures';
import { installHarness } from './session-ui-store-test-harness';

const h = installHarness();
const { runAck, stub, seedCanonicalSession, fakeFileResources } = h;

type RouteOverrides = Partial<Parameters<typeof routeMessage>[0]>;
const route = (overrides: RouteOverrides = {}) => routeMessage({
  sessionId: 'session-a', directory: '/repo', content: 'hello',
  providerID: 'provider-a', modelID: 'model-a', ...overrides,
});

describe('worker-owned slash expansion', () => {
  test('uses worker output verbatim instead of interpreting repeated argument references', async () => {
    const content = 'Run LIN-123 --draft. Verify LIN-123 --draft.\nLiteral $ARGUMENTS remains worker-owned.';
    const requests = fakeFileResources({
      expand: () => Response.json({ kind: 'command', content }),
    });
    await route({ content: '/issue--to-pr LIN-123 --draft' });
    expect(requests[0].body).toEqual({ text: '/issue--to-pr LIN-123 --draft' });
    expect(h.runCalls[0].request.input.text).toBe(content);
  });

  test.each(['command', 'template'])('keeps a matched %s authoritative even when worker content is unchanged', async kind => {
    seedCanonicalSession();
    useSkillsStore.setState({ skillsByDirectory: { '/repo': [{ skillId: 'skill-review', name: 'review', description: '', content: 'Review instructions', scope: 'workspace', readOnly: false, source: 'project' }] } });
    const content = '/review auth';
    const requests = fakeFileResources({ expand: () => Response.json({ kind, content }) });
    expect(await route({ content })).toBe('command');
    expect(requests).toEqual([{ workspaceId: 'workspace-1', method: 'POST', body: { text: content } }]);
    expect(h.runCalls[0].request.input).toEqual({ text: content, attachments: [], context: [] });
  });

  test('keeps an unknown invocation when the worker returns it unchanged', async () => {
    const requests = fakeFileResources();
    expect(await route({ content: '/issue--to-pr LIN-123' })).toBe('prompt');
    expect(requests[0].body).toEqual({ text: '/issue--to-pr LIN-123' });
    expect(h.runCalls[0].request.input.text).toBe('/issue--to-pr LIN-123');
  });

  test('forwards tabs and newlines without interpreting native invocation delimiters', async () => {
    const requests = fakeFileResources();
    for (const content of ['/inspect\tauth', '/inspect\nauth', '/inspect\tauth more']) {
      expect(await route({ content })).toBe('prompt');
    }
    expect(requests.map(request => request.body)).toEqual([
      { text: '/inspect\tauth' }, { text: '/inspect\nauth' }, { text: '/inspect\tauth more' },
    ]);
    expect(h.runCalls.map(call => call.request.input.text)).toEqual(['/inspect\tauth', '/inspect\nauth', '/inspect\tauth more']);
  });

  test('preserves quoted positional, implicit, newline and trailing arguments for the worker', async () => {
    const requests = fakeFileResources({
      expand: ({ body }) => Response.json({ kind: 'command', content: body.text.startsWith('/move ') ? 'Move src old to dist extra' : 'Review the requested scope.\n\nauth module' }),
    });
    await route({ content: '/move "src old" dist extra' });
    await route({ content: '/review  auth module\n next line  ' });
    expect(requests.filter(request => request.method === 'POST').map(request => request.body)).toEqual([
      { text: '/move "src old" dist extra' },
      { text: '/review  auth module\n next line  ' },
    ]);
    expect(h.runCalls.map(call => call.request.input.text)).toEqual(['Move src old to dist extra', 'Review the requested scope.\n\nauth module']);
  });

  test('expands a native prompt template and carries its model and agent bindings', async () => {
    const requests = fakeFileResources({
      expand: () => Response.json({ kind: 'template', content: 'Native release notes', modelSelection: { providerId: 'bound-provider', modelId: 'bound-model' }, agentId: 'release-agent' }),
    });
    expect(await route({ content: '/release/notes "v2 beta"\n --draft  ', agent: 'build', variant: 'high', reasoningEffort: 'medium', commandId: 'submit-template' })).toBe('command');
    expect(requests).toEqual([{
      workspaceId: 'workspace-1', method: 'POST', body: { text: '/release/notes "v2 beta"\n --draft  ' },
    }]);
    expect(h.runCalls).toEqual([{
      sessionId: 'session-a', commandId: 'submit-template',
      request: {
        input: { text: 'Native release notes', attachments: [], context: [] },
        options: { providerId: 'bound-provider', modelId: 'bound-model', agentId: 'release-agent', variant: 'high', reasoningEffort: 'medium' },
      },
    }]);
  });

  test('delivers already expanded queued slash text without re-expanding or changing captured options', async () => {
    seedCanonicalSession();
    useSkillsStore.setState({ skillsByDirectory: { '/repo': [{ skillId: 'skill-next', name: 'next', description: '', content: 'New instructions', scope: 'workspace', readOnly: false, source: 'project' }] } });
    const requests = fakeFileResources({ expand: () => { throw new Error('Queued text must not be expanded twice'); } });
    const sending = route({
      content: '/next', fileResourcesExpanded: true,
      providerID: 'captured-provider', modelID: 'captured-model', agent: 'captured-agent',
      variant: 'high', reasoningEffort: 'medium', commandId: 'queued-submit',
    });
    useConfigStore.setState({ currentProviderId: 'other-provider', currentModelId: 'other-model', currentAgentName: 'other-agent' });
    useSessionUIStore.setState({ currentSessionId: 'session-b', currentSessionDirectory: '/elsewhere' });
    expect(await sending).toBe('prompt');
    expect(requests).toEqual([]);
    expect(h.runCalls).toEqual([{
      sessionId: 'session-a', commandId: 'queued-submit',
      request: {
        input: { text: '/next', attachments: [], context: [] },
        options: { providerId: 'captured-provider', modelId: 'captured-model', agentId: 'captured-agent', variant: 'high', reasoningEffort: 'medium' },
      },
    }]);
  });

  test('an expanded queued slash skill does not re-expand its skill mention', async () => {
    seedCanonicalSession();
    useSkillsStore.setState({ skillsByDirectory: { '/repo': [{ skillId: 'skill-next', name: 'next', description: '', content: 'New instructions', scope: 'workspace', readOnly: false, source: 'project' }] } });
    fakeFileResources({ expand: () => { throw new Error('Queued text must not be expanded twice'); } });
    const skillSpy = stub(canonicalClient, 'expandSkill', () => { throw new Error('Queued skill must not be re-expanded'); });
    // Queue-time capture already expanded `/next` and kept the verbatim text;
    // its instruction rides in the captured context. Re-expansion would double it.
    const result = await route({
      content: '/next do the thing', fileResourcesExpanded: true,
      additionalParts: [{ text: 'New instructions', synthetic: false }],
    });
    expect(result).toBe('prompt');
    expect(skillSpy).not.toHaveBeenCalled();
    expect(h.runCalls).toEqual([{
      // session-send-actions.sendMessage mints the correlation id per logical send
      // (it is the idempotency key); the exact UUID is opaque to this test.
      sessionId: 'session-a', commandId: expect.stringMatching(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/),
      request: {
        input: { text: '/next do the thing', attachments: [], context: [{ kind: 'instruction', text: 'New instructions' }] },
        options: { providerId: 'provider-a', modelId: 'model-a', agentId: null, variant: null, reasoningEffort: null },
      },
    }]);
  });

  test('awaits command expansion while preserving the submitted session and execution options', async () => {
    const pending = deferred<Response>();
    const started = deferred<void>();
    const requests = fakeFileResources({
      expand: () => { started.resolve(); return pending.promise; },
    });
    const sending = route({ content: '/inspect', agent: 'build', variant: 'high', reasoningEffort: 'medium', commandId: 'submit-command' });
    await started.promise;
    expect(h.runCalls).toEqual([]);
    useSessionUIStore.setState({ currentSessionId: 'session-b', currentSessionDirectory: '/elsewhere' });
    useConfigStore.setState({ currentProviderId: 'other-provider', currentModelId: 'other-model', currentAgentName: 'other-agent' });
    pending.resolve(Response.json({ kind: 'command', content: 'Native inspection', modelSelection: { providerId: 'command-provider', modelId: 'command-model' }, agentId: 'command-agent' }));
    expect(await sending).toBe('command');
    expect(requests[0].body).toEqual({ text: '/inspect' });
    expect(h.runCalls).toEqual([{
      sessionId: 'session-a', commandId: 'submit-command',
      request: {
        input: { text: 'Native inspection', attachments: [], context: [] },
        options: { providerId: 'command-provider', modelId: 'command-model', agentId: 'command-agent', variant: 'high', reasoningEffort: 'medium' },
      },
    }]);
  });

  test('propagates worker expansion errors without admitting an unexpanded prompt', async () => {
    const problem = {
      type: 'urn:ohpichamber:problem:SERVICE_UNAVAILABLE', title: 'Worker unavailable', status: 503,
      detail: 'Native file expansion failed', code: 'SERVICE_UNAVAILABLE', retryable: true,
    };
    const requests = fakeFileResources({
      expand: () => Response.json(problem, { status: 503 }),
    });
    await expect(route({ content: '/inspect auth' })).rejects.toMatchObject({ message: problem.detail, problem });
    expect(requests[0].body).toEqual({ text: '/inspect auth' });
    expect(h.runCalls).toEqual([]);
  });

  test('does not fall back to raw text when a native prompt template expansion fails', async () => {
    const requests = fakeFileResources({
      expand: () => new Response(null, { status: 503 }),
    });
    await expect(route({ content: '/release staging' })).rejects.toMatchObject({
      problem: { code: 'SERVICE_UNAVAILABLE', status: 503, retryable: true },
    });
    expect(requests[0].body).toEqual({ text: '/release staging' });
    expect(h.runCalls).toEqual([]);
  });

  test('rejects worker output completed after a runtime switch', async () => {
    const pending = deferred<Response>();
    const started = deferred<void>();
    fakeFileResources({
      expand: () => { started.resolve(); return pending.promise; },
    });
    const sending = route({ content: '/inspect auth' });
    await started.promise;
    switchRuntimeEndpoint({ apiBaseUrl: 'https://other.test', runtimeKey: 'other-native' });
    pending.resolve(Response.json({ kind: 'command', content: 'Obsolete worker output' }));
    await expect(sending).rejects.toBeInstanceOf(Error);
    expect(h.runCalls).toEqual([]);
  });
});

describe('native prompt routing', () => {
  test('sends captured execution options as a canonical PromptRequest', async () => {
    await route({ agent: 'build', variant: 'high', reasoningEffort: 'medium', agentMentionName: 'reviewer', commandId: 'submit-a' });
    expect(h.runCalls).toEqual([{
      sessionId: 'session-a', commandId: 'submit-a',
      request: {
        input: { text: 'hello', attachments: [], context: [], agentMention: { agentId: 'reviewer' } },
        options: { providerId: 'provider-a', modelId: 'model-a', agentId: 'build', variant: 'high', reasoningEffort: 'medium' },
      },
    }]);
  });
  test('keeps concurrent sends attached to their session identities', async () => {
    await Promise.all([
      route({ sessionId: 'session-a', directory: '/alpha', content: 'alpha' }),
      route({ sessionId: 'session-b', directory: '/beta', content: 'beta' }),
    ]);
    expect(h.runCalls.map(({ sessionId, request }) => [sessionId, request.input.text])).toEqual([
      ['session-a', 'alpha'], ['session-b', 'beta'],
    ]);
  });
  test('starts a native foreground shell rather than admitting a prompt', async () => {
    const shell = stub(canonicalClient, 'startShell', async (sessionId: string, request: ShellStartRequest) => ({
      jobId: 'job-a', sessionId, workspaceId: 'workspace-a', projectId: 'project-a', epoch: 'epoch-a',
      workerGeneration: 'worker-a', ...request, startedAt: 1, outputCursor: '0', status: 'running',
    }));
    expect(await route({ inputMode: 'shell', content: 'pwd', commandId: 'shell-submit' })).toBe('shell');
    expect(shell).toHaveBeenCalledWith('session-a', { command: 'pwd', background: false }, 'shell-submit');
    expect(h.runCalls).toEqual([]);
  });
  test('uses native steering and follow-up without starting another run', async () => {
    const steering = stub(canonicalClient, 'steer', async (sessionId: string, _request: SteerRequest['request'], correlationId: string) => ({ sessionId, runId: 'run-a', acceptedAt: 1, messageId: correlationId, queuedAt: 1 }));
    const followUp = stub(canonicalClient, 'followUp', async (sessionId: string) => ({ sessionId, followUpId: 'follow-up-a', acceptedAt: 1 }));
    await route({ delivery: 'steer', commandId: 'steer-submit' });
    await route({ delivery: 'follow-up', commandId: 'follow-up-submit' });
    expect(steering.mock.calls[0][0]).toBe('session-a');
    expect(steering.mock.calls[0][2]).toBe('steer-submit');
    expect(followUp.mock.calls[0][0]).toBe('session-a');
    expect(followUp.mock.calls[0][2]).toBe('follow-up-submit');
    expect(h.runCalls).toEqual([]);
  });
  test('resolves commands from the addressed workspace rather than a stale directory cache', async () => {
    useCommandsStore.setState({
      commandsByDirectory: {
        '/repo': [{ commandId: 'root-inspect', name: 'inspect', description: '', content: 'Stale root $ARGUMENTS', scope: 'workspace', source: 'workspace', editable: true }],
        '/repo/worktree': [{ commandId: 'worktree-inspect', name: 'inspect', description: '', content: 'Stale worktree $ARGUMENTS', scope: 'workspace', source: 'workspace', editable: true }],
      }
    });
    const requests = fakeFileResources({
      expand: () => Response.json({ kind: 'command', content: 'Worktree auth' }),
    });
    expect(await route({ directory: '/repo/worktree', content: '/inspect auth' })).toBe('command');
    expect(h.resolvedDirectories).toEqual(['/repo/worktree']);
    expect(requests[0]).toEqual({ workspaceId: 'workspace-1', method: 'POST', body: { text: '/inspect auth' } });
    expect(h.runCalls[0].request.input.text).toBe('Worktree auth');
  });
  test('keeps worker-expanded text authoritative over a same-name skill', async () => {
    const requests = fakeFileResources({
      expand: () => Response.json({ kind: 'command', content: 'Review auth' }),
    });
    useSkillsStore.setState({ skillsByDirectory: { '/repo': [{ skillId: 'skill-inspect', name: 'inspect', description: '', content: 'Inspect instructions', scope: 'workspace', readOnly: false, source: 'project' }] } });
    expect(await route({ content: '/inspect auth' })).toBe('command');
    expect(requests).toHaveLength(1);
    expect(h.runCalls[0].request.input.text).toBe('Review auth');
    expect(h.runCalls[0].request.input.context).toEqual([]);
  });
  test('expands a cached skill through the canonical catalog with arguments', async () => {
    seedCanonicalSession();
    useSkillsStore.setState({ skillsByDirectory: { '/repo': [{ skillId: 'skill-review', name: 'review', description: '', content: 'Review instructions', scope: 'workspace', readOnly: false, source: 'project' }] } });
    expect(await route({ content: '/review auth', skills: { names: [] } })).toBe('prompt');
    expect(h.runCalls[0].request.input).toMatchObject({
      text: '/review auth', context: [{ kind: 'instruction', text: 'Expanded skill-review auth' }],
    });
  });
  test('deduplicates inline canonical skill names', async () => {
    seedCanonicalSession();
    const expansion = stub(canonicalClient, 'expandSkill', async (scope: { rootSessionId: string; workspaceId: string }, input: { workerGeneration: string; skillId: string; catalogRevision: string }) => ({
      worker: { rootSessionId: scope.rootSessionId, workspaceId: scope.workspaceId, workerGeneration: input.workerGeneration },
      skillId: input.skillId, catalogRevision: input.catalogRevision, message: 'Expanded once',
    }));
    await route({ content: '$review', skills: { names: ['review', 'review'] } });
    expect(expansion).toHaveBeenCalledTimes(1);
    expect(h.runCalls[0].request.input.context).toEqual([{ kind: 'instruction', text: 'Expanded once' }]);
  });
  test('does not dispatch when canonical skill expansion fails', async () => {
    seedCanonicalSession();
    const failure = new Error('catalog conflict');
    stub(canonicalClient, 'getSkillsCatalog', async () => { throw failure; });
    const rejected = await route({ content: '$review', skills: { names: ['review'] } }).then(() => null, (caught) => caught);
    expect(rejected).toBe(failure);
    expect(h.runCalls).toEqual([]);
  });
  test('a binary file and an over-5 MB text file both reach the canonical attachment payload', async () => {
    seedCanonicalSession();
    // Both are now attachable; the old content-type and per-file size refusals
    // are gone and the worker decides inline vs `read` handoff instead.
    const binaryBytes = new Uint8Array([0, 1, 2, 255]);
    const oversizedText = new Uint8Array(6 * 1024 * 1024).fill(0x61);
    const attachments = [
      {
        id: 'binary', file: new File([binaryBytes], 'archive.bin', { type: 'application/octet-stream' }),
        dataUrl: 'data:application/octet-stream;base64,AAEC/w==', mimeType: 'application/octet-stream',
        filename: 'archive.bin', size: binaryBytes.length, source: 'local' as const,
      },
      {
        id: 'oversized', file: new File([oversizedText], 'huge.txt', { type: 'text/plain' }),
        dataUrl: 'data:text/plain;base64,', mimeType: 'text/plain',
        filename: 'huge.txt', size: oversizedText.length, source: 'local' as const,
      },
    ];
    type UploadMetadata = Parameters<typeof canonicalClient.uploadAttachment>[1];
    const uploaded: Array<{ workspaceId: string; metadata: UploadMetadata }> = [];
    stub(canonicalClient, 'uploadAttachment', async (workspaceId: string, metadata: UploadMetadata) => {
      uploaded.push({ workspaceId, metadata });
      return { ...metadata, attachmentId: `att-${metadata.name}`, uri: `attachment://att-${metadata.name}`, createdAt: 1 };
    });
    await submitSessionMessage(
      'Inspect these files', 'provider-a', 'model-a', 'build', attachments,
    );
    expect(uploaded.map(entry => entry.metadata)).toEqual([
      { name: 'archive.bin', mediaType: 'application/octet-stream', size: binaryBytes.length },
      { name: 'huge.txt', mediaType: 'text/plain', size: oversizedText.length },
    ]);
    // The canonical prompt carries opaque attachment identities only: no local
    // or Host absolute path may appear in any field.
    expect(h.runCalls[0].request.input.attachments).toEqual([
      { attachmentId: 'att-archive.bin', name: 'archive.bin', mediaType: 'application/octet-stream', size: binaryBytes.length, uri: 'attachment://att-archive.bin' },
      { attachmentId: 'att-huge.txt', name: 'huge.txt', mediaType: 'text/plain', size: oversizedText.length, uri: 'attachment://att-huge.txt' },
    ]);
    expect(JSON.stringify(h.runCalls[0].request)).not.toContain('data:');
    expect(JSON.stringify(h.runCalls[0].request)).not.toContain('/repo');
  });

  test('keeps attachments, quoted context and synthetic instructions on command prompts', async () => {
    seedCanonicalSession();
    fakeFileResources({ expand: () => Response.json({ kind: 'command', content: 'Inspect auth' }) });
    const primary = { attachmentId: 'image-a', uri: 'attachment://image-a', name: 'image.png', mediaType: 'image/png', size: 12 };
    const quoted = { attachmentId: 'quote-a', uri: 'attachment://quote-a', name: 'source.txt', mediaType: 'text/plain', size: 5 };
    const metadata = { ohpichamberContext: { kind: 'file-quote' as const, fileLabel: 'source.txt', quote: 'Selected code', text: 'Review this selection' } };
    await route({
      content: '/inspect auth', files: [primary],
      additionalParts: [
        { text: 'Selected code', metadata, files: [quoted] },
        { text: 'Be concise', synthetic: true }, { text: '   ' },
      ],
      skills: { names: ['review'] },
    });
    expect(h.runCalls[0].request.input).toEqual({
      text: 'Inspect auth', attachments: [primary, quoted], context: [
        { kind: 'context', text: 'Selected code', metadata },
        { kind: 'synthetic', text: 'Be concise' }, { kind: 'instruction', text: 'Expanded skill-review' },
      ],
    });
  });
  test('preserves direct and queued composer session mentions in canonical prompt context', async () => {
    seedCanonicalSession();
    const mention = { kind: 'session' as const, sessionId: 'target', title: 'Target', contextText: 'Read target' };
    const input = { inlineComments: [], syntheticTexts: [], references: [mention] };
    const deps: OutgoingMessageDeps = { extractFileMentions: (text: string) => ({ text, attachments: [] }), sanitizeAttachments: (files) => [...(files ?? [])], collectSkillNames: () => [] };
    const direct = buildOutgoingMessage({ ...input, queued: [], composerText: 'ohpichamber://session/target', composerAttachments: [] }, deps);
    const queued = queuedContextToParts(buildComposerContext(input, null));
    for (const additionalParts of [direct.additionalParts, queued]) {
      await route({ additionalParts });
      expect(h.runCalls.at(-1)!.request.input.context).toContainEqual({ kind: 'context', text: 'Read target', metadata: { ohpichamberContext: expect.objectContaining({ kind: 'session', sessionId: 'target', title: 'Target' }) } });
    }
  });
  test('rejects a captured stale runtime before dispatch', async () => {
    await expect(route({ runtimeKey: 'different-runtime' })).rejects.toBeInstanceOf(Error);
    expect(h.runCalls).toEqual([]);
  });
  test('does not issue skill expansion after A-B-A during catalog lookup', async () => {
    seedCanonicalSession();
    const key = getRuntimeKey(); const base = getRuntimeApiBaseUrl(); const catalog = deferred<SkillsCatalogState>();
    const read = stub(canonicalClient, 'getSkillsCatalog', () => catalog.promise);
    const expand = stub(canonicalClient, 'expandSkill', async () => { throw new Error('must not expand'); });
    const sending = route({ skills: { names: ['review'] } });
    await Promise.resolve(); await Promise.resolve();
    expect(read).toHaveBeenCalled();
    switchRuntimeEndpoint({ apiBaseUrl: 'https://other.test', runtimeKey: 'other-native' });
    switchRuntimeEndpoint({ apiBaseUrl: base, runtimeKey: key });
    catalog.resolve({
      runtimeStatus: 'ready', persistedSources: { workspace: '1', agent: '1' }, appliedSources: { workspace: '1', agent: '1' },
      catalogRevision: '1', agentDirectoryId: 'agent-dir',
      worker: { rootSessionId: 'session-a', workspaceId: 'workspace-a', workerGeneration: 'generation' },
      skills: [{ skillId: 'review', name: 'review', description: '', scope: 'workspace' }],
    });
    await expect(sending).rejects.toThrow('runtime changed');
    expect(expand).not.toHaveBeenCalled(); expect(h.runCalls).toEqual([]);
  });
  test('rejects a run acknowledgement for another session', async () => {
    stub(canonicalClient, 'createRun', async () => runAck('foreign-session'));
    await expect(route()).rejects.toBeInstanceOf(Error);
  });
});

describe('canonical slash skill routing', () => {
  test('routes a native command without a cached command or OpenCode discovery', async () => {
    fakeFileResources({ expand: () => Response.json({ kind: 'command', content: 'Deploy staging' }) });
    expect(await route({ content: '/deploy staging' })).toBe('command');
    expect(h.runCalls[0].request.input.text).toBe('Deploy staging');
  });
  test('routes a cached skill through canonical expansion', async () => {
    seedCanonicalSession();
    useSkillsStore.setState({ skillsByDirectory: { '/repo': [{ skillId: 'skill-review', name: 'review', description: '', content: 'Review instructions', scope: 'workspace', readOnly: false, source: 'project' }] } });
    expect(await route({ content: '/review auth', skills: { names: [] } })).toBe('prompt');
    expect(h.runCalls[0].request.input.context).toEqual([{ kind: 'instruction', text: 'Expanded skill-review auth' }]);
  });
  test('preserves unknown slash text and attached context', async () => {
    await route({ content: '/unknown auth', additionalParts: [{ text: 'Quoted selection', synthetic: true }] });
    expect(h.runCalls[0].request.input).toMatchObject({
      text: '/unknown auth', context: [{ kind: 'synthetic', text: 'Quoted selection' }],
    });
  });
  test('does not dispatch when canonical skill expansion fails', async () => {
    seedCanonicalSession();
    useSkillsStore.setState({ skillsByDirectory: { '/repo': [{ skillId: 'skill-review', name: 'review', description: '', content: 'Review instructions', scope: 'workspace', readOnly: false, source: 'project' }] } });
    const failure = new Error('skill catalog unavailable');
    stub(canonicalClient, 'getSkillsCatalog', async () => { throw failure; });
    const rejected = await route({ content: '/review auth' }).then(() => null, (caught) => caught);
    expect(rejected).toBe(failure);
    expect(h.runCalls).toEqual([]);
  });
});
