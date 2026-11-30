import { afterEach, beforeEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { YAML } from 'bun';
import { lookup } from '@oh-my-pi/pi-coding-agent/config/registry';
import { Settings, resetSettingsForTest } from '@oh-my-pi/pi-coding-agent/config/settings';
import { ProjectionError } from '../projection/journal.ts';
import { NativeSettings } from './catalog-settings.ts';

/**
 * A control that writes an OMP key must reach a setting the catalog knows. The
 * Chat selector writes `suggestion.generator`, a service-owned key that only
 * resolves because `catalog-settings.ts` imports `./suggestion.ts`; dropping
 * that import turns the write into an `Unknown OMP setting` 400 that a text
 * anchor test cannot see. These tests write through the UI's own route.
 */

beforeEach(resetSettingsForTest);
afterEach(resetSettingsForTest);

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'settings-write-'));
  const cwd = join(root, 'workspace');
  const agentDirectory = join(root, 'agent');
  await mkdir(cwd, { recursive: true });
  await mkdir(agentDirectory, { recursive: true });
  const settings = await Settings.loadIsolated({ cwd, agentDir: agentDirectory });
  return {
    settings, agentDirectory, path: join(agentDirectory, 'config.yml'), native: new NativeSettings(settings, agentDirectory),
    async close() {
      settings.cancelPendingSaves();
      await rm(root, { recursive: true, force: true });
    },
  };
}

test('the Chat selector write for suggestion.generator lands in OMP settings', async () => {
  expect(lookup('suggestion.generator')).toBeDefined();
  const f = await fixture();
  try {
    const read = await f.native.read('workspace_1', '1');
    const written = (await f.native.write('workspace_1', '2', {
      expectedRevision: read.revision,
      changes: [{ id: 'suggestion.generator', value: 'small' }],
    })).state;
    expect(written.revision).toBe('2');
    expect(YAML.parse(await readFile(f.path, 'utf8'))).toMatchObject({ suggestion: { generator: 'small' } });
  } finally { await f.close(); }
});

test('a write to an id no control owns is refused, not silently dropped', async () => {
  const f = await fixture();
  try {
    const read = await f.native.read('workspace_1', '1');
    await expect(f.native.write('workspace_1', '2', {
      expectedRevision: read.revision,
      changes: [{ id: 'not.a.real.setting', value: true }],
    })).rejects.toBeInstanceOf(ProjectionError);
  } finally { await f.close(); }
});

test('tool command settings retain explicit legacy values without overriding new keys', async () => {
  const f = await fixture();
  try {
    await writeFile(f.path, 'tools:\n  xdev: false\n  xdevDocs: inline\n  commandDocs: builtins\n  xdevInlineDevices: [memory]\n"tools.xdevNotices": false\n');
    const read = await f.native.read('workspace_1', '1');
    const values = Object.fromEntries(read.settings.map(setting => [setting.id, setting.value]));
    expect(values).toMatchObject({ 'tools.commands': false, 'tools.commandDocs': 'builtins', 'tools.commandNotices': false });
    expect(lookup('tools.commandInline')?.get(f.settings)).toEqual(['memory']);
    await f.native.write('workspace_1', '2', {
      expectedRevision: read.revision,
      changes: [{ id: 'tools.commandDocs', value: 'catalog' }],
    });
    const stored = await readFile(f.path, 'utf8');
    expect(YAML.parse(stored)).toMatchObject({ tools: { commands: false, commandDocs: 'catalog', commandInline: ['memory'], commandNotices: false } });
    expect(stored).not.toContain('xdev');
  } finally { await f.close(); }
});

test('magic edit mode is neither offered nor writable through settings', async () => {
  const f = await fixture();
  try {
    await writeFile(f.path, 'edit:\n  mode: magic\n');
    const read = await f.native.read('workspace_1', '1');
    const edit = read.settings.find(setting => setting.id === 'edit.mode');
    expect(edit?.value).toBe('none');
    expect(edit?.enumValues).not.toContain('magic');
    await expect(f.native.write('workspace_1', '2', {
      expectedRevision: read.revision,
      changes: [{ id: 'edit.mode', value: 'magic' }],
    })).rejects.toThrow('Magic edit mode is not supported');
  } finally { await f.close(); }
});

test('a model role the project config sets is refused, and other role saves keep the shared layer', async () => {
  const root = await mkdtemp(join(tmpdir(), 'settings-roles-'));
  const cwd = join(root, 'workspace');
  const agentDirectory = join(root, 'agent');
  await mkdir(join(cwd, '.omp'), { recursive: true });
  await mkdir(agentDirectory, { recursive: true });
  await writeFile(join(cwd, '.omp', 'config.yml'), 'modelRoles:\n  plan: fixture/project-plan\n  commit: null\n');
  await writeFile(join(agentDirectory, 'config.yml'), 'modelRoles:\n  smol: fixture/global-smol\n  plan: fixture/global-plan\n  commit: fixture/global-commit\n');
  const settings = await Settings.loadIsolated({ cwd, agentDir: agentDirectory });
  const native = new NativeSettings(settings, agentDirectory);
  try {
    const read = await native.read('workspace_1', '1');
    const roles = read.settings.find(setting => setting.id === 'modelRoles')?.value as Record<string, unknown>;
    expect(roles).toMatchObject({ plan: 'fixture/project-plan', smol: 'fixture/global-smol', commit: 'fixture/global-commit' });
    await expect(native.write('workspace_1', '2', {
      expectedRevision: read.revision,
      changes: [{ id: 'modelRoles', value: 'fixture/not-a-record' }],
    })).rejects.toMatchObject({ status: 400 });
    const refused = native.write('workspace_1', '2', {
      expectedRevision: read.revision,
      changes: [{ id: 'modelRoles', value: { ...roles, plan: 'fixture/other' } }],
    });
    await expect(refused).rejects.toMatchObject({ status: 409 });
    await native.write('workspace_1', '2', {
      expectedRevision: read.revision,
      changes: [{ id: 'modelRoles', value: { ...roles, smol: 'fixture/new-smol', commit: 'fixture/new-commit' } }],
    });
    const stored = YAML.parse(await readFile(join(agentDirectory, 'config.yml'), 'utf8')) as { modelRoles: Record<string, unknown> };
    // The cleared project `commit` falls back to the shared one, so it saves;
    // the shared `plan` keeps its own value rather than the project's.
    expect(stored.modelRoles).toEqual({ smol: 'fixture/new-smol', plan: 'fixture/global-plan', commit: 'fixture/new-commit' });
  } finally {
    settings.cancelPendingSaves();
    await rm(root, { recursive: true, force: true });
  }
});
