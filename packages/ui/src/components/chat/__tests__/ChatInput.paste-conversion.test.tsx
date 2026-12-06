import { afterAll, expect, spyOn, test } from 'bun:test';
import { plugin } from 'bun';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Window } from 'happy-dom';
import type { ChangeRequestContext, Issue, RuntimeAPIs, SourceControlBindingRead, SourceControlReadContext } from '@/lib/api/types';
import { acmeDescriptor } from '@/lib/source-control/providers/descriptor.fixture';

const browser = new Window({ url: 'http://localhost/' });
browser.document.write('<!DOCTYPE html><html><body></body></html>');
Object.assign(globalThis, {
  window: browser, document: browser.document, navigator: browser.navigator,
  localStorage: browser.localStorage, sessionStorage: browser.sessionStorage,
  ...Object.fromEntries(([
    'Window', 'Node', 'Text', 'Element', 'HTMLElement', 'HTMLInputElement', 'HTMLTextAreaElement',
    'HTMLFormElement', 'Range', 'Selection', 'DocumentFragment', 'Event', 'KeyboardEvent',
    'MouseEvent', 'ClipboardEvent', 'DataTransfer', 'FocusEvent', 'InputEvent', 'CustomEvent', 'MutationObserver',
    'ResizeObserver', 'IntersectionObserver', 'HTMLDivElement', 'HTMLSpanElement',
    'SVGElement', 'ShadowRoot', 'CSSStyleSheet', 'DOMParser',
  ] satisfies (keyof Window)[]).map((name) => [name, browser[name]])),
  matchMedia: browser.matchMedia.bind(browser), getComputedStyle: browser.getComputedStyle.bind(browser),
  requestAnimationFrame: browser.requestAnimationFrame.bind(browser),
  cancelAnimationFrame: browser.cancelAnimationFrame.bind(browser),
  customElements: browser.customElements, IS_REACT_ACT_ENVIRONMENT: true,
});

const DIRECTORY = '/references-fixture';
const location = { directory: DIRECTORY, project: { id: 'project', directory: DIRECTORY, canonical: DIRECTORY } };
const responseFor = (input: RequestInfo | URL) => {
  const path = new URL(input instanceof Request ? input.url : input.toString(), 'http://localhost/').pathname;
  if (path === '/api/agent/v1/workspaces/resolve') return Response.json({ workspaceId: 'workspace-a', projectId: 'project-a', name: 'Repo', displayPath: DIRECTORY });
  if (path === '/api/agent/v1/workspaces/workspace-a/skills/catalog') return Response.json({ workspaceId: 'workspace-a', skills: [] });
  if (path === '/api/agent/v1/workspaces/workspace-a/skills/files') return Response.json({ workspaceId: 'workspace-a', sources: { workspace: '0', agent: '0' }, skills: [] });
  if (path === '/api/agent/v1/workspaces/workspace-a/commands') return Response.json({ workspaceId: 'workspace-a', revision: '0', commands: [], builtinCommands: [] });
  if (path === '/api/agent/v1/workspaces/workspace-a/prompt-templates') return Response.json({ workspaceId: 'workspace-a', revision: '0', templates: [] });
  if (path === '/api/config/settings') return Response.json({ projects: [{ id: 'project', path: DIRECTORY }] });
  if (path.endsWith('/event')) return new Response(new ReadableStream(), { headers: { 'content-type': 'text/event-stream' } });
  if (path.endsWith('/location')) return Response.json(location);
  if (path.endsWith('/session/active')) return Response.json({ data: {} });
  if (path === '/api/config' || path === '/api/project') return Response.json([]);
  if (path.endsWith('/vcs')) return Response.json({ data: { branch: { current: 'main', default: 'main' } } });
  if (path.endsWith('/session-warming')) return Response.json({ revision: 0, enabled: false, minutes: 60, sessions: [] });
  return Response.json({ location, data: [], cursor: {} });
};
spyOn(globalThis, 'fetch').mockImplementation(async (input) => responseFor(input));
plugin({
  name: 'composer-references-vite-modules',
  setup(build) {
    build.onLoad({ filter: /useProviderLogo\.ts$/ }, ({ path }) => {
      const directory = resolve(dirname(path), '../assets/provider-logos');
      const logos = Object.fromEntries(readdirSync(directory).filter((name) => name.endsWith('.svg')).map((name) => [
        `../assets/provider-logos/${name}`, pathToFileURL(resolve(directory, name)).href,
      ]));
      return { contents: readFileSync(path, 'utf8').replace(/import\.meta\.glob<string>\([\s\S]*?\);/, `${JSON.stringify(logos)};`), loader: 'ts' };
    });
  },
});

