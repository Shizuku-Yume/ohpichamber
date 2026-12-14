import { afterAll, expect, spyOn, test } from 'bun:test';
import { plugin } from 'bun';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Window } from 'happy-dom';
import type { RuntimeAPIs } from '@/lib/api/types';
import type { ProfilerOnRenderCallback, ReactNode } from 'react';

/**
 * Counts which components render per keystroke without instrumenting them.
 *
 * React reports every commit to the DevTools hook. The walk mirrors React
 * DevTools' own render detection: a subtree whose child pointer is unchanged
 * was skipped entirely, and a component fiber carrying the PerformedWork flag
 * actually ran its render function in this commit (a memo bailout does not).
 */
type ComponentFunction = { name: string };
type CommitFiber = {
  tag: number;
  // Read only for component tags: the function itself (0, 15), a forwardRef
  // object with `render` (11), or a memo object with `type` (14).
  type: (ComponentFunction & { type?: ComponentFunction; render?: ComponentFunction }) | null;
  flags: number;
  child: CommitFiber | null;
  sibling: CommitFiber | null;
  alternate: CommitFiber | null;
};

const FUNCTION_COMPONENT = 0;
const FORWARD_REF = 11;
const MEMO_COMPONENT = 14;
const SIMPLE_MEMO_COMPONENT = 15;
const COMPONENT_TAGS = new Set([FUNCTION_COMPONENT, FORWARD_REF, MEMO_COMPONENT, SIMPLE_MEMO_COMPONENT]);
const PERFORMED_WORK = 1;

const renderedByName = new Map<string, number>();
let counting = false;

const fiberName = (fiber: CommitFiber): string => {
  if (fiber.tag === FORWARD_REF) return fiber.type?.render?.name ?? '';
  if (fiber.tag === MEMO_COMPONENT) return fiber.type?.type?.name ?? '';
  return fiber.type?.name ?? '';
};

const walk = (fiber: CommitFiber | null, mounted: boolean): void => {
  for (let node = fiber; node; node = node.sibling) {
    const isMount = mounted || node.alternate === null;
    const didRender = isMount || (node.flags & PERFORMED_WORK) === PERFORMED_WORK;
    if (didRender && COMPONENT_TAGS.has(node.tag)) {
      const name = fiberName(node);
      if (name) renderedByName.set(name, (renderedByName.get(name) ?? 0) + 1);
    }
    if (isMount || node.child !== node.alternate?.child) {
      walk(node.child, isMount);
    }
  }
};

Object.assign(globalThis, {
  __REACT_DEVTOOLS_GLOBAL_HOOK__: {
    isDisabled: false,
    supportsFiber: true,
    renderers: new Map(),
    inject: () => 1,
    onScheduleFiberRoot: () => undefined,
    onCommitFiberRoot: (_id: number, root: { current: CommitFiber }) => {
      if (!counting) return;
      const current = root.current;
      walk(current.child, current.alternate === null);
    },
    onCommitFiberUnmount: () => undefined,
    onPostCommitFiberRoot: () => undefined,
    checkDCE: () => undefined,
  },
});

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser,
  document: browser.document,
  navigator: browser.navigator,
  localStorage: browser.localStorage,
  sessionStorage: browser.sessionStorage,
  Node: browser.Node,
  Text: browser.Text,
  Element: browser.Element,
  HTMLElement: browser.HTMLElement,
  Window: browser.Window,
  HTMLInputElement: browser.HTMLInputElement,
  HTMLTextAreaElement: browser.HTMLTextAreaElement,
  HTMLFormElement: browser.HTMLFormElement,
  Range: browser.Range,
  Selection: browser.Selection,
  DocumentFragment: browser.DocumentFragment,
  Event: browser.Event,
  KeyboardEvent: browser.KeyboardEvent,
  MouseEvent: browser.MouseEvent,
  FocusEvent: browser.FocusEvent,
  InputEvent: browser.InputEvent,
  CustomEvent: browser.CustomEvent,
  MutationObserver: browser.MutationObserver,
  ResizeObserver: browser.ResizeObserver,
  IntersectionObserver: browser.IntersectionObserver,
  matchMedia: browser.matchMedia.bind(browser),
  getComputedStyle: browser.getComputedStyle.bind(browser),
  requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
  customElements: browser.customElements,
  HTMLDivElement: browser.HTMLDivElement,
  HTMLSpanElement: browser.HTMLSpanElement,
  SVGElement: browser.SVGElement,
  ShadowRoot: browser.ShadowRoot,
  CSSStyleSheet: browser.CSSStyleSheet,
  DOMParser: browser.DOMParser,
  IS_REACT_ACT_ENVIRONMENT: true,
});

