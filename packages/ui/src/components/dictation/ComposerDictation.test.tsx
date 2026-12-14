import { afterEach, beforeEach, expect, mock, test } from 'bun:test';
import { Window } from 'happy-dom';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { installFakeRuntimeFetch, resetFakeRuntimeFetch } from '@/lib/test-runtime-fetch';
import { resetUIStore } from '@/stores/test-support/uiStore';
import type { UseDictationOptions, DictationStatus } from '@/hooks/useDictation';

const settings = { dictationEnabled: true, dictationAutoSend: true };
const starts: number[] = [];
const completions: Array<() => void> = [];
let nextEngine = 0;

mock.module('@/hooks/useDictation', () => ({
    useDictation: (options: UseDictationOptions) => {
        const [id] = React.useState(() => nextEngine++);
        const [status, setStatus] = React.useState<DictationStatus>('idle');
        return {
            status, partialTranscript: '', duration: 0, error: null, errorReason: null,
            subscribeLevel: () => () => { },
            startDictation: async () => { starts.push(id); setStatus('recording'); },
            confirmDictation: async () => {
                setStatus('uploading');
                completions.push(() => { setStatus('idle'); options.onTranscript?.('transcript'); });
                return null;
            },
            cancelDictation: async () => { setStatus('idle'); },
            retryFailedDictation: async () => null,
            acceptPartialTranscript: () => null,
            discardFailedDictation: () => { },
        };
    },
}));
mock.module('@/stores/useConfigStore', () => ({ useConfigStore: (select: (state: typeof settings) => unknown) => select(settings) }));
mock.module('@/lib/i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }));
mock.module('@/lib/utils', () => ({ cn: (...values: unknown[]) => values.filter(Boolean).join(' ') }));
installFakeRuntimeFetch(async () => Response.json({}));
mock.module('@/lib/dictation/use-dictation-audio-source', () => ({ isDictationCaptureSupported: () => true }));
mock.module('@/hooks/useDurationTicker', () => ({ useWaitingBlink: () => '' }));
mock.module('@/components/dictation/DictationWaveform', () => ({ DictationWaveform: () => null }));
mock.module('@/components/icon/Icon', () => ({ Icon: () => null }));
mock.module('@/lib/shortcuts', () => ({ formatShortcutForDisplay: () => '', getEffectiveShortcutCombo: () => '' }));
mock.module('@/components/ui/action-toolbar', () => ({ ButtonTooltip: Passthrough, TooltipLabelWithShortcut: () => null }));
const Passthrough = ({ children }: { children?: React.ReactNode }) => <>{children}</>;
mock.module('@/components/ui/tooltip', () => ({ Tooltip: Passthrough, TooltipTrigger: Passthrough, TooltipContent: () => null }));

const { ComposerDictation } = await import('./ComposerDictation');
let root: Root;
let dom: Window;
const messages: Array<{ session: string; text: string }> = [];
const insertions: Array<{ session: string; text: string }> = [];

const Composer = ({ session }: { session: string }) => (
    <section data-chat-column={session}>
        <form id={session}>
            <div data-chat-input="true"><div className="cm-content" tabIndex={0} /></div>
            <ComposerDictation
                isMobile={false}
                footerIconButtonClass="" footerPaddingClass="" iconSizeClass="" sendIconSizeClass=""
                onInsert={(text) => insertions.push({ session, text })}
                onInsertAndSend={(text) => messages.push({ session, text: `${session} draft ${text}` })}
            />
        </form>
    </section>
);

beforeEach(async () => {
    resetFakeRuntimeFetch();
    resetUIStore();
    installFakeRuntimeFetch(async () => Response.json({}));
    dom = new Window();
    Object.assign(globalThis, {
        window: dom, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true,
        CustomEvent: dom.CustomEvent, KeyboardEvent: dom.KeyboardEvent,
        requestAnimationFrame: dom.requestAnimationFrame.bind(dom), cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
    });
    starts.length = 0;
    completions.length = 0;
    messages.length = 0;
    insertions.length = 0;
    nextEngine = 0;
    settings.dictationAutoSend = true;
    settings.dictationEnabled = true;
    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    await act(async () => root.render(<><Composer session="main" /><Composer session="pinned" /></>));
});

afterEach(async () => {
    await act(async () => root.unmount());
    await dom.happyDOM.close();
});

const focus = (session: string) => document.querySelector<HTMLElement>(`#${session} .cm-content`)!.focus();
const toggle = async (composer?: HTMLFormElement) => {
    await act(async () => window.dispatchEvent(new CustomEvent('ohpichamber:dictation-toggle', { detail: { composer } })));
};
const finish = async () => {
    expect(completions).toHaveLength(1);
    await act(async () => completions[0]());
};

test('microphone and insert preserve editor focus without submitting the draft', async () => {
    focus('pinned');
    const editor = document.activeElement;
    const press = async (action: string) => {
        const control = document.querySelector<HTMLButtonElement>(`#pinned button[aria-label="chat.dictation.${action}"]`)!;
        expect(control.type).toBe('button');
        const touch = new window.PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true, cancelable: true });
        const mouse = new window.MouseEvent('mousedown', { bubbles: true, cancelable: true });
        control.dispatchEvent(touch);
        control.dispatchEvent(mouse);
        expect(touch.defaultPrevented).toBe(true);
        expect(mouse.defaultPrevented).toBe(true);
        await act(async () => control.click());
        expect(document.activeElement).toBe(editor);
    };
    await press('start');
    expect(starts).toEqual([1]);
    await press('insert');
    await finish();
    expect(insertions).toEqual([{ session: 'pinned', text: 'transcript' }]);
    expect(messages).toEqual([]);
});

