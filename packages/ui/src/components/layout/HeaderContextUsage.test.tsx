import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { canonicalClient } from '@/api/canonicalClient';
import { useSubagentsStore } from '@/stores/useSubagentsStore';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { I18nProvider } from '@/lib/i18n';
import type { Message, Session } from '@ohpichamber/agent-contract';
import { useUIStore } from '@/stores/useUIStore';
import { ChildStoreManager } from '@/sync/child-store';
import { SessionMessageLoader } from '@/sync/session-message-loader';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { SyncContext, SyncRuntimeContext, type SyncSystem } from '@/sync/sync-runtime-context';
import { HeaderContextUsage } from './HeaderContextUsage';
import { ContextRailTooltipDetails } from './ContextRailUsage';

const directory = '/context-usage-test';
const message = (total: number): Message => ({
  messageId: 'answer', sessionId: 'root', turnId: 'turn', role: 'assistant', createdAt: 1, parts: [],
  usage: { input: 28_600, output: 0, totalTokens: 28_600, cacheRead: 0, cacheWrite: 0,
    cost: { input: total, output: 0, cacheRead: 0, cacheWrite: 0, total } },
});
const session = (sessionId: string, parentSessionId?: string): Session => ({
  sessionId, parentSessionId, rootSessionId: 'root', projectId: 'project', workspaceId: 'workspace',
  displayPath: 'app', createdAt: 1, updatedAt: 1, epoch: '1', headSequence: '0', runtimeStatus: 'idle',
  activeRunId: null, mode: { kind: 'main' }, metadata: null, metadataRevision: '0', archiveRevision: '0',
});

describe('HeaderContextUsage cost', () => {
  let browser: Window;
  let root: Root;
  let container: HTMLElement;
  let system: SyncSystem;
  let sessions: Session[];
  let messages: Message[];
  let restoreGlobals: () => void;
  const previousUI = useUIStore.getState();
  const previousSessions = useSessionUIStore.getState();
  const previousAgents = useSubagentsStore.getState();

  beforeEach(() => {
    browser = new Window({ url: 'http://localhost' });
    const globals = {
      window: browser, document: browser.document, navigator: browser.navigator,
      HTMLElement: browser.HTMLElement, Element: browser.Element, Node: browser.Node,
      localStorage: browser.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
      getComputedStyle: browser.getComputedStyle.bind(browser),
    };
    const originals = Object.keys(globals).map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const);
    for (const [key, value] of Object.entries(globals)) {
      Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
    }
    restoreGlobals = () => {
      for (const [key, descriptor] of originals) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    };
    const childStores = new ChildStoreManager();
    const runtimeKey = getRuntimeKey();
    system = {
      childStores, runtimeKey, client: canonicalClient, directory,
      messageLoader: new SessionMessageLoader(childStores, { runtimeKey, client: canonicalClient }),
      currentDirectory: { get: () => directory, subscribe: () => () => {} },
    };
    useSubagentsStore.setState({
      hydratedByParent: { root: runtimeKey }, failedByParent: {}, byParent: { root: [] },
      hydrateParent: async () => {},
    });
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
    sessions = [session('root')];
    messages = [message(4.1593)];
    useSessionUIStore.setState({ currentSessionId: 'root', currentSessionDirectory: directory });
    useUIStore.setState({
      workStatusPanelVisible: false, workStatusHiddenSections: [],
      workStatusPanelEnabled: true, workStatusPanelFits: true, workStatusOverlayOpen: false,
    });
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    system.messageLoader.dispose();
    system.childStores.disposeAll();
    await browser.happyDOM.close();
    useSubagentsStore.setState(previousAgents);
    useUIStore.setState(previousUI);
    useSessionUIStore.setState(previousSessions);
    restoreGlobals();
  });

  const render = async (node: React.ReactNode) => {
    const store = system.childStores.ensureChild(directory, { bootstrap: false });
    await act(async () => {
      store.setState({ session: sessions, message: { root: messages } });
      root.render(
        <I18nProvider>
          <SyncRuntimeContext.Provider value={system}>
            <SyncContext.Provider value={system}>{node}</SyncContext.Provider>
          </SyncRuntimeContext.Provider>
        </I18nProvider>,
      );
    });
    return container.textContent;
  };
  const text = () => render(<HeaderContextUsage buttonClassName="header-button" />);
  const tooltipText = (showCostBreakdown = true) => render(<ContextRailTooltipDetails showCostBreakdown={showCostBreakdown} />);

  test('shows only the session cost when there are no subagents', async () => {
    expect(await text()).toBe('14.3% · $4.1593');
  });

  test('unknown, unloaded and failed subagent reads never present a partial total', async () => {
    sessions.push(session('child', 'root'));
    expect(await text()).toBe('14.3%');
    await act(async () => {
      useSubagentsStore.setState({ byParent: { root: [
        { subagentId: 'one', childSessionId: 'child', parentSessionId: 'root', role: 'task', status: 'completed', directCost: 0.5 },
      ] } });
    });
    expect(await text()).toBe('14.3% · $4.6593');
    expect(await tooltipText()).toContain('$0.5');
    await act(async () => { useSubagentsStore.setState({ failedByParent: { child: getRuntimeKey() } }); });
    expect(await text()).toBe('14.3%');
    await act(async () => {
      useSubagentsStore.setState({ hydratedByParent: {}, failedByParent: { root: getRuntimeKey() } });
    });
    expect(await tooltipText()).not.toContain('$');
    expect(await text()).toBe('14.3%');
  });

  test('a settled zero is known; the existing work status visibility preference still wins', async () => {
    messages = [message(0)];
    expect(await text()).toBe('14.3% · $0');
    expect(await tooltipText(false)).toContain('$0.00');
    await act(async () => { useUIStore.setState({ workStatusPanelVisible: true }); });
    expect(await text()).toBe('');
  });
});