// Nothing typed here reaches a server; every request answers empty.
spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
  const path = new URL(input instanceof Request ? input.url : input.toString(), 'http://localhost/').pathname;
  if (path.endsWith('/location')) {
    return Response.json({ directory: '/workspace', project: { id: 'project', directory: '/workspace', canonical: '/workspace' } });
  }
  if (path.endsWith('/session')) return Response.json({ data: [] });
  if (path.startsWith('/api/projects/') && path.endsWith('/config')) return Response.json({
    trust: { hash: null, trusted: true }, setupWorktree: [], setupWorktreeWait: false,
    projectActions: [], projectActionsPrimaryId: null, draftStarters: [],
    shared: { status: 'missing', path: '.ohpichamber/project.json', setupWorktree: [], setupWorktreeWait: null, projectActions: [], draftStarters: [], plansDir: null },
    personal: { setupWorktree: [], setupWorktreeWait: null, setupWorktreeMode: 'append', worktreeDirectory: null, projectActions: [], projectActionsPrimaryId: null, draftStarters: [], hiddenSharedActionIds: [], sharedTrust: null },
  });
  if (path === '/api/agent/v1/workspaces/resolve') return Response.json({ workspaceId: 'workspace', projectId: 'project', name: 'Workspace' });
  if (path === '/api/agent/v1/workspaces/workspace/commands') return Response.json({ workspaceId: 'workspace', revision: '0', commands: [], builtinCommands: [] });
  if (path === '/api/agent/v1/workspaces/workspace/skills/catalog') return Response.json({ workspaceId: 'workspace', skills: [] });
  if (path.endsWith('/config')) return Response.json([]);
  // The project registry is instance settings: without it the session is
  // not admitted, so the composer has no session and shows no builtins.
  if (path === '/api/config/settings') return Response.json({ projects: [{ path: '/workspace', label: 'Workspace' }], activeProjectId: 'path_L3dvcmtzcGFjZQ' });
  return Response.json({});
});

// Vite-only module forms the composer's import graph reaches.
plugin({
  name: 'composer-keystroke-vite-modules',
  setup(build) {
    // A load transform, as the sibling tests do it, and never an onResolve into a namespace of
    // its own: Bun keeps transpiled files in a cache on disk that every test process shares, and
    // a rewritten import specifier cached from this file broke every later file that imports
    // the rewritten module.
    build.onLoad({ filter: /useProviderLogo\.ts$/ }, ({ path }) => {
      const directory = resolve(dirname(path), '../assets/provider-logos');
      const logos = Object.fromEntries(readdirSync(directory).filter((name) => name.endsWith('.svg')).map((name) => [
        `../assets/provider-logos/${name}`, pathToFileURL(resolve(directory, name)).href,
      ]));
      return { contents: readFileSync(path, 'utf8').replace(/import\.meta\.glob<string>\([\s\S]*?\);/, `${JSON.stringify(logos)};`), loader: 'ts' };
    });
  },
});

const { act, Profiler } = await import('react');
const { createRoot } = await import('react-dom/client');
const { EditorView } = await import('@codemirror/view');
const { setLanguageContext } = await import('../composer/editor/composerLanguage');
const { I18nProvider } = await import('@/lib/i18n');
const { ThemeSystemProvider } = await import('@/contexts/ThemeSystemContext');
const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
const { useConfigStore } = await import('@/stores/useConfigStore');
const { ChatInput } = await import('../ChatInput');
const { SyncProvider } = await import('@/sync/sync-context');
const { useDirectoryStore } = await import('@/stores/useDirectoryStore');

