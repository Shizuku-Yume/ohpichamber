import { afterAll, afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import type { MCPApplyResult, MCPServerConfig } from '@ohpichamber/agent-contract';
import { Window } from 'happy-dom';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser, document: browser.document, navigator: browser.navigator, localStorage: browser.localStorage,
  Node: browser.Node, Element: browser.Element, HTMLElement: browser.HTMLElement,
  HTMLInputElement: browser.HTMLInputElement, HTMLTextAreaElement: browser.HTMLTextAreaElement,
  Event: browser.Event, FocusEvent: browser.FocusEvent, CustomEvent: browser.CustomEvent,
  MutationObserver: browser.MutationObserver, ResizeObserver: browser.ResizeObserver,
  getComputedStyle: browser.getComputedStyle.bind(browser),
  requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser), IS_REACT_ACT_ENVIRONMENT: true,
});
const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(async () => Response.json({ home: '/test' }));
mock.module('@/hooks/useSettingsDirectory', () => ({ useSettingsDirectory: () => '/repo' }));
mock.module('./McpOAuthSignIn', () => ({ McpOAuthSignIn: () => null }));
const secretWrites: Array<{ value: string; persistedRevision: string }> = [];
const secretServerIds: string[] = [];
// DOM globals and canonical transport seams must exist before importing the editor.
const real = await import('@/api/canonicalClient');
mock.module('@/api/canonicalClient', () => ({
  ...real, canonicalClient: {
    resolveWorkspace: async () => ({ workspaceId: 'workspace', projectId: 'project', name: 'Workspace' }),
    writeWorkspaceMcpCredential: async (_workspaceId: string, serverId: string, request: { value: string; persistedRevision: string }) => {
      secretServerIds.push(serverId);
      secretWrites.push(request);
      return { workspaceId: 'workspace', serverId: 'tools', persistedRevision: '3', credentialRef: 'private_ref' };
    },
  }
}));
const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { useMcpConfigStore } = await import('@/stores/useMcpConfigStore');
const { useMcpStore } = await import('@/stores/useMcpStore');
const { McpPage } = await import('./McpPage');
const container = document.createElement('div');
document.body.appendChild(container);
let root: ReturnType<typeof createRoot>;
const server: MCPServerConfig = { serverId: 'tools', label: 'Tools', enabled: true, scope: 'project' as const, transport: { type: 'http', url: 'https://initial.test' } };
const applyResult = (servers: MCPServerConfig[]): MCPApplyResult => ({ kind: 'mcp', status: 'no-active-workers', outcome: 'applied', workers: [], configuration: { workspaceId: 'workspace', persistedRevision: '3', config: { servers } } });
beforeEach(() => {
  secretWrites.length = 0;
  secretServerIds.length = 0;
  root = createRoot(container);
  useMcpStore.getState().resetForRuntimeSwitch();
  useMcpConfigStore.setState({ selectedMcpName: 'tools', mcpDraft: null, serversByDirectory: { '/repo': [server] }, configurationsByDirectory: { '/repo': applyResult([server]).configuration } });
});
afterEach(async () => { await act(async () => root.unmount()); });
const edit = async (field: HTMLInputElement, value: string, blur = true) => {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (!setter) throw new Error('Missing input setter');
  await act(async () => { setter.call(field, value); field.dispatchEvent(new Event('input', { bubbles: true })); });
  if (blur) await act(async () => { field.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
};

test('a native catalog echo preserves a newer draft while serialized autosave is in flight', async () => {
  const writes: Array<{ value: string; finish: () => void }> = [];
  useMcpConfigStore.setState({
    updateMcp: async (_serverId, config) => {
      const result = Promise.withResolvers<{ ok: true; result: MCPApplyResult; outcome: 'applied' }>();
      writes.push({ value: config.transport?.type === 'http' ? config.transport.url : '', finish: () => result.resolve({ ok: true, result: applyResult([{ ...server, ...config }]), outcome: 'applied' }) });
      return result.promise;
    }
  });
  await act(async () => { root.render(<I18nProvider><McpPage /></I18nProvider>); });
  const field = container.querySelector<HTMLInputElement>('input[aria-label="Server URL"]');
  if (!field) throw new Error('Missing URL field');
  await edit(field, 'https://older.test');
  await edit(field, 'https://newer.test', false);
  expect(writes.map(write => write.value)).toEqual(['https://older.test']);
  await act(async () => { useMcpConfigStore.setState({ serversByDirectory: { '/repo': [{ ...server, transport: { type: 'http', url: 'https://older.test' } }] } }); });
  expect(field.value).toBe('https://newer.test');
  await act(async () => { writes[0].finish(); });
  expect(field.value).toBe('https://newer.test');
  await act(async () => { field.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
  expect(writes.map(write => write.value)).toEqual(['https://older.test', 'https://newer.test']);
  await act(async () => { writes[1].finish(); });
});

test('header values are written privately and only opaque references reach configuration', async () => {
  const configs: Array<Partial<MCPServerConfig>> = [];
  useMcpConfigStore.setState({ updateMcp: async (_serverId, config) => { configs.push(config); return { ok: true, result: applyResult([{ ...server, ...config }]), outcome: 'applied' }; } });
  await act(async () => { root.render(<I18nProvider><McpPage /></I18nProvider>); });
  const addVariable = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Add header');
  if (!addVariable) throw new Error('Missing add header control');
  await act(async () => { addVariable.dispatchEvent(new Event('click', { bubbles: true })); });
  const key = container.querySelector<HTMLInputElement>('input[aria-label="Key"]');
  const value = container.querySelector<HTMLInputElement>('input[aria-label="Value"]');
  if (!key || !value) throw new Error('Missing private credential fields');
  await edit(key, 'X-Api-Key', false); await edit(value, 'never-in-config', false);
  const save = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Save Changes');
  if (!save) throw new Error('Missing credential save');
  await act(async () => { save.dispatchEvent(new Event('click', { bubbles: true })); });
  expect(secretWrites).toEqual([{ value: 'never-in-config', persistedRevision: '3' }]);
  expect(configs[0].transport).toEqual({ type: 'http', url: 'https://initial.test', headerCredentialRefs: { 'X-Api-Key': 'private_ref' } });
  expect(JSON.stringify(configs)).not.toContain('never-in-config');
  expect(container.querySelector<HTMLInputElement>('input[aria-label="Value"]')).toBeNull();
});

test('standard imports prefill private rows and save only opaque credential references', async () => {
  const configs: Array<Partial<MCPServerConfig>> = [];
  const boundServerIds: string[] = [];
  useMcpConfigStore.setState({
    selectedMcpName: 'new-tools', mcpDraft: { ...server, serverId: 'new-tools' },
    createMcp: async config => { configs.push(config); return { ok: true, result: applyResult([config]), outcome: 'applied' }; },
    updateMcp: async (serverId, config) => { boundServerIds.push(serverId); configs.push(config); return { ok: true, result: applyResult([{ ...server, ...config }]), outcome: 'applied' }; },
  });
  await act(async () => { root.render(<I18nProvider><McpPage /></I18nProvider>); });
  const open = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('Import from JSON snippet'));
  if (!open) throw new Error('Missing import control');
  await act(async () => { open.click(); });
  const textarea = document.querySelector('textarea');
  const setter = Object.getOwnPropertyDescriptor(browser.HTMLTextAreaElement.prototype, 'value')?.set;
  if (!textarea || !setter) throw new Error('Missing import input');
  await act(async () => {
    setter.call(textarea, JSON.stringify({ mcpServers: { Imported: { url: 'https://imported.test', headers: { 'X-Api-Key': 'import-private' }, timeout: 45000 } } }));
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const confirm = [...document.querySelectorAll('button')].find(button => button.textContent === 'Import');
  if (!confirm) throw new Error('Missing import confirmation');
  await act(async () => { confirm.click(); });
  expect(container.querySelector<HTMLInputElement>('input[aria-label="Value"]')?.value).toBe('import-private');
  expect(secretWrites).toEqual([]);
  expect(container.querySelector<HTMLInputElement>('input[aria-label="Value"]')?.disabled).toBe(true);
  const name = [...container.querySelectorAll('input')].find(input => input.value === 'new-tools');
  if (!name) throw new Error('Missing server name');
  await edit(name, 'renamed-tools', false);
  const create = [...container.querySelectorAll('button')].find(button => button.textContent === 'Create');
  if (!create) throw new Error('Missing create control');
  await act(async () => { create.click(); });
  expect(secretWrites).toEqual([]);
  expect(configs[0].serverId).toBe('renamed-tools');
  const save = [...container.querySelectorAll('button')].find(button => button.textContent === 'Save Changes');
  if (!save) throw new Error('Missing credential save');
  await act(async () => { save.click(); });
  expect(secretWrites).toEqual([{ value: 'import-private', persistedRevision: '3' }]);
  expect(secretServerIds).toEqual(['renamed-tools']);
  expect(boundServerIds).toEqual(['renamed-tools']);
  expect(configs.at(-1)?.transport).toEqual({ type: 'http', url: 'https://imported.test', headerCredentialRefs: { 'X-Api-Key': 'private_ref' } });
  expect(JSON.stringify(configs)).not.toContain('import-private');
});

test('imported API_KEY credentials use the normal private save path', async () => {
  const configs: Array<Partial<MCPServerConfig>> = [];
  useMcpConfigStore.setState({
    selectedMcpName: 'new-env', mcpDraft: { ...server, serverId: 'new-env' },
    createMcp: async config => { configs.push(config); return { ok: true, result: applyResult([config]), outcome: 'applied' }; },
    updateMcp: async (_serverId, config) => { configs.push(config); return { ok: true, result: applyResult([{ ...server, ...config }]), outcome: 'applied' }; },
  });
  await act(async () => { root.render(<I18nProvider><McpPage /></I18nProvider>); });
  const open = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('Import from JSON snippet'));
  if (!open) throw new Error('Missing import control');
  await act(async () => { open.click(); });
  const textarea = document.querySelector('textarea');
  const setter = Object.getOwnPropertyDescriptor(browser.HTMLTextAreaElement.prototype, 'value')?.set;
  if (!textarea || !setter) throw new Error('Missing import input');
  await act(async () => {
    setter.call(textarea, JSON.stringify({ mcpServers: { Imported: { command: 'node', env: { API_KEY: 'private-api-key' } } } }));
    textarea.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const confirm = [...document.querySelectorAll('button')].find(button => button.textContent === 'Import');
  if (!confirm) throw new Error('Missing import confirmation');
  await act(async () => { confirm.click(); });
  const create = [...container.querySelectorAll('button')].find(button => button.textContent === 'Create');
  if (!create) throw new Error('Missing create control');
  await act(async () => { create.click(); });
  const save = [...container.querySelectorAll('button')].find(button => button.textContent === 'Save Changes');
  if (!save) throw new Error('Missing credential save');
  await act(async () => { save.click(); });
  expect(secretWrites).toEqual([{ value: 'private-api-key', persistedRevision: '3' }]);
  expect(configs.at(-1)?.transport).toEqual({ type: 'stdio', command: 'node', args: [], envCredentialRefs: { API_KEY: 'private_ref' } });
  expect(JSON.stringify(configs)).not.toContain('private-api-key');
});

test('worker apply failures remain visible even though persistence succeeded', async () => {
  const result: MCPApplyResult = { ...applyResult([server]), status: 'failed', outcome: 'saved-not-connected', workers: [{ worker: { rootSessionId: 'root', workspaceId: 'workspace', workerGeneration: 'generation' }, outcome: 'failed', revisions: { runtimeStatus: 'unavailable', appliedRevision: null, catalogRevision: '0' }, error: { code: 'MCP_APPLY_FAILED', detail: 'The worker could not connect.', retryable: true } }] };
  useMcpConfigStore.setState({ applyResultsByDirectory: { '/repo': result }, errorsByDirectory: { '/repo': 'Runtime application incomplete.' } });
  await act(async () => { root.render(<I18nProvider><McpPage /></I18nProvider>); });
  expect(container.querySelector('[role="alert"]')?.textContent).toContain('Runtime application incomplete.');
  expect(container.querySelector('[role="status"]')?.textContent).toContain('The worker could not connect.');
});

test('status badge renders shared SettingsCardPill tones for connected and failed states', async () => {
  useMcpStore.setState({
    byDirectory: {
      '/repo': {
        tools: {
          configuration: server,
          catalogs: [{
            runtimeStatus: 'ready',
            appliedRevision: '3',
            catalogRevision: '3',
            worker: { rootSessionId: 'root', workspaceId: 'workspace', workerGeneration: 'gen' },
            activeServers: ['tools'],
            tools: [],
          }],
        },
      },
    },
  });
  await act(async () => { root.render(<I18nProvider><McpPage /></I18nProvider>); });
  const connectedPills = Array.from(container.querySelectorAll('span.rounded-full'));
  expect(connectedPills.length).toBeGreaterThanOrEqual(2);
  expect(connectedPills.every((pill) => pill.className.includes('max-w-40') && pill.textContent === 'Connected')).toBe(true);

  useMcpStore.setState({
    byDirectory: {
      '/repo': {
        tools: {
          configuration: server,
          catalogs: [{
            runtimeStatus: 'unavailable',
            appliedRevision: null,
            catalogRevision: '0',
            worker: { rootSessionId: 'root', workspaceId: 'workspace', workerGeneration: 'gen' },
            activeServers: [],
            tools: [],
          }],
        },
      },
    },
  });
  await act(async () => { root.render(<I18nProvider><McpPage /></I18nProvider>); });
  const failedPills = Array.from(container.querySelectorAll('span.rounded-full'));
  expect(failedPills.length).toBeGreaterThanOrEqual(2);
  expect(failedPills.every((pill) => pill.className.includes('max-w-40') && pill.textContent === 'Failed')).toBe(true);
});

test('detecting a server URL preserves the command draft across tabs without creating or saving', async () => {
  const writes: string[] = [];
  const { createMcp, updateMcp } = useMcpConfigStore.getState();
  useMcpConfigStore.setState({
    selectedMcpName: 'draft',
    mcpDraft: { ...server, serverId: 'draft', transport: { type: 'stdio', command: 'example', args: ['--flag'] } },
    createMcp: async (config) => { writes.push(config.serverId); return { ok: false, error: 'Unexpected create' }; },
    updateMcp: async (id) => { writes.push(id); return { ok: false, error: 'Unexpected update' }; },
  });
  await act(async () => { root.render(<I18nProvider><McpPage /></I18nProvider>); });
  const command = container.querySelector('textarea');
  const setter = Object.getOwnPropertyDescriptor(browser.HTMLTextAreaElement.prototype, 'value')?.set;
  if (!command || !setter) throw new Error('Missing command editor');
  await act(async () => {
    setter.call(command, 'https://example.test/mcp');
    command.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(container.querySelector<HTMLInputElement>('input[aria-label="Server URL"]')?.value).toBe('https://example.test/mcp');
  const localTab = container.querySelector<HTMLElement>('[data-sortable-tab-id="local"] [role="tab"]');
  if (!localTab) throw new Error('Missing command tab');
  await act(async () => localTab.click());
  expect(container.querySelector('textarea')?.value).toBe('example\n--flag');
  expect(writes).toEqual([]);
  expect(secretWrites).toEqual([]);
  useMcpConfigStore.setState({ createMcp, updateMcp });
});

test('unmanaged servers render read-only indicator and all fields are disabled/noninteractive without mutation controls', async () => {
  const unmanagedServer: MCPServerConfig = {
    serverId: 'unmanaged-tool',
    label: 'Unmanaged Tool',
    enabled: true,
    managed: false,
    scope: 'project' as const,
    transport: { type: 'stdio', command: 'unmanaged-binary', args: ['--serve'] },
  };
  useMcpConfigStore.setState({
    selectedMcpName: 'unmanaged-tool',
    serversByDirectory: { '/repo': [unmanagedServer] },
    configurationsByDirectory: { '/repo': applyResult([unmanagedServer]).configuration },
  });

  await act(async () => { root.render(<I18nProvider><McpPage /></I18nProvider>); });

  // Notice banner is rendered
  expect(container.textContent).toContain('unmanaged native MCP configuration file and is read-only');

  // Input for label is disabled and readOnly
  const labelInput = container.querySelector<HTMLInputElement>('input[aria-label="Server name"]');
  expect(labelInput?.disabled).toBe(true);
  expect(labelInput?.readOnly).toBe(true);

  // Checkbox row for enabled is disabled
  const checkboxRow = container.querySelector('[aria-disabled="true"]');
  expect(checkboxRow).not.toBeNull();

  // Command textarea is disabled and readOnly
  const textarea = container.querySelector<HTMLTextAreaElement>('textarea');
  expect(textarea?.disabled).toBe(true);
  expect(textarea?.readOnly).toBe(true);

  // Delete button is not present
  expect(container.querySelector('button[aria-label="Delete"]')).toBeNull();
});

afterAll(() => { fetchSpy.mockRestore(); browser.close(); });
