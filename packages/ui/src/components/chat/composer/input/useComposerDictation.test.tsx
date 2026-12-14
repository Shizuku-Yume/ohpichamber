import { expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { installHookTestDom } from '@/components/session/sidebar/test-utils/testDom';
import type { ChatDraftIdentity } from '@/lib/chatDraftPersistence';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { createComposerText } from '../state/composerText';
import { useComposerDictation } from './useComposerDictation';
import { DictationTargetRevision, useComposerDictationState } from './useComposerDictationState';

const project = { runtimeKey: 'first', directory: '/one', sessionId: 'draft:work' };
const moved = { ...project, directory: '/two' };

function mount() {
    const dom = installHookTestDom();
    const root = createRoot(dom.container);
    const original = useSessionUIStore.getState().newSessionDraft;
    const text = createComposerText('typed');
    const restored: Array<{ target: ChatDraftIdentity | null; draft: string }> = [];
    const revision = { current: 0 };
    let submissions = 0;
    let actions: ReturnType<typeof useComposerDictation>;
    function Probe({ identity }: { identity: ChatDraftIdentity }) {
        const identityRef = React.useRef(identity);
        React.useEffect(() => { identityRef.current = identity; }, [identity]);
        actions = useComposerDictation({
            draftText: { currentChatDraftIdentityRef: identityRef, setMessage: text.set, composerText: text },
            i18n: { t: (key) => key },
            dictationState: useComposerDictationState(),
            editorState: { composerRef: { current: null } },
            draftHistory: { restoreDraft: (target, draft) => { restored.push({ target, draft }); } },
            sendHandlers: { handleSubmitRef: { current: async () => { submissions += 1; } } },
        });
        return null;
    }
    const render = (identity: ChatDraftIdentity, draftId = 3) => act(() => {
        useSessionUIStore.setState({ newSessionDraft: { ...original, open: true, draftId } });
        root.render(<DictationTargetRevision.Provider value={revision}><Probe identity={identity} /></DictationTargetRevision.Provider>);
    });
    render(project);
    return {
        render, revision, text, restored,
        start: () => actions.markDictationStart(),
        finish: () => actions.handleDictationInsertAndSend('spoken'),
        submissions: () => submissions,
        close: () => {
            act(() => root.unmount());
            useSessionUIStore.setState({ newSessionDraft: original });
            dom.restore();
        },
    };
}

test('a project change and a return to the same project count as two moves for a pending send', () => {
    const probe = mount();
    try {
        probe.start();
        probe.render(moved);
        probe.render(project);
        expect(probe.revision.current).toBe(2);
        probe.finish();
        expect(probe.text.get()).toBe('typed spoken ');
        expect(probe.submissions()).toBe(1);
        expect(probe.restored).toEqual([]);
    } finally { probe.close(); }
});

for (const [name, destination, draftId] of [
    ['child session', { ...moved, sessionId: 'child' }, 3],
    ['new draft', { ...moved, sessionId: 'draft:separate' }, 4],
    ['other runtime', { ...moved, runtimeKey: 'second' }, 3],
] as const) {
    test(`a late transcript after a move stays with the moved draft, never sends to the ${name}`, () => {
        const probe = mount();
        try {
            probe.start();
            probe.render(moved);
            probe.render(destination, draftId);
            probe.finish();
            expect(probe.restored).toEqual([{ target: moved, draft: 'spoken' }]);
            expect(probe.submissions()).toBe(0);
            expect(probe.text.get()).toBe('typed');
        } finally { probe.close(); }
    });
}