for (const session of ['main', 'pinned']) {
    test(`shortcut sends exactly once to the selected ${session} composer`, async () => {
        focus(session);
        await toggle();
        expect(starts).toEqual([session === 'main' ? 0 : 1]);
        // Confirmation stays with the recording even if another composer takes focus.
        focus(session === 'main' ? 'pinned' : 'main');
        await toggle();
        await finish();
        expect(messages).toEqual([{ session, text: `${session} draft transcript` }]);
    });
}

test('turning dictation off during a recording keeps its controls until it ends', async () => {
    focus('main');
    await toggle();
    settings.dictationEnabled = false;
    const render = () => act(async () => root.render(<><Composer session="main" /><Composer session="pinned" /></>));
    await render();
    expect(document.querySelector('#main [data-composer-dictation]')).not.toBeNull();
    expect(document.querySelector('#pinned [data-composer-dictation]')).toBeNull();
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    await act(async () => document.activeElement!.dispatchEvent(enter));
    await finish();
    expect(messages).toEqual([{ session: 'main', text: 'main draft transcript' }]);
    expect(document.querySelector('[data-composer-dictation]')).toBeNull();
});

test('Enter confirms only the recording owner and does not submit the other form', async () => {
    focus('pinned');
    await toggle();
    focus('main');
    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });
    await act(async () => document.activeElement!.dispatchEvent(enter));
    expect(enter.defaultPrevented).toBe(true);
    await finish();
    expect(messages).toEqual([{ session: 'pinned', text: 'pinned draft transcript' }]);
});

test('mobile trigger addresses its own composer despite focus elsewhere', async () => {
    focus('main');
    await toggle(document.querySelector<HTMLFormElement>('#pinned')!);
    expect(starts).toEqual([1]);
    await toggle();
    await finish();
    expect(messages).toEqual([{ session: 'pinned', text: 'pinned draft transcript' }]);
});

test('without composer focus the shortcut starts only the main composer', async () => {
    await toggle();
    expect(starts).toEqual([0]);
});

test('a collapsed mobile composer can start without a mounted editor', async () => {
    document.querySelectorAll('[data-chat-input]').forEach((editor) => editor.remove());
    await toggle();
    expect(starts).toEqual([0]);
});

test('a mic in another composer cannot start or confirm the owned recording', async () => {
    focus('pinned');
    await toggle();
    await toggle(document.querySelector<HTMLFormElement>('#main')!);
    await act(async () => document.querySelector<HTMLButtonElement>('#main button')!.click());
    expect(starts).toEqual([1]);
    expect(completions).toHaveLength(0);
    await toggle();
    await toggle();
    await finish();
    expect(messages).toEqual([{ session: 'pinned', text: 'pinned draft transcript' }]);
});

