import { afterEach, expect, test } from 'bun:test';
import { contextWindowMessageSchema } from './protocol';
import { matchesOwnerComposer, setOwnerComposerForwarder, type ComposerHandoff } from './ownerComposer';
import { addReceivedPageToChat } from '@/components/chat/sharePages/received/addReceivedPageToChat';
import { focusChatInput } from '@/components/chat/composer/editor/dom';
import { usePendingComposerReferences } from '@/components/chat/composer/pendingComposerReferences';

afterEach(() => setOwnerComposerForwarder(null));

test('a detached page is handed to the owner, without local writes or private page contents', () => {
  const writes: ComposerHandoff['write'][] = [];
  setOwnerComposerForwarder((write) => writes.push(write));
  const page = { receivedId: 'page-3', host: 'app.invalid', title: 'Report', opened: false, source: 'not forwarded' };
  const before = usePendingComposerReferences.getState().pending;
  addReceivedPageToChat(page);
  focusChatInput();
  expect(writes).toEqual([
    { kind: 'page', receivedId: 'page-3', host: 'app.invalid', title: 'Report', opened: false },
    { kind: 'focus' },
  ]);
  expect(usePendingComposerReferences.getState().pending).toBe(before);
});

test('a panel message cannot cross an owner, session, draft or host boundary', () => {
  const ownerId = 'main-chat';
  const target = { runtimeKey: 'local', sessionId: 'session', draftId: null };
  const message: ComposerHandoff = { kind: 'composer', ownerId, target, write: { kind: 'text', text: 'selected' } };
  expect(contextWindowMessageSchema.parse(message)).toEqual(message);
  expect(matchesOwnerComposer(message, ownerId, target)).toBe(true);
  expect(matchesOwnerComposer(message, 'other', target)).toBe(false);
  for (const changed of [{ runtimeKey: 'other' }, { sessionId: 'wrong' }, { draftId: 3 }]) {
    expect(matchesOwnerComposer(message, ownerId, { ...target, ...changed })).toBe(false);
  }
  expect(contextWindowMessageSchema.safeParse({ ...message, write: { kind: 'page', source: 'secret' } }).success).toBe(false);
  expect(contextWindowMessageSchema.safeParse({ ...message, write: { kind: 'text', text: 'ok', command: 'other' } }).success).toBe(false);
});

test('the live owner appends in its session, focuses the main editor and rejects a stale handoff', async () => {
  const { startContextWindowOwner } = await import('./owner');
  const { useContextWindowStore } = await import('./store');
  const { useSessionUIStore } = await import('@/sync/session-ui-store');
  const { useInputStore } = await import('@/sync/input-store');
  const previous = ['window', 'document', 'BroadcastChannel', 'requestAnimationFrame'].map((key) => ({
    key, descriptor: Object.getOwnPropertyDescriptor(globalThis, key),
  }));
  const messages: unknown[] = [];
  let receive: (message: unknown) => void = () => { throw new Error('no receiver'); };
  let focused = 0;
  const editor = { closest: () => null, focus: () => { focused++; } };
  const calls: string[] = [];
  const mockWindow = Object.assign(new EventTarget(), {
    location: { origin: 'ohpichamber-ui://app' },
    __OHPICHAMBER_ELECTRON__: { runtime: 'electron' },
    __OHPICHAMBER_DESKTOP__: { invoke: async (cmd: string) => { calls.push(cmd); return true; } },
  });
  const originalSession = useSessionUIStore.getState();
  const originalInput = useInputStore.getState();
  const pending = usePendingComposerReferences.getState();
  const originalContext = useContextWindowStore.getState();
  let stop = () => {};
  try {
    Object.defineProperties(globalThis, {
      window: { configurable: true, value: mockWindow },
      document: { configurable: true, value: { querySelectorAll: () => [editor] } },
      requestAnimationFrame: { configurable: true, value: (fn: () => void) => fn() },
      BroadcastChannel: { configurable: true, value: class {
        set onmessage(fn: (input: { data: unknown }) => void) { receive = (data) => fn({ data }); }
        postMessage(message: unknown) { messages.push(message); }
        close() {}
      } },
    });
    useSessionUIStore.setState({ currentSessionId: 'session-a', newSessionDraft: { ...originalSession.newSessionDraft, open: false } });
    useContextWindowStore.setState({ detached: true });
    stop = startContextWindowOwner();
    const hello = contextWindowMessageSchema.parse(messages[0]);
    const ownerId = hello.ownerId;
    receive({ kind: 'panel-hello', ownerId });
    const follow = contextWindowMessageSchema.parse(messages[1]);
    if (follow.kind !== 'follow') throw new Error('owner did not publish its state');
    const envelope = { ownerId, kind: 'composer', target: follow.state.composerTarget };
    receive({ ...envelope, write: { kind: 'text', text: 'first' } });
    expect(useInputStore.getState()).toMatchObject({ pendingInputText: 'first', pendingInputMode: 'append' });
    expect(focused).toBe(1);
    expect(calls).toContain('desktop_focus_window');
    const page = { ...envelope, write: { kind: 'page', receivedId: 'page-2', host: 'share.invalid', opened: false, title: 'Page' } };
    receive(page);
    receive(page);
    expect(usePendingComposerReferences.getState().pending).toHaveLength(1);
    expect(usePendingComposerReferences.getState().pending[0]?.target).toEqual({ kind: 'session', sessionId: 'session-a' });
    useSessionUIStore.setState({ currentSessionId: 'session-b' });
    receive({ ...envelope, write: { kind: 'text', text: 'stale' } });
    expect(useInputStore.getState().pendingInputText).toBe('first');
  } finally {
    stop();
    useSessionUIStore.setState(originalSession);
    useInputStore.setState(originalInput);
    usePendingComposerReferences.setState(pending);
    useContextWindowStore.setState(originalContext);
    for (const { key, descriptor } of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else Reflect.deleteProperty(globalThis, key);
    }
  }
});