// SAFETY: Mounting and typing read only the runtime descriptor and the
// source-control object's identity; no runtime API method is invoked.
const runtimeAPIs = { runtime: { platform: 'web', isDesktop: false }, sourceControl: {} } as RuntimeAPIs;

const { useSessionUIStore } = await import('@/sync/session-ui-store');
const { useSessionWorktreeStore } = await import('@/sync/session-worktree-store');
const draftSubmit = await import('@/sync/draft-submit');

const KEYSTROKES = 20;

type TypingCost = {
  commits: number;
  renderMs: number;
  componentRenders: number;
  languageContextUpdates: number;
  rendersByComponent: Map<string, number>;
};


const mountComposer = async (onRender: ProfilerOnRenderCallback = () => undefined) => {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <RuntimeAPIContext.Provider value={runtimeAPIs}>
        <ThemeSystemProvider>
          <I18nProvider>
            <SyncProvider directory="/workspace">
              <Profiler id="composer" onRender={onRender}>
                <ChatInput />
              </Profiler>
            </SyncProvider>
          </I18nProvider>
        </ThemeSystemProvider>
      </RuntimeAPIContext.Provider>,
    );
  });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
  return { container, root };
};

/** Mounts a fresh composer, types KEYSTROKES characters, and reports the per-keystroke cost. */
const measureTyping = async (scenario: 'session' | 'draft'): Promise<TypingCost> => {
  // Both scenarios share one process: text persisted by the previous one
  // would be restored into this composer and measured as typing.
  localStorage.removeItem('ohpichamber.chatDrafts.v2');
  useDirectoryStore.setState({ currentDirectory: '/workspace' });
  useSessionUIStore.setState(scenario === 'session'
    ? { currentSessionId: 'ses_typing', currentSessionDirectory: '/workspace' }
    : {
      currentSessionId: null,
      currentSessionDirectory: null,
      newSessionDraft: { ...useSessionUIStore.getState().newSessionDraft, open: true, target: 'project', directoryOverride: '/workspace' },
    });
  let commits = 0;
  let renderMs = 0;
  const { container, root } = await mountComposer((_id, _phase, actual) => { commits += 1; renderMs += actual; });
  try {
    // The project registry arrives with the settings sync, and a session is
    // only shown once its folder is admitted: let it install before typing so
    // the run measures keystrokes, not bootstrap.
    const { useProjectsStore } = await import('@/stores/useProjectsStore');
    for (let index = 0; index < 50 && useProjectsStore.getState().projects.length === 0; index += 1) {
      await act(async () => { await new Promise((resolve) => setTimeout(resolve, 10)); });
    }

    const content = container.querySelector<HTMLElement>('.cm-content');
    const view = content ? EditorView.findFromDOM(content) : null;
    if (!view) throw new Error('The composer editor did not mount');

    let languageContextUpdates = 0;
    const update = view.update.bind(view);
    view.update = (transactions) => {
      if (transactions.some((transaction) => transaction.effects.some((effect) => effect.is(setLanguageContext)))) {
        languageContextUpdates += 1;
      }
      update(transactions);
    };

    commits = 0;
    renderMs = 0;
    renderedByName.clear();
    counting = true;
    for (let index = 0; index < KEYSTROKES; index += 1) {
      await act(async () => {
        view.dispatch({ changes: { from: view.state.doc.length, insert: 'a' }, userEvent: 'input.type' });
      });
    }
    counting = false;
    // The instrument has to have fired: every keystroke reaches the editor.
    expect(view.state.doc.length).toBe(KEYSTROKES);
    const componentRenders = [...renderedByName.values()].reduce((sum, count) => sum + count, 0);
    const cost: TypingCost = {
      commits: commits / KEYSTROKES,
      renderMs: renderMs / KEYSTROKES,
      componentRenders: componentRenders / KEYSTROKES,
      languageContextUpdates,
      rendersByComponent: new Map(renderedByName),
    };
    console.log(`[${scenario}] commits/keystroke=${cost.commits} renderMs/keystroke=${cost.renderMs.toFixed(2)} componentRenders/keystroke=${cost.componentRenders} languageContextUpdates=${languageContextUpdates}`);
    console.log([...renderedByName.entries()].map(([name, count]) => `${name}:${count / KEYSTROKES}`).sort().join(' '));
    return cost;
  } finally {
    counting = false;
    await act(async () => root.unmount());
    container.remove();
  }
};