test('cancel releases ownership so the next shortcut can record in the other composer', async () => {
    focus('pinned');
    await toggle();
    await act(async () => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    focus('main');
    await toggle();
    expect(starts).toEqual([1, 0]);
    expect(messages).toEqual([]);
});

test('auto-send disabled inserts only in the selected composer', async () => {
    settings.dictationAutoSend = false;
    await act(async () => root.render(<><Composer session="main" /><Composer session="pinned" /></>));
    focus('pinned');
    await toggle();
    await toggle();
    await finish();
    expect(messages).toEqual([]);
    expect(insertions).toEqual([{ session: 'pinned', text: 'transcript' }]);
});

test('a start-only request starts an idle composer but never confirms its recording', async () => {
    const main = document.querySelector<HTMLFormElement>('#main')!;
    const startOnly = () => act(async () => { window.dispatchEvent(new CustomEvent('ohpichamber:dictation-toggle', { detail: { composer: main, startOnly: true } })); });
    await startOnly();
    expect(starts).toEqual([0]);
    await startOnly();
    expect(starts).toEqual([0]);
    expect(completions).toHaveLength(0);
    expect(messages).toEqual([]);
});

const { ComposerRecordingHost } = await import('./ComposerDictation');

for (const overlay of ['selection', 'read-only']) {
    test(`${overlay} keeps one accessible recorder, leaves navigation keys alone and can only insert`, async () => {
        const states: boolean[] = [];
        const report = (active: boolean) => { states.push(active); };
        const render = (covered: boolean) => act(async () => root.render(
            <ComposerRecordingHost covered={covered} onRecordingChange={report}>
                {covered && overlay === 'selection' ? null : (
                    <div hidden={covered}><Composer session="main" /></div>
                )}
            </ComposerRecordingHost>,
        ));
        await render(false);
        focus('main');
        await toggle();
        expect(starts).toHaveLength(1);
        await render(true);
        expect(document.querySelector('[role="dialog"]')?.closest('[hidden]')).toBeNull();
        expect(document.querySelector('button[aria-label="chat.dictation.insertAndSend"]')).toBeNull();
        expect(document.querySelector('button[aria-label="chat.dictation.insert"]')).not.toBeNull();
        for (const key of ['Escape', 'Enter']) {
            const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
            await act(async () => window.dispatchEvent(event));
            expect(event.defaultPrevented).toBe(false);
        }
        expect(completions).toHaveLength(0);
        await toggle();
        await render(false);
        await finish();
        expect(starts).toHaveLength(1);
        expect(messages).toEqual([]);
        expect(insertions).toEqual([{ session: 'main', text: 'transcript' }]);
        expect(states.at(-1)).toBe(false);
    });
}

test('returning from selection before confirming restores controls without another microphone start', async () => {
    const render = (selecting: boolean) => act(async () => root.render(
        <ComposerRecordingHost covered={selecting} onRecordingChange={() => {}}>
            {!selecting && <Composer session="main" />}
        </ComposerRecordingHost>,
    ));
    await render(false);
    await toggle();
    await render(true);
    await render(false);
    expect(document.querySelector('#main [role="dialog"]')).not.toBeNull();
    await toggle();
    await finish();
    expect(starts).toHaveLength(1);
    expect(messages).toHaveLength(1);
});

test('a draft that moved before the transcript returned keeps a confirmed send as unsent text', async () => {
    const { DictationTargetRevision } = await import('@/components/chat/composer/input/useComposerDictationState');
    const revision = { current: 0 };
    await act(async () => root.render(
        <DictationTargetRevision.Provider value={revision}>
            <Composer session="main" />
        </DictationTargetRevision.Provider>,
    ));
    focus('main');
    await toggle();
    await toggle();
    revision.current += 1;
    await finish();
    expect(messages).toEqual([]);
    expect(insertions).toEqual([{ session: 'main', text: 'transcript' }]);
});