const context: SourceControlReadContext = {
  provider: 'github', instance: 'github.com', directory: DIRECTORY, repositoryId: 'repo',
  accountId: 'account', bindingRevision: 1, primaryRemote: 'origin',
};
// The read context the fixture repository is bound to. Scenarios re-point it
// at their own provider and instance; the real repository-binding resolution
// derives the composer's read context from it, exactly as a host binding would.
let readContext = context;
const ENDPOINT = { displayUrl: 'https://forge.example.test/acme/app', fingerprint: 'origin-fetch' };
const bindingReadFor = (read: SourceControlReadContext): SourceControlBindingRead => ({
  status: 'bound',
  revision: read.bindingRevision,
  repository: {
    repositoryId: read.repositoryId, configRevision: 'rev', bare: false,
    remotes: [{ name: read.primaryRemote, fetch: ENDPOINT, push: ENDPOINT }],
  },
  binding: {
    repositoryId: read.repositoryId, configRevision: 'rev', revision: read.bindingRevision, state: 'bound',
    providers: [{
      provider: read.provider, instance: read.instance, accountId: read.accountId, primaryRemote: read.primaryRemote,
      readiness: 'ready', endpoint: ENDPOINT, repository: { owner: 'acme', name: 'app' },
    }],
    remotes: [], auxiliary: [],
  },
});

const { act } = await import('react');
const { createRoot } = await import('react-dom/client');
const { I18nProvider } = await import('@/lib/i18n');
const { ThemeSystemProvider } = await import('@/contexts/ThemeSystemContext');
const { RuntimeAPIContext } = await import('@/contexts/runtimeAPIContext');
const { ChatInput } = await import('../ChatInput');
const { SyncProvider } = await import('@/sync/sync-context');
const { nativeClient } = await import('@/sync/session-message-loader-test-fixtures');
const client = nativeClient();
const { useDirectoryStore } = await import('@/stores/useDirectoryStore');
const { useProjectsStore } = await import('@/stores/useProjectsStore');
const { useSessionUIStore } = await import('@/sync/session-ui-store');
const { useConfigStore } = await import('@/stores/useConfigStore');
const { useSourceControlProviderRegistry } = await import('@/lib/source-control/providers/registry');
const { useSourceControlAuthStore, getSourceControlAuthKey } = await import('@/stores/useSourceControlAuthStore');
const { EditorView } = await import('@codemirror/view');
const { useBtwStore } = await import('@/stores/useBtwStore');
const { createChatDraftIdentity } = await import('@/lib/chatDraftPersistence');
const { getRuntimeKey } = await import('@/lib/runtime-switch');
const { readLinkedReferences, useLinkedReferenceDrafts } = await import('../composer/linkedReferenceDrafts');
const { usePendingComposerReferences } = await import('../composer/pendingComposerReferences');
const draftSubmit = await import('@/sync/draft-submit');
type SubmitSessionMessage = typeof draftSubmit.submitSessionMessage;

const { ChatColumnSessionContext, ChatColumnActionsContext } = await import('../chatColumnSession');
const { createWebAPIs } = await import('../../../../../web/src/api/index');

const issue: Issue = {
  provider: 'github', instance: 'github.com', id: '7', number: 7,
  project: { id: 'repo', owner: 'acme', name: 'app', provider: 'github', instance: 'github.com', url: 'https://github.com/acme/app' },
  title: 'Captured issue', url: 'https://github.com/acme/app/issues/7', state: 'open',
};
let readIssue = async (_number: number): Promise<Issue> => issue;
const changeRequestContext: ChangeRequestContext = {
  identity: { provider: context.provider, instance: context.instance },
  project: issue.project,
  changeRequest: {
    provider: context.provider, instance: context.instance, id: '7', number: 7,
    project: issue.project, title: 'Captured MR', url: 'https://github.com/acme/app/pull/7',
    state: 'open', draft: false, head: 'feature', base: 'main',
  },
  issueComments: [], reviewComments: [], files: [],
};
let readChangeRequest = async (_number: number): Promise<ChangeRequestContext> => changeRequestContext;
// The offline fixture overrides only what these scenarios read on top of the
// real web adapter; everything else answers through the fetch fixture.
const webAPIs = createWebAPIs();
const runtimeAPIs: RuntimeAPIs = {
  ...webAPIs,
  files: { ...webAPIs.files, readFile: async (_path: string): Promise<{ content: string; path: string }> => { throw new Error('readFile unavailable in this scenario'); } },
  git: {
    ...webAPIs.git,
    checkIsGitRepository: async () => true,
    getGitStatus: async () => ({ current: 'main', tracking: null, ahead: 0, behind: 0, files: [], isClean: true, unborn: false, aheadBase: null }),
  },
  sourceControl: {
    ...webAPIs.sourceControl,
    issueGet: (_context: SourceControlReadContext, number: number) => readIssue(number),
    issueComments: async () => [],
    changeRequestContext: (_context: SourceControlReadContext, number: number) => readChangeRequest(number),
    repositoryBinding: async (directory: string) => bindingReadFor({ ...readContext, directory }),
  },
};
const identity = (sessionId: string) => createChatDraftIdentity(getRuntimeKey(), DIRECTORY, sessionId);
const selectSession = (sessionId: string) => useSessionUIStore.setState({ currentSessionId: sessionId, currentSessionDirectory: DIRECTORY });