afterAll(() => {
  browser.close();
});

/**
 * Children of the composer that do not depend on the draft text. Each may
 * render once over the run, on the first keystroke, when the composer turns
 * from empty to sendable; never on every keystroke.
 *
 * Before this guard (same scenario, 20 keystrokes): an existing session
 * rendered 23 components and re-tokenized the editor's language context on
 * every keystroke; a new-session draft rendered 52 components per keystroke.
 * Then ChatInputComponent itself still rendered on every keystroke, because
 * the draft text was its state; the text now lives in `composerText`.
 */
const TEXT_INDEPENDENT_CHILDREN = [
  'ComposerFooterView',
  'ComposerAutocompletePopupsView',
  'PermissionDockView',
  'FormDockView',
  'BtwPanelView',
  'DraftTargetSelectorsView',
  'DraftPresetChipsView',
  'ReviewFlowDialogView',
  'QueuedMessagesStrip',
  'ComposerDictation',
  'ComposerModeSelector',
];

const expectNothingFollowsTheText = (cost: TypingCost) => {
  // Once, when the first key makes the composer sendable.
  expect(cost.rendersByComponent.get('ChatInputComponent') ?? 0).toBe(1);
  expect(cost.languageContextUpdates).toBe(0);
  for (const name of TEXT_INDEPENDENT_CHILDREN) {
    // Paired with the name so a failure says which child followed the text.
    const renders = cost.rendersByComponent.get(name) ?? 0;
    expect([name, renders]).toEqual([name, Math.min(renders, 1)]);
  }
};

test('typing in an existing session re-renders the composer only on the first key', async () => {
  expectNothingFollowsTheText(await measureTyping('session'));
});

test('typing in a new-session draft re-renders the composer only on the first key', async () => {
  expectNothingFollowsTheText(await measureTyping('draft'));
});

