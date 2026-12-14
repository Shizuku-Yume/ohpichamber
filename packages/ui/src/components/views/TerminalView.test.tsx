import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';

import type { TerminalAPI, TerminalHandlers } from '@/lib/api/types';
import { useTerminalStore } from '@/stores/useTerminalStore';

let effectiveDirectory = '/repo';
let lightTheme = false;
type ViewportProps = React.ComponentProps<typeof import('@/components/terminal/TerminalViewport').TerminalViewport>;
const openContextPreviewCalls: Array<[string, string]> = [];
type CreateSessionOptions = { cwd: string; cols: number; rows: number };
const createSessionCalls: CreateSessionOptions[] = [];
let viewportAutoResize = true;
const viewportResizes = new Map<string, (cols: number, rows: number) => void>();
const connectCalls: string[] = [];
const inputCalls: string[] = [];
const ensureDirectoryCalls: string[] = [];
const openContextPreview = (directory: string, url: string) => {
  openContextPreviewCalls.push([directory, url]);
};
const createSession = async (options: CreateSessionOptions) => {
  createSessionCalls.push(options);
  return { sessionId: 'unused', cols: 80, rows: 24, status: 'running' as const };
};
let connectBehavior: (sessionId: string, handlers: TerminalHandlers) => { close: () => void } = () => ({ close: () => undefined });
const updateAppearance: NonNullable<TerminalAPI['updateAppearance']> = async () => undefined;
const restartSession: NonNullable<TerminalAPI['restartSession']> = async () => ({
  sessionId: 'restarted', cols: 100, rows: 30, status: 'running',
});
const terminalRuntime = {
  createSession,
  sendInput: async (_sessionId: string, data: string) => { inputCalls.push(data); },
  resize: async () => undefined,
  close: async () => undefined,
  updateAppearance,
  restartSession,
  connect: (sessionId: string, handlers: TerminalHandlers) => {
    connectCalls.push(sessionId);
    return connectBehavior(sessionId, handlers);
  },
};
const runtimeApis = {
  runtime: { platform: 'web' as const },
  terminal: terminalRuntime,
};
const i18n = { t: (key: string) => key };
let deviceInfo = { isMobile: false, isTablet: false, hasTouchOnlyPointer: false };
const pasteClipboardCalls: string[] = [];

// The two fields the view reads: a selected session, or an open draft and what it waits for.
type SessionUiState = {
  currentSessionId: string | null;
  newSessionDraft: { open: boolean; pendingWorktreeRequestId: string | null } | null;
};

const sessionUiState: SessionUiState = {
  currentSessionId: 'session-1',
  newSessionDraft: null,
};

const useSessionUIStoreMock = <T,>(selector: (state: typeof sessionUiState) => T): T => selector(sessionUiState);


const { useUIStore } = await import('@/stores/useUIStore');
const { resetUIStore } = await import('@/stores/test-support/uiStore');

const resetUIStoreWithDefaults = (): void => {
  resetUIStore();
  useUIStore.setState({
    terminalCloseOnExit: true,
    terminalFontSize: 14,
    terminalShell: 'zsh',
    terminalLoginShells: ['zsh'],
    showTerminalQuickKeysOnDesktop: false,
    openContextPreview,
  });
};

mock.module('@/sync/session-ui-store', () => ({ useSessionUIStore: useSessionUIStoreMock }));
mock.module('@/hooks/useEffectiveDirectory', () => ({ useEffectiveDirectory: () => effectiveDirectory }));
mock.module('@/hooks/useRuntimeAPIs', () => ({
  useRuntimeAPIs: () => runtimeApis,
}));
mock.module('@/contexts/useThemeSystem', () => ({
  useThemeSystem: () => ({
    currentTheme: {
      metadata: { variant: lightTheme ? 'light' : 'dark' },
      colors: {
        surface: {
          background: lightTheme ? '#fff' : '#000',
          muted: '#111',
          elevatedForeground: '#fff',
        },
        syntax: {
          base: { foreground: lightTheme ? '#222' : '#fff' },
          function: '#7dd3fc',
          keyword: '#c084fc',
          type: '#67e8f9',
          comment: '#6b7280',
        },
        interactive: {
          cursor: '#fff',
          selection: '#334155',
          selectionForeground: '#fff',
        },
        status: {
          error: '#f87171',
          success: '#4ade80',
          warning: '#fbbf24',
        },
      },
    },
  }),
}));
mock.module('@/hooks/useFontPreferences', () => ({ useFontPreferences: () => ({ monoFont: 'geist-mono' }) }));
mock.module('@/lib/device', () => ({
  useDeviceInfo: () => deviceInfo,
  useTabletLayout: () => ({ enabled: false, roomyForPanels: false }),
}));
mock.module('@/stores/useInlineCommentDraftStore', () => ({ useInlineCommentDraftStore: () => ({ addDraft: () => undefined }) }));
mock.module('@/components/terminal/TerminalViewport', () => ({
  TerminalViewport: React.forwardRef(function TerminalViewportMock(
    { sessionKey, chunks, isVisible, onInput, onReply, onResize, theme, fontSize }: ViewportProps,
    ref: React.ForwardedRef<{ focus: () => void; fit: () => void; getSelection: () => null; pasteClipboard: () => Promise<void> }>,
  ) {
    React.useImperativeHandle(ref, () => ({
      focus: () => undefined,
      fit: () => undefined,
      getSelection: () => null,
      pasteClipboard: async () => { pasteClipboardCalls.push(sessionKey); },
    }), [sessionKey]);
    // A real surface reports its fitted grid once it is visible; a visible tab
    // spawns its shell only after that report.
    React.useEffect(() => {
      viewportResizes.set(sessionKey, onResize);
      if (isVisible && viewportAutoResize) onResize(100, 30);
      return () => { viewportResizes.delete(sessionKey); };
    }, [isVisible, onResize, sessionKey]);

    return React.createElement('div', {
      'data-terminal-viewport': 'true',
      'data-session-key': sessionKey,
      'data-font-size': String(fontSize),
      'data-background': theme.background,
      'data-visible': String(isVisible),
      'data-chunk-count': String(chunks.length),
      onKeyDown: (event: React.KeyboardEvent) => onInput(event.key),
      onDoubleClick: () => onReply('\x1b[1;1R'),
    });
  }),
}));
mock.module('@/components/icon/Icon', () => ({
  Icon: ({ name, className }: { name: string; className?: string }) => React.createElement('span', { 'data-icon': name, className }),
}));
mock.module('@/components/ui/sortable-tabs-strip', () => ({
  SortableTabsStrip: ({ items, onClose }: { items: Array<{ id: string; label: string; icon?: React.ReactNode }>; onClose?: (id: string) => void }) => React.createElement(
    'div',
    { 'data-tabs-strip': 'terminal' },
    items.map((item) => React.createElement(
      'div',
      { key: item.id, 'data-tab-id': item.id },
      item.icon,
      React.createElement('span', { 'data-tab-label': item.id }, item.label),
      React.createElement('button', { type: 'button', 'data-tab-close': item.id, onClick: () => onClose?.(item.id) }),
    )),
  ),
}));
mock.module('@/lib/i18n', () => ({ useI18n: () => i18n }));