const withComposer = async (run: (container: HTMLElement) => Promise<void>, pinnedSessionId?: string) => {
  useDirectoryStore.setState({ currentDirectory: DIRECTORY });
  // Admit the fixture folder before mount; the settings answer keeps it registered.
  useProjectsStore.setState({ projects: [{ id: 'project', path: DIRECTORY }] });
  // The composer reads its references through the real repository-binding
  // resolution: the fixture's git answers admit the folder as a repository and
  // the binding carries the scenario's provider. Auth is already checked so the
  // host is not pending.
  useSourceControlAuthStore.setState({
    entries: {
      ...useSourceControlAuthStore.getState().entries,
      [getSourceControlAuthKey({ provider: readContext.provider, instance: readContext.instance })]: { status: null, isLoading: false, hasChecked: true },
    },
  });
  useSessionUIStore.setState({ newSessionDraft: { ...useSessionUIStore.getState().newSessionDraft, open: false } });
  selectSession('session-a');
  useBtwStore.setState({ byParent: {} });
  useLinkedReferenceDrafts.setState({ drafts: new Map() });
  usePendingComposerReferences.setState({ pending: [] });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  // Tests inside rebind submission through spies; restore the module export
  // whatever the scenario leaves behind.
  const originalSubmit = draftSubmit.submitSessionMessage;
  try {
    await act(async () => root.render(
      <RuntimeAPIContext.Provider value={runtimeAPIs}><ThemeSystemProvider><I18nProvider>
        <SyncProvider directory={DIRECTORY} client={client}>
          <ChatInput />
          {pinnedSessionId ? (
            <ChatColumnSessionContext.Provider value={{ sessionId: pinnedSessionId, directory: DIRECTORY }}>
              <ChatColumnActionsContext.Provider value={{ pinned: true, openSession: () => { }, openTimelineDialog: () => { }, focusInput: () => { } }}>
                <ChatInput />
              </ChatColumnActionsContext.Provider>
            </ChatColumnSessionContext.Provider>
          ) : null}
        </SyncProvider>
      </I18nProvider></ThemeSystemProvider></RuntimeAPIContext.Provider>,
    ));
    await run(container);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    readIssue = async () => issue;
    readChangeRequest = async () => changeRequestContext;

    // Module namespace properties are read-only here, so a spy a scenario
    // leaked cannot be reverted by assignment; a passthrough spy returns the
    // export to the captured original.
    if (draftSubmit.submitSessionMessage !== originalSubmit) {
      spyOn(draftSubmit, 'submitSessionMessage').mockImplementation((...args: Parameters<SubmitSessionMessage>) => originalSubmit(...args));
    }
  }
};

afterAll(() => browser.close());