test('mounting the composer before Git discovery does not reset the draft from a linked worktree', async () => {
  const { useProjectsStore } = await import('@/stores/useProjectsStore');
  const project = { id: 'path_L3dvcmtzcGFjZQ', path: '/workspace', label: 'Workspace', addedAt: 0 };
  const worktree = '/linked-worktree';
  useProjectsStore.setState({ projects: [project], activeProjectId: project.id });
  useDirectoryStore.setState({ currentDirectory: worktree });
  useSessionUIStore.setState({
    currentSessionId: null,
    currentSessionDirectory: null,
    newSessionDraft: { draftId: 1, open: true, target: 'project', selectedProjectId: project.id, directoryOverride: worktree, parentID: null },
  });
  useSessionWorktreeStore.setState({ availableWorktreesByProject: new Map() });
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(
      <RuntimeAPIContext.Provider value={runtimeAPIs}>
        <ThemeSystemProvider>
          <I18nProvider>
            <SyncProvider directory={worktree}><ChatInput /></SyncProvider>
          </I18nProvider>
        </ThemeSystemProvider>
      </RuntimeAPIContext.Provider>,
    ));
    expect(useSessionUIStore.getState().newSessionDraft.directoryOverride).toBe(worktree);
    expect(useDirectoryStore.getState().currentDirectory).toBe(worktree);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

test('worker catalog builtins appear without disk templates and context output is a notice', async () => {
  // These imports must follow the DOM and Vite-module bootstrap above, just
  // like ChatInput: static loading initializes browser-only dependencies too early.
  const { CommandAutocomplete } = await import('../CommandAutocomplete');
  const { useCommandsStore } = await import('@/stores/useCommandsStore');
  const { canonicalClient } = await import('@/api/canonicalClient');
  const { toast } = await import('@/components/ui');
  const { useAuthSessionStore } = await import('@/lib/runtime-auth-expiry');
  const { useConfigStore } = await import('@/stores/useConfigStore');
  const { useSnippetsStore } = await import('@/stores/useSnippetsStore');
  const builtinCommands = ['compact', 'shake', 'todo', 'jobs', 'usage', 'context', 'tools'];
  useDirectoryStore.setState({ currentDirectory: '/workspace' });
  useSessionUIStore.setState({ currentSessionId: 'ses_slash', currentSessionDirectory: '/workspace', newSessionDraft: { ...useSessionUIStore.getState().newSessionDraft, open: false } });
  const deployCommand = { commandId: 'cmd-deploy', name: 'deploy', description: 'Deploy application', content: 'Deploy $1', scope: 'workspace' as const, source: '(project)', editable: true };
  useCommandsStore.setState({ catalogsByDirectory: { '/workspace': { workspaceId: 'workspace', revision: '1', commands: [deployCommand], builtinCommands } }, commandsByDirectory: { '/workspace': [deployCommand] } });
  useSnippetsStore.setState({ catalogsByDirectory: new Map([['/workspace', { workspaceId: 'workspace', revision: '1', templates: [{ templateId: 'template-deploy', name: 'deploy', description: 'Deploy application', content: 'Deploy $1', scope: 'workspace', source: '(project)', editable: true }] }]]) });
  const loadTemplates = spyOn(useSnippetsStore.getState(), 'loadSnippets').mockResolvedValue(true);
  const load = spyOn(useCommandsStore.getState(), 'loadCommands').mockResolvedValue(true);
  const run = spyOn(canonicalClient, 'runBuiltinCommand').mockResolvedValue({ type: 'command', output: 'Context window: 65536 tokens' });
  const compact = spyOn(canonicalClient, 'compactSession').mockResolvedValue({ type: 'compact', compactionId: 'compact-proof', tokensBefore: 1, completedAt: 1 });
  const notice = spyOn(toast, 'info').mockImplementation(() => 'notice');
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const wrap = (content: ReactNode) => <RuntimeAPIContext.Provider value={runtimeAPIs}><ThemeSystemProvider><I18nProvider><SyncProvider directory="/workspace">{content}</SyncProvider></I18nProvider></ThemeSystemProvider></RuntimeAPIContext.Provider>;
  try {
    await act(async () => root.render(wrap(<CommandAutocomplete searchQuery="" onCommandSelect={() => { }} onClose={() => { }} />)));
    // The row's name span is its `font-medium` child, inside the scroll list.
    const names = [...container.querySelectorAll('[data-slot="scrollable-overlay"] .font-medium, .overlay-scrollbar-target .font-medium')]
      .map(item => item.textContent?.replace(/^\//, ''));
    expect(names.filter(name => builtinCommands.includes(name ?? ''))).toEqual([...builtinCommands].sort());
    expect(names).not.toContain('ssh');
    expect(names).toContain('deploy');
    useAuthSessionStore.setState({ state: 'ok' });
    useConfigStore.setState({ currentProviderId: 'fixture', currentModelId: 'fixture-model' });
    await act(async () => root.render(wrap(<ChatInput />)));
    const content = container.querySelector<HTMLElement>('.cm-content');
    const view = content ? EditorView.findFromDOM(content) : null;
    if (!view) throw new Error('Expected composer editor');
    const catalogReady = Promise.withResolvers<boolean>();
    load.mockImplementation(() => catalogReady.promise);
    await act(async () => useCommandsStore.setState({ catalogsByDirectory: {} }));
    await act(async () => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '/context' }, userEvent: 'input.type' }));
    const form = container.querySelector('form');
    if (!form) throw new Error('Expected composer form');
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      const settled = Promise.withResolvers<void>();
      setTimeout(settled.resolve, 50);
      await settled.promise;
    });
    expect(run).not.toHaveBeenCalled();
    await act(async () => {
      useCommandsStore.setState({ catalogsByDirectory: { '/workspace': { workspaceId: 'workspace', revision: '1', commands: [], builtinCommands } } });
      catalogReady.resolve(true);
      const settled = Promise.withResolvers<void>();
      setTimeout(settled.resolve, 50);
      await settled.promise;
    });
    expect(run).toHaveBeenCalledWith('ses_slash', '/context');
    expect(notice).toHaveBeenCalledWith('Context window: 65536 tokens');
    await act(async () => view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: '/compact focus' }, userEvent: 'input.type' }));
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      const settled = Promise.withResolvers<void>();
      setTimeout(settled.resolve, 50);
      await settled.promise;
    });
    expect(compact).toHaveBeenCalledWith('ses_slash', 'focus');
    expect(run).toHaveBeenCalledTimes(1);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    load.mockRestore(); loadTemplates.mockRestore(); run.mockRestore(); compact.mockRestore(); notice.mockRestore();
  }
});

