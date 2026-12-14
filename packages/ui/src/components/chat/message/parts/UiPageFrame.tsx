import React from 'react';
import { dispatchPageWaiting } from '@/components/chat/lib/scroll/timelineScrollIntent';
import type { CanonicalToolView, RenderedPageAsk } from './toolView';

import { answerRenderedPage } from '@/lib/renderPageAnswer';
import { pageAnswerSummary, uiBlockAnswerData, type UiBlockAnswer } from '../../uiBlocks/answer';
import type { UiBlockHost } from '../../uiBlocks/UiBlock';
import { useUiBlockComponent } from '../../uiBlocks/useUiBlockComponent';
import { DeclinePageButton } from './DeclinePageButton';
import { usePageDecline } from './usePageDecline';
import { PageAskStatus } from './PageAskStatus';

/**
 * A page an agent showed with `ohpichamber_render` as a `ui` program: drawn
 * with the chat's own components, like a UI block in a reply. While the call
 * waits, a Button answers it; a program this client cannot draw answers it
 * with the parser's errors instead, so the agent is not left waiting on
 * fields nobody can see.
 */
export function UiPageFrame({ part, source, ask }: { part: CanonicalToolView; source: string; ask: RenderedPageAsk }) {
    const UiBlock = useUiBlockComponent();
    const [sentSummary, setSentSummary] = React.useState<string | null>(null);
    const { sessionID, callID } = part;
    const pageOpen = ask.kind === 'waiting' && sentSummary === null;
    const { decline, sendDecline, dialog, submit: deliver, submitting } = usePageDecline(sessionID, callID, pageOpen);
    const waiting = pageOpen && decline !== 'declined';

    const submit = React.useCallback(async (answer: UiBlockAnswer) => {
        const summary = pageAnswerSummary(answer.summary);
        await deliver({ summary, data: answer.data });
        setSentSummary(summary);
    }, [deliver]);

    const host = React.useMemo<UiBlockHost>(() => {
        const answered = ask.kind === 'answered' ? uiBlockAnswerData.safeParse(ask.data) : null;
        return {
            kind: 'page',
            submit: waiting && decline === 'idle' ? submit : null,
            answered: answered?.success ? answered.data : null,
        };
    }, [ask, waiting, decline, submit]);

    const reported = React.useRef(false);
    const reportNotDrawn = React.useCallback((errors: string[]) => {
        if (!waiting || reported.current) return;
        reported.current = true;
        // Another client may have reported it first; the page then no longer waits.
        void answerRenderedPage({ sessionId: sessionID, callId: callID, notDrawn: errors }).catch(() => {});
    }, [waiting, sessionID, callID]);

    // The chat brings a page that waits for an answer into view.
    const blockRef = React.useRef<HTMLDivElement>(null);
    React.useEffect(() => {
        if (waiting) dispatchPageWaiting(blockRef.current);
    }, [waiting]);

    return (
        <div ref={blockRef} className="my-2" data-ui-render-part={part.id} data-ui-render-message={part.messageID} data-waiting-page={waiting ? part.id : undefined}>
            {UiBlock
                ? (
                    <UiBlock
                        source={source}
                        complete
                        host={host}
                        onNotDrawn={reportNotDrawn}
                        actions={waiting
                            ? (note, field) => <DeclinePageButton onDecline={() => { void sendDecline(note, field.current); }} disabled={submitting || decline === 'sending'} />
                            : undefined}
                    />
                )
                : <pre dir="ltr" data-chat-quote-pending="true"><code>{source}</code></pre>}
            {dialog}
            <PageAskStatus
                ask={decline === 'declined' && ask.kind === 'waiting' ? { kind: 'declined' } : ask}
                answeredSummary={ask.kind === 'answered' ? ask.summary : sentSummary ?? undefined}
            />
        </div>
    );
}