test('only a paste converts an alias link, only to a change request, and a send converts nothing', async () => {
  const previousRegistry = useSourceControlProviderRegistry.getState();
  const { identities } = useSourceControlAuthStore.getState();
  const instance = 'https://forge.example.test';
  const alias = 'https://review.example.test';
  const descriptor = acmeDescriptor({ id: 'portal' });
  const provider = descriptor.id;
  const project = { ...issue.project, provider, instance, url: `${instance}/acme/app` };
  readContext = { ...context, provider, instance };
  useSourceControlProviderRegistry.setState({ ordered: [descriptor], byId: new Map([[provider, descriptor]]), status: 'ready', holdsList: true });
  useSourceControlAuthStore.setState({ identities: [{ provider, instance, instanceAliases: [alias] }] });
  try {
    await withComposer(async (container) => {
      await act(async () => {
        useConfigStore.setState({ currentProviderId: 'provider', currentModelId: 'model', isConnected: true, hasEverConnected: true });
        // The registry is (re)admitted inside the mounted composer so an
        // earlier scenario's runtime state cannot wash it away mid-read.
        useSourceControlProviderRegistry.setState({ ordered: [descriptor], byId: new Map([[provider, descriptor]]), status: 'ready', holdsList: true });
        useSourceControlAuthStore.setState({ identities: [{ provider, instance, instanceAliases: [alias] }] });
      });
      // The portal front-end mirrors the forge under one alias host, so its
      // links carry the same repository path the descriptor patterns read.
      const portal = (number: number) => `${alias}/acme/app/pulls/${number}`;
      const converted: number[] = [];
      const capturedChangeRequest = changeRequestContext.changeRequest;
      if (!capturedChangeRequest) throw new Error('Missing change request fixture');
      readChangeRequest = async (number) => {
        converted.push(number);
        return {
          ...changeRequestContext,
          identity: { provider, instance },
          project,
          changeRequest: { ...capturedChangeRequest, provider, instance, project, id: String(number), number, title: `Context ${number}`, url: `${instance}/acme/app/pulls/${number}` },
        };
      };
      readIssue = async (number) => {
        converted.push(number);
        return { ...issue, id: String(number), number, provider, instance, url: `${instance}/acme/app/issues/${number}`, title: `Context ${number}`, project };
      };
      // The composer settles its registry and matcher subscriptions before
      // the paste lands, so the link read sees the admitted provider.
      for (let round = 0; round < 20; round += 1) {
        await act(async () => { await Promise.resolve(); });
      }
      const attempts: string[][] = [];
      const sendSpy = spyOn(draftSubmit, 'submitSessionMessage').mockImplementation(async (_content: string, _providerID: string, _modelID: string, _agent?: string | null, _attachments?: Parameters<SubmitSessionMessage>[4], _agentMentionName?: string, additionalParts?: Parameters<SubmitSessionMessage>[6]) => {
        attempts.push((additionalParts ?? []).map((part) => part.text));
      });
      const content = container.querySelector<HTMLElement>('.cm-content');
      const view = content ? EditorView.findFromDOM(content) : null;
      const form = container.querySelector('form');
      if (!view || !content || !form) throw new Error('Missing composer');
      const pasted = `${portal(7)}`;
      const clipboardData = new DataTransfer();
      clipboardData.setData('text/plain', pasted);
      await act(async () => {
        content.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
        if (!view.state.doc.toString().includes(alias)) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: pasted }, userEvent: 'input.paste' });
      });
      for (let round = 0; round < 100 && converted.length < 1; round += 1) {
        await act(async () => { await Promise.resolve(); });
      }
      expect(converted).toEqual([7]);
      await act(async () => {
        view.dispatch({ changes: { from: view.state.doc.length, insert: ` ${portal(9)}` }, userEvent: 'input.type' });
      });
      await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
      // Typed alias links never convert; the send waits out the paste reads.
      for (let round = 0; round < 50 && attempts.length === 0; round += 1) {
        await act(async () => { await Promise.resolve(); });
      }
      expect(converted).toEqual([7]);
      expect(attempts).toHaveLength(1);
      const sent = attempts[0].join('\n');
      expect(sent).toContain('Context 7');
      // A typed link never leaves as a converted reference, pasted or not.
      expect(sent.match(/Context \d+/g)).toEqual(['Context 7']);
      sendSpy.mockRestore();
    });
  } finally {
    readContext = context;
    useSourceControlProviderRegistry.setState(previousRegistry);
    useSourceControlAuthStore.setState({ identities });
  }
});