/** Types `text` one key at a time, each key a transaction of its own, as the keyboard does. */
const typeKeys = (view: InstanceType<typeof EditorView>, text: string) => {
  for (const char of text) {
    const end = view.state.doc.length;
    view.dispatch({ changes: { from: end, insert: char }, selection: { anchor: end + 1 }, userEvent: 'input.type' });
  }
};

const mountSessionComposer = async (sessionId: string) => {
  useDirectoryStore.setState({ currentDirectory: '/workspace' });
  useSessionUIStore.setState({ currentSessionId: sessionId, currentSessionDirectory: '/workspace',
    newSessionDraft: { ...useSessionUIStore.getState().newSessionDraft, open: false } });
  const { container, root } = await mountComposer();
  const content = container.querySelector<HTMLElement>('.cm-content');
  const view = content ? EditorView.findFromDOM(content) : null;
  if (!view) throw new Error('Expected composer editor');
  const unmount = async () => {
    await act(async () => root.unmount());
    container.remove();
  };
  return { container, view, unmount };
};

test('typing @ immediately after Tab on a skill preserves the caret and the OMP resource picker', async () => {
  const { useSkillsStore } = await import('@/stores/useSkillsStore');
  const skills = useSkillsStore.getState();
  const { container, view, unmount } = await mountSessionComposer('ses_skill_pick');
  try {
    await act(async () => useSkillsStore.setState({
      skillsByDirectory: { '/workspace': [{
        skillId: 'root', name: 'root-skill', scope: 'workspace', description: '', source: 'project', content: '', readOnly: false,
      }] },
      loadSkills: async () => true,
    }));
    await act(async () => typeKeys(view, '$root'));
    await act(async () => {
      view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
      expect(view.state.doc.toString()).toBe('$root-skill ');
      typeKeys(view, '@');
    });
    await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
    expect(view.state.doc.toString()).toBe('$root-skill @');
    expect(view.state.selection.main.head).toBe(view.state.doc.length);
    expect(container.textContent).toContain('agent://');
  } finally {
    await unmount();
    useSkillsStore.setState(skills);
  }
});