const { TerminalView } = await import('./TerminalView');

const ensureDirectorySpy = (directory: string) => {
  ensureDirectoryCalls.push(directory);
  useTerminalStore.setState((state) => {
    if (state.sessions.get(directory)) return state;

    const tab = {
      id: `spy-tab-${directory}`,
      terminalSessionId: null,
      lifecycle: 'idle' as const,
      purpose: { type: 'terminal' as const },
      label: 'Terminal',
      iconKey: null,
      isConnecting: false,
      createdAt: Date.now(),
      previewUrl: null,
      previewAutoOpened: false,
      previewUrlLocked: false,
    };

    const sessions = new Map(state.sessions);
    sessions.set(directory, { tabs: [tab], activeTabId: tab.id });
    return { sessions };
  });
};

const flushEffects = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
};

const bufferEntryKey = (directory: string, tabId: string) => `${directory}\u0000${tabId}`;
const readBufferContent = (directory: string, tabId: string) => useTerminalStore.getState().getBuffer(directory, tabId).chunks.map((chunk) => chunk.data).join('');

describe('TerminalView project action tab indicator', () => {
  let windowInstance: Window;
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    resetUIStoreWithDefaults();
    effectiveDirectory = '/repo';
    lightTheme = false;
    viewportAutoResize = true;
    viewportResizes.clear();
    openContextPreviewCalls.length = 0;
    createSessionCalls.length = 0;
    connectCalls.length = 0;
    inputCalls.length = 0;
    ensureDirectoryCalls.length = 0;
    connectBehavior = () => ({ close: () => undefined });
    deviceInfo = { isMobile: false, isTablet: false, hasTouchOnlyPointer: false };
    pasteClipboardCalls.length = 0;
    windowInstance = new Window({ url: 'http://localhost/' });
    Object.assign(globalThis, {
      window: windowInstance,
      document: windowInstance.document,
      navigator: windowInstance.navigator,
      HTMLElement: windowInstance.HTMLElement,
      Element: windowInstance.Element,
      Node: windowInstance.Node,
      Event: windowInstance.Event,
      KeyboardEvent: windowInstance.KeyboardEvent,
      MouseEvent: windowInstance.MouseEvent,
      ResizeObserver: class {
        observe() { }
        disconnect() { }
      },
      IS_REACT_ACT_ENVIRONMENT: true,
    });

    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);

    useTerminalStore.getState().clearAll();
    useTerminalStore.setState({ ensureDirectory: ensureDirectorySpy });
    useTerminalStore.getState().ensureDirectory('/repo');

    const interactiveTabId = useTerminalStore.getState().getDirectoryState('/repo')!.tabs[0]!.id;
    useTerminalStore.getState().setTabLabel('/repo', interactiveTabId, 'Interactive');

    const runningActionTabId = useTerminalStore.getState().createTab('/repo');
    useTerminalStore.getState().setTabLabel('/repo', runningActionTabId, 'Build');
    useTerminalStore.getState().setTabIconKey('/repo', runningActionTabId, 'build');
    useTerminalStore.getState().setTabPurpose('/repo', runningActionTabId, { type: 'project-action', actionId: 'build', executionId: 'exec-running' });
    useTerminalStore.getState().setTabLifecycle('/repo', runningActionTabId, 'running');

    const exitedActionTabId = useTerminalStore.getState().createTab('/repo');
    useTerminalStore.getState().setTabLabel('/repo', exitedActionTabId, 'Deploy');
    useTerminalStore.getState().setTabIconKey('/repo', exitedActionTabId, 'play');
    useTerminalStore.getState().setTabPurpose('/repo', exitedActionTabId, { type: 'project-action', actionId: 'deploy', executionId: 'exec-exited' });
    useTerminalStore.getState().setTabLifecycle('/repo', exitedActionTabId, 'exited');
    ensureDirectoryCalls.length = 0;
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    useTerminalStore.getState().clearAll();
    sessionUiState.currentSessionId = 'session-1';
    sessionUiState.newSessionDraft = null;
  });

  test.each(['snapshot', 'exit'] as const)('keeps reply command output and its selected tab after %s with close-on-exit enabled', async (completion) => {
    const store = useTerminalStore.getState();
    const tabId = store.createTab('/repo');
    store.setTabSessionId('/repo', tabId, 'reply-command', { mode: 'command' });
    store.setTabLifecycle('/repo', tabId, 'running');
    store.setActiveTab('/repo', tabId);
    let stream: TerminalHandlers | undefined;
    connectBehavior = (_sessionId, handlers) => { stream = handlers; return { close: () => undefined }; };

    await act(async () => root.render(React.createElement(TerminalView, { visible: true })));
    const attached = stream;
    if (!attached) throw new Error('command did not attach');
    await act(async () => {
      attached.onEvent({ type: 'snapshot', status: completion === 'snapshot' ? 'exited' : 'running', data: 'TERMINAL_OK\r\n', sequence: 1 });
      if (completion === 'exit') attached.onEvent({ type: 'exit', exitCode: 0 });
    });
    await flushEffects();

    expect(store.getActiveTab('/repo')).toMatchObject({ id: tabId, mode: 'command', lifecycle: 'exited' });
    expect(readBufferContent('/repo', tabId)).toContain('TERMINAL_OK');
    expect(host.querySelector('[data-terminal-viewport][data-visible="true"]')?.getAttribute('data-session-key')).toContain(tabId);
    expect(createSessionCalls).toEqual([]);
    expect(host.querySelector<HTMLButtonElement>('[aria-label="terminalView.actions.restart"]')?.disabled).toBe(true);
  });

  test('a missing reply command session stays exited instead of spawning an interactive shell', async () => {
    const store = useTerminalStore.getState();
    const tabId = store.createTab('/repo');
    store.setTabSessionId('/repo', tabId, 'missing-command', { mode: 'command' });
    store.setTabLifecycle('/repo', tabId, 'running');
    store.appendToBuffer('/repo', tabId, 'retained command output');
    store.setActiveTab('/repo', tabId);
    let stream: TerminalHandlers | undefined;
    connectBehavior = (_sessionId, handlers) => { stream = handlers; return { close: () => undefined }; };
    await act(async () => root.render(React.createElement(TerminalView, { visible: true })));
    const attached = stream;
    if (!attached) throw new Error('command did not attach');
    await act(async () => attached.onError?.(Object.assign(new Error('gone'), { code: 'SESSION_NOT_FOUND' }), true));
    await flushEffects();

    expect(store.getActiveTab('/repo')).toMatchObject({ id: tabId, mode: 'command', lifecycle: 'exited', terminalSessionId: null });
    expect(readBufferContent('/repo', tabId)).toBe('retained command output');
    expect(createSessionCalls).toEqual([]);
  });

  test('interactive sessions still close on exit when enabled', async () => {
    const store = useTerminalStore.getState();
    const tabId = store.getActiveTab('/repo')!.id;
    store.setTabSessionId('/repo', tabId, 'interactive-session');
    store.setTabLifecycle('/repo', tabId, 'running');
    let stream: TerminalHandlers | undefined;
    connectBehavior = (_sessionId, handlers) => { stream = handlers; return { close: () => undefined }; };
    await act(async () => root.render(React.createElement(TerminalView, { visible: true })));
    const attached = stream;
    if (!attached) throw new Error('interactive terminal did not attach');
    await act(async () => attached.onEvent({ type: 'exit', exitCode: 0 }));
    expect(store.getDirectoryState('/repo')?.tabs.some(tab => tab.id === tabId)).toBe(false);
  });

  test('closing the last tab closes the surface instead of only replacing the tab', async () => {
    effectiveDirectory = '/solo';
    useTerminalStore.getState().ensureDirectory('/solo');
    let lastTabClosedCalls = 0;
    const onLastTabClosed = () => { lastTabClosedCalls += 1; };

    await act(async () => {
      root.render(React.createElement(TerminalView, { visible: false, onLastTabClosed }));
    });
    const [onlyTab] = useTerminalStore.getState().getDirectoryState('/solo')!.tabs;
    await act(async () => {
      host.querySelector<HTMLElement>(`[data-tab-close="${onlyTab!.id}"]`)?.click();
    });
    await flushEffects();

    expect(lastTabClosedCalls).toBe(1);
  });

  test('closing one of several tabs keeps the surface open', async () => {
    let lastTabClosedCalls = 0;
    const onLastTabClosed = () => { lastTabClosedCalls += 1; };

    await act(async () => {
      root.render(React.createElement(TerminalView, { visible: false, onLastTabClosed }));
    });
    const [firstTab] = useTerminalStore.getState().getDirectoryState('/repo')!.tabs;
    await act(async () => {
      host.querySelector<HTMLElement>(`[data-tab-close="${firstTab!.id}"]`)?.click();
    });
    await flushEffects();

    expect(lastTabClosedCalls).toBe(0);
    expect(useTerminalStore.getState().getDirectoryState('/repo')!.tabs).toHaveLength(2);
  });

  test('shows the shared spinner while a project action starts, runs or stops, and its own icon otherwise', async () => {
    await act(async () => {
      root.render(React.createElement(TerminalView, { visible: false }));
    });

    const tabs = Array.from(host.querySelectorAll('[data-tab-id]'));
    expect(tabs).toHaveLength(3);

    const tab = (label: string) => tabs.find((entry) => entry.querySelector('[data-tab-label]')?.textContent === label);

    expect(tab('Interactive')?.querySelector('[data-icon]')?.getAttribute('data-icon')).toBe('terminal-box');
    expect(tab('Build')?.querySelector('[data-spinner]')).not.toBeNull();
    expect(tab('Deploy')?.querySelector('[data-icon]')?.getAttribute('data-icon')).toBe('play');
    expect(host.querySelectorAll('.animate-spin').length).toBe(0);

    const buildTabId = useTerminalStore.getState().getDirectoryState('/repo')!.tabs.find((entry) => entry.label === 'Build')!.id;
    await act(async () => {
      useTerminalStore.getState().setTabLifecycle('/repo', buildTabId, 'stopping');
    });

    expect(host.querySelectorAll('[data-spinner]').length).toBe(1);
  });

  test('offers Paste next to Copy only on touch terminals and pastes into the active tab', async () => {
    await act(async () => {
      root.render(React.createElement(TerminalView, { visible: false }));
    });
    expect(host.querySelector('[aria-label="terminalView.actions.copySelection"]')).not.toBeNull();
    expect(host.querySelector('[aria-label="terminalView.actions.paste"]')).toBeNull();

    deviceInfo = { isMobile: true, isTablet: false, hasTouchOnlyPointer: true };
    await act(async () => {
      root.render(React.createElement(TerminalView, { visible: true }));
    });
    await flushEffects();
    const paste = host.querySelector<HTMLButtonElement>('[aria-label="terminalView.actions.paste"]');
    expect(paste?.previousElementSibling?.getAttribute('aria-label')).toBe('terminalView.actions.copySelection');
    expect(paste?.querySelector('[data-icon]')?.getAttribute('data-icon')).toBe('clipboard');

    const activeTabId = useTerminalStore.getState().getDirectoryState('/repo')!.activeTabId;
    await act(async () => { paste?.click(); });
    expect(pasteClipboardCalls).toEqual([`/repo::${activeTabId}`]);
  });

  test('reclaims toolbar and padding space without hiding terminal output or quick keys', async () => {
    const getStyle = (element: HTMLElement) => window.getComputedStyle(element);
    const style = document.createElement('style');
    style.textContent = readFileSync(new URL('../../styles/mobile.css', import.meta.url), 'utf8');
    document.head.append(style);
    document.documentElement.classList.add('oc-capacitor-app', 'oc-platform-android', 'oc-keyboard-open');
    windowInstance.happyDOM.setViewport({ height: 122 });
    host.classList.add('oc-mobile-workspace-terminal');
    deviceInfo = { isMobile: true, isTablet: false, hasTouchOnlyPointer: true };

    await act(async () => root.render(<TerminalView visible />));
    await flushEffects();

    const toolbar = host.querySelector('[data-tabs-strip="terminal"]')!.parentElement!.parentElement!;
    const viewport = host.querySelector<HTMLElement>('[data-terminal-viewport][data-visible="true"]')!;
    const output = viewport.parentElement!.parentElement!;
    const keys = host.querySelector<HTMLElement>('.oc-terminal-quick-keys')!;
    expect(getStyle(toolbar).display).toBe('none');
    expect(getStyle(viewport).display).not.toBe('none');
    expect(getStyle(output).paddingTop).toBe('0px');
    expect(getStyle(output).paddingBottom).toBe('0px');
    expect(getStyle(keys).display).not.toBe('none');
    expect(getStyle(keys).paddingBottom).toBe('6px');
  });

  test('uses the explicit terminal directory for terminal tabs and session creation while preview ownership stays on the host directory', async () => {
    effectiveDirectory = '/repo-worktree';
    useTerminalStore.getState().ensureDirectory('/repo-worktree');
    const worktreeTabId = useTerminalStore.getState().getDirectoryState('/repo-worktree')!.tabs[0]!.id;
    useTerminalStore.getState().setTabLabel('/repo-worktree', worktreeTabId, 'Worktree Terminal');

    const repoTabId = useTerminalStore.getState().getDirectoryState('/repo')!.tabs[0]!.id;
    useTerminalStore.getState().setTabLabel('/repo', repoTabId, 'Repo Terminal');
    useTerminalStore.getState().setTabPreviewUrl('/repo', repoTabId, 'https://preview.example.test');

    await act(async () => {
      root.render(React.createElement(TerminalView, { visible: true, directory: '/repo' }));
    });

    const tabLabels = Array.from(host.querySelectorAll('[data-tab-label]')).map((node) => node.textContent);
    expect(tabLabels).toContain('Repo Terminal');
    expect(tabLabels).not.toContain('Worktree Terminal');
    expect(createSessionCalls.length).toBe(1);
    expect(createSessionCalls[0]?.cwd).toBe('/repo');

    const previewButton = host.querySelector<HTMLElement>('[title="terminalView.preview.openTitle"]');
    expect(previewButton).not.toBeNull();
    previewButton?.click();
    expect(openContextPreviewCalls).toEqual([['/repo-worktree', 'https://preview.example.test']]);
  });

  test('keeps the existing context-directory behavior when no explicit terminal directory is provided', async () => {
    effectiveDirectory = '/repo-worktree';
    useTerminalStore.getState().ensureDirectory('/repo-worktree');
    const worktreeTabId = useTerminalStore.getState().getDirectoryState('/repo-worktree')!.tabs[0]!.id;
    useTerminalStore.getState().setTabLabel('/repo-worktree', worktreeTabId, 'Worktree Terminal');

    await act(async () => {
      root.render(React.createElement(TerminalView, { visible: true }));
    });

    const tabLabels = Array.from(host.querySelectorAll('[data-tab-label]')).map((node) => node.textContent);
    expect(tabLabels).toContain('Worktree Terminal');
    expect(createSessionCalls.length).toBe(1);
    expect(createSessionCalls[0]?.cwd).toBe('/repo-worktree');
  });

  test('treats an explicit terminal target with no terminal state as an inert reveal', async () => {
    effectiveDirectory = '/repo-worktree';
    useTerminalStore.getState().ensureDirectory('/repo-worktree');

    await act(async () => {
      root.render(React.createElement(TerminalView, { visible: true, directory: '/missing-repo' }));
    });

    expect(ensureDirectoryCalls).not.toContain('/missing-repo');
    expect(createSessionCalls.length).toBe(0);
    expect(host.querySelector('[data-tabs-strip="terminal"]')).toBeNull();
    expect(host.querySelector('[data-terminal-viewport="true"]')).toBeNull();
  });

  test('includes the terminal directory in the viewport identity key', async () => {
    effectiveDirectory = '/repo-worktree';
    useTerminalStore.getState().ensureDirectory('/repo-worktree');

    useTerminalStore.setState((state) => {
      const repoTab = state.sessions.get('/repo')!.tabs[0]!;
      const sessions = new Map(state.sessions);
      sessions.set('/repo-worktree', {
        tabs: [{ ...repoTab, label: 'Mirrored Terminal' }],
        activeTabId: repoTab.id,
      });
      return { sessions };
    });

    await act(async () => {
      root.render(React.createElement(TerminalView, { visible: true }));
    });
    const contextKey = host.querySelector('[data-terminal-viewport="true"]')!.getAttribute('data-session-key');

    await act(async () => {
      root.render(React.createElement(TerminalView, { visible: true, directory: '/repo' }));
    });
    const targetKey = host.querySelector('[data-terminal-viewport="true"]')!.getAttribute('data-session-key');

    expect(contextKey).not.toBe(targetKey);
    expect(contextKey).toContain('/repo-worktree');
    expect(targetKey).toContain('/repo');
  });

  test('desktop quick keys consume modifiers once and stop intercepting keys when hidden', async () => {
    const store = useTerminalStore.getState();
    store.setTabSessionId('/repo', store.getActiveTab('/repo')!.id, 'interactive');
    useUIStore.setState({ showTerminalQuickKeysOnDesktop: true });
    connectBehavior = (_sessionId, handlers) => {
      handlers.onEvent({ type: 'snapshot', status: 'running', data: '$ ' });
      return { close: () => undefined };
    };
    await act(async () => root.render(<TerminalView visible />));
    const click = (label: string) => act(async () => {
      const button = Array.from(host.querySelectorAll('button')).find(item => item.textContent?.includes('terminalView.quickKeys.' + label));
      if (!button) throw new Error('Missing quick key: ' + label);
      button.click();
    });
    const keyDown = (key: string) => act(async () => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }));
    });
    await click('controlModifierAria');
    await keyDown('c');
    await keyDown('c');
    await click('altModifierAria');
    await click('arrowRightAria');
    await click('arrowRightAria');
    await click('tabAria');
    await click('enterAria');
    await click('escape');
    await click('controlModifierAria');
    await act(async () => useUIStore.setState({ showTerminalQuickKeysOnDesktop: false }));
    await keyDown('d');
    expect(inputCalls).toEqual(['\x03', '\x1b[1;3C', '\x1b[C', '\t', '\r', '\x1b']);
    expect(connectCalls).toEqual(['interactive']);
  });

  test('font and theme changes update mounted tabs and the active PTY without reconnecting', async () => {
    const store = useTerminalStore.getState();
    store.setTabSessionId('/repo', store.getActiveTab('/repo')!.id, 'interactive');
    const appearance = spyOn(terminalRuntime, 'updateAppearance');
    try {
      await act(async () => root.render(<TerminalView visible />));
      const viewports = Array.from(host.querySelectorAll('[data-terminal-viewport]'));
      expect(viewports.length).toBeGreaterThan(1);
      lightTheme = true;
      await act(async () => useUIStore.setState({ terminalFontSize: 18 }));
      expect(Array.from(host.querySelectorAll('[data-terminal-viewport]'))).toEqual(viewports);
      for (const viewport of viewports) {
        expect(viewport.getAttribute('data-font-size')).toBe('18');
        expect(viewport.getAttribute('data-background')).toBe('#fff');
      }
      expect(appearance).toHaveBeenLastCalledWith('interactive', {
        themeMode: 'light', terminalBackground: '#fff', terminalForeground: '#222',
      }, '/repo');
      expect(connectCalls).toEqual(['interactive']);
    } finally { appearance.mockRestore(); }
  });

  test('a failed restart reconnects the original PTY and retains the tab and its fitted size', async () => {
    const store = useTerminalStore.getState();
    const tab = store.getActiveTab('/repo')!;
    store.setTabSessionId('/repo', tab.id, 'original');
    const restart = spyOn(terminalRuntime, 'restartSession').mockRejectedValueOnce(new Error('restart refused'));
    try {
      await act(async () => root.render(<TerminalView visible />));
      const viewport = host.querySelector('[data-terminal-viewport][data-visible="true"]');
      const button = host.querySelector<HTMLButtonElement>('[aria-label="terminalView.actions.restart"]')!;
      await act(async () => button.click());
      expect(restart).toHaveBeenCalledWith('original', expect.objectContaining({
        cwd: '/repo', cols: 100, rows: 30, shell: 'zsh', loginShell: true,
      }));
      expect(host.textContent).toContain('restart refused');
      expect(connectCalls).toEqual(['original', 'original']);
      expect(store.getActiveTab('/repo')?.terminalSessionId).toBe('original');
      expect(host.querySelector('[data-terminal-viewport][data-visible="true"]')).toBe(viewport);
    } finally { restart.mockRestore(); }
  });

  test('switching tabs blocks input until the new stream attaches and ignores stale snapshots', async () => {
    const store = useTerminalStore.getState();
    const first = store.getActiveTab('/repo')!.id;
    const second = store.createTab('/repo');
    store.setTabSessionId('/repo', first, 'one');
    store.setTabSessionId('/repo', second, 'two');
    store.setActiveTab('/repo', first);
    const streams = new Map<string, TerminalHandlers>();
    connectBehavior = (id, handlers) => {
      streams.set(id, handlers);
      return { close: () => undefined };
    };
    const attach = (id: string) => streams.get(id)!.onEvent({ type: 'snapshot', status: 'running', data: '$ ' });
    await act(async () => root.render(<TerminalView visible />));
    await act(async () => attach('one'));
    await act(async () => store.setActiveTab('/repo', second));
    const viewport = host.querySelector('[data-terminal-viewport][data-visible="true"]')!;
    await act(async () => {
      attach('one');
      viewport.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'a' }));
      viewport.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    expect(inputCalls).toEqual([]);
    expect(host.textContent).toContain('contextPanel.surface.status.connecting');
    await act(async () => attach('two'));
    expect(host.textContent).toContain('terminalView.status.inputPaused');
    expect(connectCalls).toEqual(['one', 'two']);
  });

  test('keeps typing paused after reattach until the user resumes', async () => {
    const store = useTerminalStore.getState();
    const tab = store.getActiveTab('/repo')!;
    store.setTabSessionId('/repo', tab.id, 'srv-interactive');
    store.setTabLifecycle('/repo', tab.id, 'running');
    let stream: TerminalHandlers | undefined;
    connectBehavior = (_sessionId, handlers) => {
      stream = handlers;
      return { close: () => undefined };
    };
    await act(async () => root.render(React.createElement(TerminalView, { visible: true })));
    const attachedStream = stream;
    if (!attachedStream) throw new Error('terminal did not attach');
    const viewport = host.querySelector('[data-terminal-viewport][data-visible="true"]')!;
    const type = (key: string) => viewport.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key }));
    const reconnect = (attempt: number) => attachedStream.onEvent({ type: 'reconnecting', attempt, maxAttempts: Infinity });
    const snapshot = () => attachedStream.onEvent({ type: 'snapshot', status: 'running', sequence: 1, data: '$ ' });

    await act(async () => {
      snapshot();
      type('a');
      reconnect(1);
      type('b');
      viewport.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
      reconnect(2);
      snapshot();
      type('c');
      viewport.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    });
    expect(inputCalls).toEqual(['a', '\x1b[1;1R']);
    expect(host.textContent).toContain('terminalView.status.inputPaused');

    const resume = Array.from(host.querySelectorAll('button')).find(button => button.textContent === 'terminalView.actions.resumeInput');
    if (!resume) throw new Error('resume button not shown');
    await act(async () => resume.click());
    await act(async () => { type('d'); });
    expect(inputCalls).toEqual(['a', '\x1b[1;1R', 'd']);
    expect(host.textContent).not.toContain('terminalView.status.inputPaused');
  });

  test('requires an explicit resume if typing begins while a cached terminal attaches', async () => {
    const store = useTerminalStore.getState();
    const tab = store.getActiveTab('/repo')!;
    store.setTabSessionId('/repo', tab.id, 'srv-interactive');
    store.setTabLifecycle('/repo', tab.id, 'running');
    let stream: TerminalHandlers | undefined;
    connectBehavior = (_sessionId, handlers) => {
      stream = handlers;
      handlers.onEvent({ type: 'snapshot', status: 'running', data: '$ ', attached: false });
      return { close: () => undefined };
    };
    await act(async () => root.render(React.createElement(TerminalView, { visible: true })));
    const viewport = host.querySelector('[data-terminal-viewport][data-visible="true"]')!;
    const type = (key: string) => viewport.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key }));
    await act(async () => { type('prefix'); });
    expect(inputCalls).toEqual([]);
    expect(host.textContent).toContain('contextPanel.surface.status.connecting');
    await act(async () => {
      stream?.onEvent({ type: 'snapshot', status: 'running', sequence: 2, data: '$ ' });
      type('suffix');
      type('Enter');
    });
    expect(inputCalls).toEqual([]);
    const resume = Array.from(host.querySelectorAll('button')).find(button => button.textContent === 'terminalView.actions.resumeInput');
    if (!resume) throw new Error('resume button not shown');
    await act(async () => { resume.click(); type('full command'); });
    expect(inputCalls).toEqual(['full command']);
  });

  test('replacing an exited action does not show a connection failure', async () => {
    const store = useTerminalStore.getState();
    const actionTab = store.getDirectoryState('/repo')?.tabs.find(tab => tab.label === 'Build');
    if (!actionTab) throw new Error('action tab missing');
    store.setTabSessionId('/repo', actionTab.id, 'srv-build');
    store.setActiveTab('/repo', actionTab.id);
    connectBehavior = (_sessionId, handlers) => {
      void Promise.resolve().then(() => {
        handlers.onError?.(Object.assign(new Error('Terminal replaced by a new action run'), { code: 'SUPERSEDED' }), true);
      });
      return { close: () => undefined };
    };
    await act(async () => root.render(React.createElement(TerminalView, { visible: true })));
    await flushEffects();
    expect(host.textContent).not.toContain('terminalView.error.connectionFailed');
    expect(store.getActiveTab('/repo')?.terminalSessionId).toBeNull();
    expect(store.getActiveTab('/repo')?.lifecycle).toBe('exited');
  });

  test('would fail if revisit attach skipped the active running project-action snapshot restore', async () => {
    const state = useTerminalStore.getState().getDirectoryState('/repo');
    const actionTab = state?.tabs.find((tab) => tab.label === 'Build');
    expect(actionTab).toBeDefined();
    if (!actionTab) throw new Error('action tab missing');

    useTerminalStore.getState().setTabSessionId('/repo', actionTab.id, 'srv-build', { expectedExecutionId: 'exec-running' });
    useTerminalStore.getState().setActiveTab('/repo', actionTab.id);

    const snapshotData = 'snapshot history\nfinal line\n';
    let replaceCount = 0;
    const unsubscribe = useTerminalStore.subscribe((nextState, previousState) => {
      const next = nextState.buffers.get(bufferEntryKey('/repo', actionTab.id));
      const previous = previousState.buffers.get(bufferEntryKey('/repo', actionTab.id));
      const nextContent = next?.chunks.map((chunk) => chunk.data).join('') ?? '';
      const previousContent = previous?.chunks.map((chunk) => chunk.data).join('') ?? '';
      if (nextContent === snapshotData && previousContent !== snapshotData && next?.lastSequence === 7) {
        replaceCount += 1;
      }
    });
    connectBehavior = (_sessionId, handlers) => {
      void Promise.resolve().then(() => {
        handlers.onEvent({ type: 'snapshot', data: snapshotData, sequence: 7, status: 'running', cols: 94, rows: 56 });
      });
      return { close: () => undefined };
    };

    await act(async () => {
      root.render(React.createElement(TerminalView, { visible: true }));
    });
    await flushEffects();
    unsubscribe();

    expect(connectCalls).toEqual(['srv-build']);
    expect(createSessionCalls.length).toBe(0);
    expect(readBufferContent('/repo', actionTab.id)).toBe(snapshotData);
    expect(useTerminalStore.getState().getBuffer('/repo', actionTab.id).lastSequence).toBe(7);
    expect(useTerminalStore.getState().getBuffer('/repo', actionTab.id).chunks[0]?.size).toEqual({ cols: 94, rows: 56 });
    expect(replaceCount).toBe(1);
  });

  test('would fail if retained parent action targets rendered worktree tabs or attached the wrong session', async () => {
    effectiveDirectory = '/repo-worktree';
    useTerminalStore.getState().ensureDirectory('/repo-worktree');
    const worktreeTabId = useTerminalStore.getState().getDirectoryState('/repo-worktree')!.tabs[0]!.id;
    useTerminalStore.getState().setTabLabel('/repo-worktree', worktreeTabId, 'Worktree Terminal');

    const repoState = useTerminalStore.getState().getDirectoryState('/repo');
    const repoActionTab = repoState?.tabs.find((tab) => tab.label === 'Build');
    expect(repoActionTab).toBeDefined();
    if (!repoActionTab) throw new Error('repo action tab missing');

    useTerminalStore.getState().setTabLabel('/repo', repoActionTab.id, 'Repo Build');
    useTerminalStore.getState().setTabSessionId('/repo', repoActionTab.id, 'srv-parent-build', { expectedExecutionId: 'exec-running' });
    useTerminalStore.getState().setActiveTab('/repo', repoActionTab.id);

    await act(async () => {
      root.render(React.createElement(TerminalView, { visible: true, directory: '/repo' }));
    });
    await flushEffects();

    const tabLabels = Array.from(host.querySelectorAll('[data-tab-label]')).map((node) => node.textContent);
    expect(tabLabels).toContain('Repo Build');
    expect(tabLabels).toContain('Interactive');
    expect(tabLabels).not.toContain('Worktree Terminal');
    expect(connectCalls).toEqual(['srv-parent-build']);
    expect(createSessionCalls.length).toBe(0);
  });

  const resetViewportScenario = () => {
    viewportAutoResize = false;
    useTerminalStore.getState().clearAll();
    useTerminalStore.getState().ensureDirectory('/repo');
    return useTerminalStore.getState().getDirectoryState('/repo')!.tabs[0]!.id;
  };
  const resizeViewport = (tabId: string, cols = 100, rows = 30) => act(async () => {
    viewportResizes.get(`/repo::${tabId}`)!(cols, rows);
  });
  const pendingCreate = () => {
    let complete!: (session: Awaited<ReturnType<typeof createSession>>) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise<Awaited<ReturnType<typeof createSession>>>((resolve, refuse) => { complete = resolve; reject = refuse; });
    return { promise, reject, resolve: () => complete({ sessionId: 'pty-1', cols: 100, rows: 30, status: 'running' }) };
  };

  test('viewport identity uses the authoritative terminal directory and excludes the PTY session id', async () => {
    const tabId = resetViewportScenario();
    await act(async () => root.render(<TerminalView visible />));
    const viewport = host.querySelector('[data-terminal-viewport]');
    expect(viewport).not.toBeNull();
    await act(async () => useTerminalStore.getState().setTabSessionId('/repo', tabId, 'resolved-pty'));
    expect(host.querySelector('[data-terminal-viewport]')).toBe(viewport);
    useTerminalStore.setState((state) => ({ sessions: new Map(state.sessions).set('/other', state.sessions.get('/repo')!) }));
    await act(async () => root.render(<TerminalView visible directory="/other" />));
    expect(host.querySelector('[data-terminal-viewport]')).not.toBe(viewport);
    expect(host.querySelector('[data-terminal-viewport]')?.getAttribute('data-session-key')).toBe(`/other::${tabId}`);
  });

  test('every open tab keeps its viewport mounted and only the active one is visible', async () => {
    const first = resetViewportScenario();
    const second = useTerminalStore.getState().createTab('/repo');
    useTerminalStore.getState().setActiveTab('/repo', second);
    await act(async () => root.render(<TerminalView visible />));
    const viewports = Array.from(host.querySelectorAll('[data-terminal-viewport]'));
    expect(viewports).toHaveLength(2);
    expect(viewports.map((node) => node.getAttribute('data-visible'))).toEqual(['false', 'true']);
    await act(async () => useTerminalStore.getState().setActiveTab('/repo', first));
    expect(Array.from(host.querySelectorAll('[data-terminal-viewport]'))).toEqual(viewports);
    expect(viewports.map((node) => node.getAttribute('data-visible'))).toEqual(['true', 'false']);
  });

  test('scrollback is read from the buffer slice, not from the tab', async () => {
    const tabId = resetViewportScenario();
    await act(async () => root.render(<TerminalView visible />));
    expect(host.querySelector('[data-terminal-viewport]')?.getAttribute('data-chunk-count')).toBe('0');
    await act(async () => useTerminalStore.getState().replaceBuffer('/repo', tabId, 'saved output', 7));
    expect(host.querySelector('[data-terminal-viewport]')?.getAttribute('data-chunk-count')).toBe('1');
  });

  test('spawns a visible tab at the fitted grid and a hidden one at the estimate', async () => {
    const tabId = resetViewportScenario();
    await act(async () => root.render(<TerminalView visible />));
    expect(createSessionCalls).toEqual([]);
    await resizeViewport(tabId);
    expect(createSessionCalls).toHaveLength(1);
    expect(createSessionCalls[0]).toMatchObject({ cwd: '/repo', cols: 100, rows: 30 });
    await act(async () => root.unmount());
    resetViewportScenario();
    createSessionCalls.length = 0;
    root = createRoot(host);
    await act(async () => root.render(<TerminalView visible />));
    await act(async () => root.render(<TerminalView visible={false} />));
    await act(async () => {
      const hidden = useTerminalStore.getState().createTab('/repo');
      useTerminalStore.getState().setActiveTab('/repo', hidden);
    });
    expect(createSessionCalls).toHaveLength(1);
    expect(createSessionCalls[0]).toMatchObject({ cols: 80, rows: 24 });
  });

  test('deduplicates create attempts while the viewport layout settles', async () => {
    const tabId = resetViewportScenario();
    const pending = pendingCreate();
    const create = spyOn(terminalRuntime, 'createSession').mockImplementation((options) => {
      createSessionCalls.push(options);
      return pending.promise;
    });
    try {
      await act(async () => root.render(<TerminalView visible />));
      await resizeViewport(tabId);
      await resizeViewport(tabId, 101, 31);
      expect(createSessionCalls).toHaveLength(1);
      await act(async () => pending.resolve());
      expect(useTerminalStore.getState().getActiveTab('/repo')!.terminalSessionId).toBe('pty-1');
    } finally { create.mockRestore(); }
  });

  test('lets the session-ID effect own stream startup after creating a tab', async () => {
    const tabId = resetViewportScenario();
    await act(async () => root.render(<TerminalView visible />));
    await resizeViewport(tabId);
    expect(connectCalls).toEqual(['unused']);
    expect(useTerminalStore.getState().getActiveTab('/repo')!.terminalSessionId).toBe('unused');
  });

  test('clears a current tab from connecting when a strict-mode create rejects', async () => {
    const tabId = resetViewportScenario();
    const pending = pendingCreate();
    const create = spyOn(terminalRuntime, 'createSession').mockImplementation((options) => {
      createSessionCalls.push(options);
      return pending.promise;
    });
    try {
      await act(async () => root.render(<React.StrictMode><TerminalView visible /></React.StrictMode>));
      await resizeViewport(tabId);
      expect(useTerminalStore.getState().getActiveTab('/repo')!.isConnecting).toBe(true);
      await act(async () => pending.reject(new Error('create refused')));
      expect(useTerminalStore.getState().getActiveTab('/repo')!.isConnecting).toBe(false);
      expect(host.textContent).toContain('create refused');
    } finally { create.mockRestore(); }
  });
});
