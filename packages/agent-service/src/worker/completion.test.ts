import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { resetSettingsForTest } from '@oh-my-pi/pi-coding-agent/config/settings';
import { getAgentDir, setAgentDir } from '@oh-my-pi/pi-utils';
import { WorkerCompletion } from './completion.ts';
import { openNativeRuntime } from './native-runtime.ts';

test('stateless completion refuses persistent before sending an inference request', async () => {
  const previousAgentDirectory = getAgentDir();
  const root = await mkdtemp(join(tmpdir(), 'persistent-completion-'));
  const agentDirectory = join(root, 'agent');
  const selection = { providerId: 'openai-codex', modelId: 'gpt-6.3-astra' };
  let requests = 0;
  const provider = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch() {
    requests++;
    return new Response(null, { status: 400 });
  } });
  try {
    resetSettingsForTest();
    await mkdir(agentDirectory);
    await writeFile(join(agentDirectory, 'models.yml'), [
      'providers:', '  openai-codex:', '    auth: none', '    api: openai-codex-responses',
      `    baseUrl: http://127.0.0.1:${provider.port}/v1`,
    ].join('\n'));
    const runtime = await openNativeRuntime({ cwd: root, agentDirectory });
    const worker = new WorkerCompletion(runtime.modelRegistry, 'workspace', (target, controls) => runtime.models.selection(target, controls));
    try {
      for (const variant of [null, 'persistent']) {
        const result = await worker.operation({ type: 'completion.start', request: {
          workspaceId: 'workspace', completionId: variant ?? 'direct', selection, prompt: 'No inference',
          format: { kind: 'text' }, overflow: 'reject', variant, reasoningEffort: variant ? null : 'persistent',
        } });
        expect(result).toMatchObject({ type: 'completion.result', result: {
          status: 'failed', error: { code: 'UNSUPPORTED_CAPABILITY', detail: 'Persistent reasoning requires an agent session', retryable: false },
        } });
      }
      expect(requests).toBe(0);
    } finally {
      await worker.close();
      runtime.authStorage.close();
    }
  } finally {
    provider.stop(true);
    setAgentDir(previousAgentDirectory);
    resetSettingsForTest();
    await rm(root, { recursive: true, force: true });
  }
}, 30000);