for (const answer of ['fresh', 'none'] as const) {
  test(`pasting a restored portal link again replaces its old change request (${answer})`, async () => {
    const previousRegistry = useSourceControlProviderRegistry.getState();
    const { identities } = useSourceControlAuthStore.getState();
    const instance = 'https://forge.example.test';
    const alias = 'https://review.example.test';
    const descriptor = acmeDescriptor({ id: 'portal' });
    const provider = descriptor.id;
    const project = { ...issue.project, provider, instance, url: `${instance}/acme/app` };
    readContext = { ...context, provider, instance };
    useSourceControlProviderRegistry.setState({ ordered: [descriptor], byId: new Map([[provider, descriptor]]), status: 'ready', holdsList: true });
    useSourceControlAuthStore.setState({ identities: [{ provider, instance, instanceAliases: [alias] }] });
    try {
      await withComposer(async (container) => {
        await act(async () => useConfigStore.setState({ currentProviderId: 'provider', currentModelId: 'model', isConnected: true, hasEverConnected: true }));
        // The portal hands out short review links for its change requests;
        // each one canonicalizes onto the forge pull it names. The seeded
        // change request was restored from an earlier session with the short
        // link as its only source link — pasting the same link again re-reads
        // it, and the read either confirms the old pull (none) or lands on
        // the one the portal has remapped it to since (remap). Either way the
        // stale restored context is replaced, never sent alongside.
        const portal = `${alias}/acme/app/pulls/42`;
        const readAs = 42;
        const capturedChangeRequest = changeRequestContext.changeRequest;
        if (!capturedChangeRequest) throw new Error('Missing change request fixture');
        readChangeRequest = async (number) => {
          if (answer === 'none') throw new Error('The pull no longer exists');
          return {
            ...changeRequestContext,
            identity: { provider, instance },
            project,
            changeRequest: { ...capturedChangeRequest, provider, instance, project, id: String(number), number, title: `Context ${number}`, url: `${instance}/acme/app/pulls/${number}` },
          };
        };
        readIssue = async () => { throw new Error('Issues are not read in this scenario'); };
        const attempts: string[][] = [];
        spyOn(draftSubmit, 'submitSessionMessage').mockImplementation(async (_content: string, _providerID: string, _modelID: string, _agent?: string | null, _attachments?: Parameters<SubmitSessionMessage>[4], _agentMentionName?: string, additionalParts?: Parameters<SubmitSessionMessage>[6]) => {
          attempts.push((additionalParts ?? []).map((part) => part.text));
        });
        const content = container.querySelector<HTMLElement>('.cm-content');
        const view = content ? EditorView.findFromDOM(content) : null;
        const form = container.querySelector('form');
        if (!view || !content || !form) throw new Error('Missing composer');
        await act(async () => {
          view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: `${portal} ` }, selection: { anchor: portal.length + 1 }, userEvent: 'input.type' });
          useLinkedReferenceDrafts.getState().set([{
            kind: 'change-request', provider, number: 42, title: 'Restored MR', url: `${instance}/acme/app/pulls/42`,
            sourceLinks: [portal], contextText: 'restored context 42', head: '', base: '', includeDiff: false,
          }], identity('session-a'));
        });
        // The paste re-reads the link through the registry fixture: the
        // descriptor patterns match it as a pull, and the read answers with
        // the number the portal resolves it to today.
        const readNumbers: number[] = [];
        const originalRead = readChangeRequest;
        readChangeRequest = async (number) => {
          readNumbers.push(number);
          return originalRead(number);
        };
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', portal);
        await act(async () => {
          content.dispatchEvent(new ClipboardEvent('paste', { clipboardData, bubbles: true, cancelable: true }));
        });
        // The paste read asks for the pull the link's number names; the
        // answer then replaces the restored reference in the draft.
        for (let round = 0; round < 100 && readNumbers.length === 0; round += 1) {
          await act(async () => { await Promise.resolve(); });
        }
        expect(readNumbers).toEqual(answer === 'fresh' ? [42] : [42, 42]);
        // A fresh read lands its context in the draft; a failed one only
        // strips the alias link off the restored reference, which the text
        // still standing on the link keeps attached as it was.
        for (let round = 0; round < 100; round += 1) {
          const links = readLinkedReferences(identity('session-a'));
          const settled = answer === 'fresh'
            ? links.some((link) => link.kind === 'change-request' && link.title === `Context ${readAs}`)
            : true;
          if (settled) break;
          await act(async () => { await Promise.resolve(); });
        }
        await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
        for (let round = 0; round < 50 && attempts.length === 0; round += 1) {
          await act(async () => { await Promise.resolve(); });
        }
        expect(attempts).toHaveLength(1);
        const sent = attempts[0].join('\n');
        if (answer === 'fresh') expect(sent).toContain(`Context ${readAs}`);
        else expect(sent).toContain('restored context 42');
      });
    } finally {
      readContext = context;
      useSourceControlProviderRegistry.setState(previousRegistry);
      useSourceControlAuthStore.setState({ identities });
    }
  });
}