test('the next send previews a native profile only for a direct invocation and a clock only when queueing', async () => {
  const { getSyncChildStores } = await import('@/sync/sync-refs');
  const { useCommandsStore } = await import('@/stores/useCommandsStore');
  const { useAgentsStore } = await import('@/stores/useAgentsStore');
  const { useSnippetsStore } = await import('@/stores/useSnippetsStore');
  const { useMessageQueueStore } = await import('@/stores/messageQueueStore');
  const commands = useCommandsStore.getState();
  const agents = useAgentsStore.getState();
  const templates = useSnippetsStore.getState();
  const followUpBehavior = useMessageQueueStore.getState().followUpBehavior;
  const id = 'ses_send_preview';
  const { container, view, unmount } = await mountSessionComposer(id);
  const store = getSyncChildStores().ensureChild('/workspace', { bootstrap: false });
  const status = store.getState().session_status;
  const notices = () => [...container.querySelectorAll('[role="status"]')].map(row => row.textContent);
  const enter = async (text: string) => act(async () => view.dispatch({
    changes: { from: 0, to: view.state.doc.length, insert: text }, selection: { anchor: text.length }, userEvent: 'input.type',
  }));
  try {
    await act(async () => {
      const profile = { agentId: 'profile-1', name: 'Builder', description: '', model: null, allowedTools: null };
      const resource = { name: 'build', description: '', content: 'Build', source: 'project', scope: 'workspace' as const, editable: true, agentId: profile.agentId };
      useAgentsStore.setState({ agentsByDirectory: { '/workspace': [profile] } });
      useCommandsStore.setState({ commandsByDirectory: { '/workspace': [{ ...resource, commandId: 'cmd-build' }] } });
      useSnippetsStore.setState({ catalogsByDirectory: new Map([['/workspace', { workspaceId: 'workspace', revision: '1',
        templates: [{ ...resource, name: 'build-template', templateId: 'tpl-build' }] }]]) });
      useMessageQueueStore.setState({ followUpBehavior: 'queue' });
    });
    await enter('/build here');
    expect(notices()).toContain('Sends as Builder.');
    await enter('/build-template here');
    expect(notices()).toContain('Sends as Builder.');
    await act(async () => store.setState({ session_status: { [id]: 'running' } }));
    expect(notices()).not.toContain('Sends as Builder.');
    expect(notices()).toContain('Queue message');
    await enter('/compact now');
    expect(notices()).not.toContain('Queue message');
    await enter('give me #3');
    expect(notices()).toContain('Queue message');
    await act(async () => useMessageQueueStore.setState({ followUpBehavior: 'steer' }));
    expect(notices()).not.toContain('Queue message');
    await act(async () => {
      useMessageQueueStore.setState({ followUpBehavior: 'queue' });
      store.setState({ session_status: { [id]: 'awaiting_input' } });
    });
    expect(notices()).not.toContain('Queue message');
    await act(async () => store.setState({ session_status: { [id]: 'idle' } }));
    expect(notices()).not.toContain('Queue message');
    expect(notices()).not.toContain('Sends as Builder.');
  } finally {
    await unmount();
    store.setState({ session_status: status });
    useCommandsStore.setState(commands);
    useAgentsStore.setState(agents);
    useSnippetsStore.setState(templates);
    useMessageQueueStore.setState({ followUpBehavior });
  }
});

test.each(['hello', 'give me #3'])('Enter pressed right after the last key sends the whole text: %s', async (text) => {
  const sent: string[] = [];
  const config = useConfigStore.getState();
  // The composer's send ref rebinds through the draft-submit namespace, so
  // spying on the export intercepts the production call.
  const sendSpy = spyOn(draftSubmit, 'submitSessionMessage').mockImplementation(async (content: string) => { sent.push(content); });
  useConfigStore.setState({ currentProviderId: 'fixture', currentModelId: 'fixture-model' });
  const { view, unmount } = await mountSessionComposer('ses_enter');
  try {
    // One synchronous turn: the keys and Enter all land before React renders.
    await act(async () => {
      typeKeys(view, text);
      view.contentDOM.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true }));
    });
    expect(sent).toEqual([text]);
    expect(view.state.doc.toString()).toBe('');
  } finally {
    await unmount();
    sendSpy.mockRestore();
    useConfigStore.setState({ currentProviderId: config.currentProviderId, currentModelId: config.currentModelId });
  }
});

for (const isMobile of [false, true]) {
  test(`the ${isMobile ? 'mobile' : 'desktop'} composer shows the mode chosen for a new-session draft`, async () => {
    const { useUIStore } = await import('@/stores/useUIStore');
    const wasMobile = useUIStore.getState().isMobile;
    useUIStore.setState({ isMobile });
    useDirectoryStore.setState({ currentDirectory: '/workspace' });
    useSessionUIStore.setState({
      currentSessionId: null,
      currentSessionDirectory: null,
      newSessionDraft: { ...useSessionUIStore.getState().newSessionDraft, open: true, target: 'project', directoryOverride: '/workspace', mode: 'plan' },
    });
    const { container, root } = await mountComposer();
    try {
      const triggers = [...container.querySelectorAll<HTMLButtonElement>('button[aria-label="Session mode"], button[aria-label="Plan"]')];
      expect(triggers.map((button) => button.textContent?.trim())).toEqual(['Plan']);
      expect(triggers[0]?.disabled).toBe(false);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      useUIStore.setState({ isMobile: wasMobile });
      useSessionUIStore.setState({ newSessionDraft: { ...useSessionUIStore.getState().newSessionDraft, mode: undefined } });
    }
  });
}
