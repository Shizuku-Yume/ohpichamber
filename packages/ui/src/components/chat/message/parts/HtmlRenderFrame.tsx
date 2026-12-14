import React from 'react';

import { toast } from '@/components/ui';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { pageAnswerSummary } from '../../uiBlocks/answer';
import { ToolbarTooltipButton } from '@/components/ui/action-toolbar';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/spinner';
import { useFrameAnnotation } from '@/components/browser/useFrameAnnotation';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import type { BrowserAnnotationPayload } from '@/lib/browser/contract';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { useUIStore } from '@/stores/useUIStore';
import type { CanonicalToolView, RenderedPageAsk } from './toolView';
import { renderedPage } from './pageRenderView';
import { answerRenderedPage } from '@/lib/renderPageAnswer';
import { openExternalUrl } from '@/lib/url';
import type { ChatQuoteAnchor } from '@/lib/chatQuoteAnchor';
import { useConfigStore } from '@/stores/useConfigStore';
import { dispatchFrameScroll, dispatchPageWaiting } from '@/components/chat/lib/scroll/timelineScrollIntent';
import { useChatSurfaceMode } from '@/components/chat/useChatSurfaceMode';
import { dispatchFrameSelection, frameRectInApp } from '../frameSelection';
import {
    clearOtherPageSelections,
    emitPageMarkClick,
    getPageMarks,
    registerPageFrame,
    subscribePageMarks,
    type PageFrameHandle,
} from '../pageQuoteBridge';
import { TextSelectionMenu } from '../TextSelectionMenu';
import {
    HTML_RENDER_MIN_HEIGHT,
    buildHtmlRenderDocument,
    clampHtmlRenderHeight,
    htmlRenderAnswerStateMessage,
    htmlRenderClearSelectionMessage,
    htmlRenderFileName,
    htmlRenderMarksMessage,
    htmlRenderPointerMessage,
    htmlRenderRevealMessage,
    htmlRenderSubmitReply,
    htmlRenderThemeMessage,
    readHtmlRenderFrameMessage,
    type HtmlRenderAnswerState,
    type HtmlRenderKeyChord,
    type HtmlRenderSubmission,
} from './htmlRender';
import { useRenderPageHtml } from './renderPageImages';
import { saveFile } from './saveFile';
import { useHtmlRenderTheme } from './useHtmlRenderTheme';
import { DeclinePageButton } from './DeclinePageButton';
import { usePageDecline } from './usePageDecline';
import { PageAskStatus } from './PageAskStatus';
import { UiPageFrame } from './UiPageFrame';
import { problemMessage } from '@/lib/problemMessage';

// A timeline row unmounts when it scrolls away and mounts again when it comes
// back. The page's last height is kept per call, so it comes back at its size
// instead of growing from the minimum under the reader's scroll.
const MAX_REMEMBERED_HEIGHTS = 500;
const rememberedHeights = new Map<string, number>();
const rememberHeight = (id: string, height: number) => {
    rememberedHeights.delete(id);
    rememberedHeights.set(id, height);
    if (rememberedHeights.size > MAX_REMEMBERED_HEIGHTS) {
        const oldest = rememberedHeights.keys().next().value;
        if (oldest !== undefined) rememberedHeights.delete(oldest);
    }
};

/**
 * Replays a chord the page passed on as if it had been pressed on the frame
 * element, so the app's shortcut handling sees an ordinary key outside any
 * text field. The matching keyup follows at once: the real one fires inside
 * the page, and the app tracks held keys for its digit shortcuts.
 */
function replayKeyChord(frame: HTMLIFrameElement, chord: HtmlRenderKeyChord) {
    for (const type of ['keydown', 'keyup'] as const) {
        frame.dispatchEvent(new KeyboardEvent(type, { ...chord, bubbles: true, cancelable: true, composed: true }));
    }
}

const NO_ANSWER: HtmlRenderAnswerState = { waiting: false, answer: null };
const NO_RECT = { top: 0, left: 0, width: 0, height: 0 };

interface HtmlRenderDocumentProps {
    /** The `ohpichamber_render` call this page belongs to: quotes taken in it are anchored to it. */
    partId: string;
    html: string;
    title: string;
    className?: string;
    style?: React.CSSProperties;
    /** Nothing around the frame scrolls: the page's scrolling stops at its edges without bouncing. */
    contained?: boolean;
    answerState?: HtmlRenderAnswerState;
    /** Delivers what the page sent with `ohpichamber.submit`; rejects with the reason it was not delivered. */
    onSubmit?: (submission: HtmlRenderSubmission) => Promise<void>;
    /** The user clicked the Decline the page shows beside its last button. */
    onDecline?: () => Promise<boolean>;
    /** Whether the page found a button to put its Decline beside. */
    onDeclinePlaced?: (placed: boolean) => void;
    onScriptError?: (errors: string[]) => void;
    onContentHeight?: (height: number) => void;
    /** Receives the frame, for a caller that drives the page from outside (annotation). */
    frameRef?: React.RefObject<HTMLIFrameElement | null>;
}

/**
 * The page in a sandboxed frame. No `allow-same-origin`: the page runs in an
 * opaque origin and cannot reach the app's storage, credentials or DOM. A
 * theme switch is posted to the page instead of rebuilding it, so whatever
 * state its script holds survives. The page's selections, quote marks and
 * reveals pass through here to the chat (see pageQuoteBridge.ts).
 */
function HtmlRenderDocument({
    partId, html, title, className, style, contained = false, answerState = NO_ANSWER, onSubmit, onDecline, onDeclinePlaced, onScriptError, onContentHeight, frameRef: outerFrameRef,
}: HtmlRenderDocumentProps) {
    const { t } = useI18n();
    const theme = useHtmlRenderTheme();
    const [initialTheme] = React.useState(theme);
    const [initialAnswerState] = React.useState(answerState);
    const [declineLabel] = React.useState(() => t('chat.htmlRender.decline'));
    const srcDoc = React.useMemo(
        () => buildHtmlRenderDocument(html, initialTheme, { contained, answerState: initialAnswerState, declineLabel }),
        [contained, declineLabel, html, initialAnswerState, initialTheme],
    );
    const frameRef = React.useRef<HTMLIFrameElement>(null);
    const setFrame = React.useCallback((node: HTMLIFrameElement | null) => {
        frameRef.current = node;
        if (outerFrameRef) outerFrameRef.current = node;
    }, [outerFrameRef]);
    const handleRef = React.useRef<PageFrameHandle | null>(null);
    // A reveal that arrives before the page has loaded waits for it.
    const loadedRef = React.useRef(false);
    const pendingRevealRef = React.useRef<ChatQuoteAnchor | null>(null);

    // Theme and answer changes are posted, so whatever the page's script holds
    // (the user's half-made choice) survives them.
    const postState = React.useCallback(() => {
        // An opaque-origin page accepts messages only addressed to any origin.
        frameRef.current?.contentWindow?.postMessage(htmlRenderThemeMessage(theme), '*');
        frameRef.current?.contentWindow?.postMessage(htmlRenderAnswerStateMessage(answerState), '*');
    }, [answerState, theme]);
    React.useEffect(postState, [postState]);

    const submitRef = React.useRef({ answerState, onSubmit, onDecline, onDeclinePlaced, onScriptError });
    React.useLayoutEffect(() => {
        submitRef.current = { answerState, onSubmit, onDecline, onDeclinePlaced, onScriptError };
    }, [answerState, onSubmit, onDecline, onDeclinePlaced, onScriptError]);

    const postMarks = React.useCallback(() => {
        frameRef.current?.contentWindow?.postMessage(htmlRenderMarksMessage(getPageMarks(partId)), '*');
    }, [partId]);
    React.useEffect(() => {
        postMarks();
        return subscribePageMarks(partId, postMarks);
    }, [partId, postMarks]);

    // The page shows its horizontal scrollbar only while the pointer is over
    // it; a page loaded under the pointer learns that on load.
    const pointerOverRef = React.useRef(false);
    const postPointer = React.useCallback((over: boolean) => {
        pointerOverRef.current = over;
        frameRef.current?.contentWindow?.postMessage(htmlRenderPointerMessage(over), '*');
    }, []);

    // A page flashed white for a moment each time the timeline mounted it
    // again while scrolling: what a new frame paints before the page's own
    // document (an empty document, a frame process without its first frame)
    // is not the page, and under the app's dark theme it came out white. The
    // frame stays hidden until the page has drawn itself: its first size
    // report (sent once it is laid out, before slow images finish) or its
    // load, whichever comes first. Its space is already held at the page's
    // remembered height. A later load swaps documents without an empty one
    // in between, so the frame stays shown. Hidden by opacity: Chromium may
    // throttle the rendering of a cross-origin frame under visibility:hidden,
    // and the size report would then wait for the load.
    const [shown, setShown] = React.useState(false);
    const handleLoad = React.useCallback(() => {
        setShown(true);
        loadedRef.current = true;
        postState();
        postMarks();
        if (pointerOverRef.current) postPointer(true);
        const pending = pendingRevealRef.current;
        pendingRevealRef.current = null;
        if (pending) frameRef.current?.contentWindow?.postMessage(htmlRenderRevealMessage(pending), '*');
    }, [postMarks, postPointer, postState]);

    React.useEffect(() => {
        const frame = frameRef.current;
        if (!frame) return;
        const handle: PageFrameHandle = {
            partId,
            reveal: (anchor) => {
                frame.scrollIntoView({ block: 'center', inline: 'nearest' });
                if (loadedRef.current) {
                    frame.contentWindow?.postMessage(htmlRenderRevealMessage(anchor), '*');
                } else {
                    pendingRevealRef.current = anchor;
                }
            },
            clearSelection: (dismiss = true) => {
                frame.contentWindow?.postMessage(htmlRenderClearSelectionMessage(), '*');
                dispatchFrameSelection(frame, { text: '', rect: NO_RECT, dismiss });
            },
        };
        handleRef.current = handle;
        const unregister = registerPageFrame(handle);
        return () => {
            unregister();
            handleRef.current = null;
        };
    }, [partId]);

    React.useEffect(() => {
        const handleMessage = (event: MessageEvent) => {
            const frame = frameRef.current;
            if (!frame || event.source !== frame.contentWindow) return;
            const message = readHtmlRenderFrameMessage(event);
            if (message?.kind === 'size') {
                setShown(true);
                onContentHeight?.(message.height);
            }
            if (message?.kind === 'open-link') void openExternalUrl(message.url);
            if (message?.kind === 'key') replayKeyChord(frame, message.chord);
            if (message?.kind === 'scroll') dispatchFrameScroll(frame, message.direction);
            if (message?.kind === 'submit') {
                const reply = (error?: string) => frame.contentWindow?.postMessage(htmlRenderSubmitReply(message.id, error), '*');
                const { answerState: current, onSubmit: deliver } = submitRef.current;
                if (!deliver || !current.waiting) return reply('This page is not waiting for an answer');
                // The page's own check can be skipped by the page, so the
                // gesture is checked here too: a click in the frame activates
                // this window as well, and a page that sends on its own does not.
                if (navigator.userActivation && !navigator.userActivation.isActive) return reply('ohpichamber.submit works only from a click');
                if (!message.submission.summary) return reply('summary is required: the choice in a few words');
                deliver(message.submission).then(() => reply(), (error) => reply(error instanceof Error ? error.message : String(error)));
            }
            if (message?.kind === 'decline') {
                const { answerState: current, onDecline: decline } = submitRef.current;
                // Like an answer, only a click while the page waits declines it.
                // Refused, the page gets its state back, which turns its Decline on again.
                if (!decline || !current.waiting || (navigator.userActivation && !navigator.userActivation.isActive)) {
                    frame.contentWindow?.postMessage(htmlRenderAnswerStateMessage(current), '*');
                } else {
                    void decline().then((declined) => {
                        if (!declined) frameRef.current?.contentWindow?.postMessage(htmlRenderAnswerStateMessage(submitRef.current.answerState), '*');
                    });
                }
            }
            if (message?.kind === 'decline-placed') submitRef.current.onDeclinePlaced?.(message.placed);
            if (message?.kind === 'script-error') submitRef.current.onScriptError?.(message.errors);
            if (message?.kind === 'selection') {
                const handle = handleRef.current;
                if (message.text || message.dismiss) {
                    window.getSelection()?.removeAllRanges();
                    if (handle) clearOtherPageSelections(handle, Boolean(message.text));
                }
                dispatchFrameSelection(frame, {
                    text: message.text,
                    rect: message.rect,
                    anchor: message.anchor ? { ...message.anchor, page: { partId } } : undefined,
                    clear: handle?.clearSelection,
                });
            }
            // Escape in the page closes the menu for its selection, as it does
            // for a selection in the chat.
            if (message?.kind === 'selection-escape') handleRef.current?.clearSelection();
            if (message?.kind === 'mark-click') {
                emitPageMarkClick({
                    partId,
                    markId: message.id,
                    measure: () => frameRectInApp(frame, message.rect),
                    // In the full-screen dialog the popover must render inside it to be usable.
                    portalTarget: frame.closest<HTMLElement>('[data-slot="dialog-content"]'),
                });
            }
        };
        window.addEventListener('message', handleMessage);
        return () => window.removeEventListener('message', handleMessage);
    }, [onContentHeight, partId]);

    return (
        <iframe
            ref={setFrame}
            title={title}
            srcDoc={srcDoc}
            sandbox="allow-scripts allow-forms"
            onLoad={handleLoad}
            onPointerEnter={() => postPointer(true)}
            onPointerLeave={() => postPointer(false)}
            className={className}
            // A frame whose color scheme differs from the page's own paints an
            // opaque canvas; matching it keeps the page on the chat background.
            style={{ ...style, colorScheme: theme.appearance, opacity: shown ? undefined : 0 }}
        />
    );
}

/**
 * The page in the full-screen dialog: inset from the dialog's edges, and as
 * tall as it needs. The dialog grows with it up to the window and the page
 * scrolls inside past that, so a short page leaves no empty half-screen.
 */
function FullscreenPage({ partId, messageId, html, title, initialHeight, answerState, onSubmit, onDecline, controls }: {
    partId: string;
    messageId: string;
    html: string;
    title: string;
    initialHeight: number;
    answerState: HtmlRenderAnswerState;
    onSubmit: (submission: HtmlRenderSubmission) => Promise<void>;
    onDecline: () => Promise<boolean>;
    controls: React.ReactNode;
}) {
    const [height, setHeight] = React.useState(initialHeight);
    const handleContentHeight = React.useCallback((contentHeight: number) => setHeight(Math.ceil(contentHeight)), []);
    return (
        <PageSelectionScope messageId={messageId} className="flex min-h-0 flex-col px-5 pb-5">
            <HtmlRenderDocument
                partId={partId}
                html={html}
                title={title}
                className="block min-h-0 w-full shrink border-0 bg-transparent"
                style={{ height }}
                contained
                answerState={answerState}
                onSubmit={onSubmit}
                onDecline={onDecline}
                onContentHeight={handleContentHeight}
            />
            {controls}
        </PageSelectionScope>
    );
}

/**
 * Wraps a page with the selection menu for the text selected in it. Every page
 * owns its menu, so the page works wherever it is drawn: in its message, hoisted
 * into the live turn (outside any message body), or full screen in a dialog.
 * The menu attributes the selection to `messageId`, the message that owns the
 * `ohpichamber_render` call.
 */
function PageSelectionScope({
    messageId,
    className,
    style,
    partId,
    children,
}: {
    messageId: string;
    className?: string;
    style?: React.CSSProperties;
    partId?: string;
    children: React.ReactNode;
}) {
    const scopeRef = React.useRef<HTMLDivElement>(null);
    const chatSurfaceMode = useChatSurfaceMode();
    const showMessageTTSButtons = useConfigStore((state) => state.showMessageTTSButtons);
    return (
        <div ref={scopeRef} className={className} style={style} data-html-render={partId}>
            {children}
            <TextSelectionMenu
                containerRef={scopeRef}
                readingKey={messageId}
                canReadAloud={chatSurfaceMode !== 'mini-chat' && showMessageTTSButtons}
                frameSelections
            />
        </div>
    );
}

/** The page an `ohpichamber_render` call showed, or nothing for any other part. */
export function ShownPage({ part }: { part: CanonicalToolView }) {
    // Kept while the call's state is the same object, so the page is not sent
    // its answer state again on every render.
    const { t } = useI18n();
    const page = React.useMemo(() => renderedPage(part), [part]);
    if (!page) return null;
    const pageKey = JSON.stringify([part.sessionID, part.callID]);
    if (page.ui) return <UiPageFrame key={pageKey} part={part} source={page.ui} ask={page.ask} />;
    return <HtmlRenderFrame key={pageKey} part={part} html={page.html} title={page.title || t('chat.htmlRender.untitled')} ask={page.ask} />;
}

interface HtmlRenderFrameProps {
    /** The call; selections and quotes in the page are attributed to its message. */
    part: CanonicalToolView;
    html: string;
    title: string;
    ask: RenderedPageAsk;
}

/**
 * A page an agent showed with `ohpichamber_render`, inline in the reply. The
 * frame takes the height the page reports, so the page scrolls with the chat;
 * annotation, full screen and download sit in a row above it.
 */
function HtmlRenderFrame({ part, html, title, ask }: HtmlRenderFrameProps) {
    const { t } = useI18n();
    const partId = part.id;
    const messageId = part.messageID;
    const theme = useHtmlRenderTheme();
    // The page with its local images in place; null while they load, and the
    // frame keeps the page's space meanwhile.
    const loadedHtml = useRenderPageHtml(part, html);
    const pageHtml = loadedHtml ?? html;
    const [height, setHeight] = React.useState(() => rememberedHeights.get(partId) ?? HTML_RENDER_MIN_HEIGHT);
    const [fullscreen, setFullscreen] = React.useState(false);

    // The browser panel's annotation, on the page in its message: the agent
    // learns which element or area the user means, with a screenshot on the
    // desktop. Like the panel, a pointer tool: phones and VS Code do not get it.
    const frameRef = React.useRef<HTMLIFrameElement>(null);
    const directory = useEffectiveDirectory() ?? '';
    const describePage = React.useCallback((payload: BrowserAnnotationPayload): BrowserAnnotationPayload => (
        // The frame's own address is about:srcdoc; the page's title is what names it in the chat.
        { ...payload, pageUrl: '', pageTitle: title }
    ), [title]);
    const annotation = useFrameAnnotation({
        frameRef,
        directory,
        pageKey: partId,
        intro: t('chat.htmlRender.annotate.intro'),
        describePage,
    });

    const handleContentHeight = React.useCallback((contentHeight: number) => {
        const next = clampHtmlRenderHeight(contentHeight);
        rememberHeight(partId, next);
        setHeight(next);
    }, [partId]);

    // On a phone the page is already as wide as the screen, so neither a
    // bigger view nor a saved file helps there.
    const isMobile = useUIStore((state) => state.isMobile);
    const handleDownload = React.useCallback(async () => {
        const fileName = htmlRenderFileName(title);
        // The saved page carries the theme it was viewed in, so it opens the
        // same way outside the app.
        const file = new File([buildHtmlRenderDocument(pageHtml, theme)], fileName, { type: 'text/html' });
        try {
            await saveFile(file);
        } catch (error) {
            toast.error(problemMessage(error, t('chat.htmlRender.downloadFailed')));
        }
    }, [pageHtml, t, theme, title]);

    const [sent, setSent] = React.useState<HtmlRenderSubmission | null>(null);
    const [note, setNote] = React.useState('');
    const [noteOpen, setNoteOpen] = React.useState(false);
    const noteRef = React.useRef<HTMLTextAreaElement>(null);
    const answeredSummary = ask.kind === 'answered' ? ask.summary : sent?.summary;
    const [scriptErrors, setScriptErrors] = React.useState<string[] | null>(null);
    const [notDrawnReport, setNotDrawnReport] = React.useState<'idle' | 'sending' | 'sent' | 'failed'>('idle');
    const notDrawnSent = notDrawnReport === 'sent';
    const pageOpen = ask.kind === 'waiting' && answeredSummary === undefined && !notDrawnSent;
    const { decline, sendDecline, dialog, submit, submitting } = usePageDecline(
        part.sessionID, part.callID, pageOpen && notDrawnReport !== 'sending',
    );
    const waiting = pageOpen && decline !== 'declined';
    const canAnswer = waiting && !submitting && decline === 'idle' && notDrawnReport !== 'sending';
    const handleDecline = React.useCallback(() => sendDecline(note, noteRef.current), [note, sendDecline]);
    const answerState = React.useMemo<HtmlRenderAnswerState>(() => {
        if (ask.kind === 'answered') return { waiting: false, answer: ask.data };
        return { waiting: canAnswer, answer: sent?.data ?? null };
    }, [ask, sent, canAnswer]);
    const handleSubmit = React.useCallback(async (submission: HtmlRenderSubmission) => {
        await submit(submission);
        setSent(submission);
    }, [submit]);
    const answerWithNote = () => {
        const trimmed = note.trim();
        if (!trimmed || !canAnswer) return;
        const summary = pageAnswerSummary(`${t('chat.uiBlock.note.label')}: ${trimmed}`);
        void submit({ summary, data: { note: trimmed } }).then(() => setSent({ summary, data: null }), () => {});
    };
    const notDrawn = scriptErrors !== null && (waiting || notDrawnSent || ask.kind === 'not-drawn');
    const handleScriptError = React.useCallback((errors: string[]) => {
        setScriptErrors(errors);
        if (!canAnswer || notDrawnReport !== 'idle') return;
        setNotDrawnReport('sending');
        answerRenderedPage({ sessionId: part.sessionID, callId: part.callID, notDrawn: errors })
            .then(() => setNotDrawnReport('sent'), () => setNotDrawnReport('failed'));
    }, [canAnswer, notDrawnReport, part.callID, part.sessionID]);
    const canAnnotate = loadedHtml !== null && !notDrawn;
    // The page puts Decline beside its own last button; only a page without
    // one gets it under the page. Unknown until the page has loaded.
    const [declineInPage, setDeclineInPage] = React.useState<boolean | null>(null);
    const declineButton = waiting && declineInPage === false
        ? <DeclinePageButton onDecline={() => { void handleDecline(); }} disabled={!canAnswer} />
        : null;
    const noteShown = waiting && !notDrawn && loadedHtml !== null;
    const controls = noteShown || declineButton ? (
        <div className="mt-2 flex shrink-0 flex-col gap-2">
            {noteShown && (noteOpen ? (
                <Textarea
                    ref={noteRef}
                    className="min-h-10"
                    maxLength={4000}
                    value={note}
                    aria-label={t('chat.uiBlock.note.label')}
                    placeholder={t('chat.uiBlock.note.placeholder')}
                    onChange={(event) => setNote(event.target.value)}
                    disabled={!canAnswer}
                    rows={2}
                    autoFocus
                />
            ) : (
                <Button type="button" variant="ghost" size="xs" className="w-fit" disabled={!canAnswer} onClick={() => setNoteOpen(true)}>
                    {t('chat.uiBlock.note.add')}
                </Button>
            ))}
            {declineButton || (noteShown && noteOpen) ? (
                <div className="flex flex-wrap items-center gap-2">
                    {noteShown && noteOpen ? (
                        <Button type="button" variant="outline" disabled={!canAnswer || !note.trim()} onClick={answerWithNote}>
                            {t('chat.uiBlock.note.answerOnly')}
                        </Button>
                    ) : null}
                    {declineButton}
                </div>
            ) : null}
        </div>
    ) : null;
    // The chat brings a page that waits for an answer into view, and again
    // as its height arrives: an off-screen frame reports its size only once
    // it is scrolled into view.
    const blockRef = React.useRef<HTMLDivElement>(null);
    const attachPage = React.useCallback((node: HTMLDivElement | null) => {
        blockRef.current = node;
        if (!node) return;
        return () => {
            blockRef.current = null;
            setFullscreen(false);
        };
    }, []);
    React.useEffect(() => {
        if (waiting) dispatchPageWaiting(blockRef.current);
    }, [height, waiting]);

    return (
        <div ref={attachPage} className="group/html-render my-2" data-waiting-page={waiting ? partId : undefined}>
            {isMobile ? null : (
                <div className={cn(
                    'flex h-6 items-center justify-end gap-0.5 opacity-0 transition-opacity duration-150 focus-within:opacity-100 group-hover/html-render:opacity-100 pointer-coarse:opacity-100',
                    annotation.isAnnotating && 'opacity-100',
                )}>
                    {canAnnotate ? (
                        <ToolbarTooltipButton
                            label={t('contextPanel.browser.annotate.toggle')}
                            icon="markup"
                            pressed={annotation.isAnnotating}
                            onClick={annotation.toggle}
                        />
                    ) : null}
                    {notDrawn || loadedHtml === null ? null : (
                        <ToolbarTooltipButton label={t('chat.htmlRender.fullscreen')} icon="fullscreen" onClick={() => setFullscreen(true)} />
                    )}
                    <ToolbarTooltipButton label={t('chat.htmlRender.download')} icon="download" onClick={() => { void handleDownload(); }} />
                </div>
            )}
            <PageSelectionScope messageId={messageId} partId={partId} className={cn('relative', notDrawn && 'hidden')} style={{ height }}>
                {loadedHtml === null ? (
                    <div role="status" className="flex items-center gap-1 typography-meta text-muted-foreground" data-html-render-loading="">
                        <Spinner className="size-3.5" aria-hidden />
                        {t('common.image.loading')}
                    </div>
                ) : (
                    <HtmlRenderDocument
                        partId={partId}
                        html={loadedHtml}
                        title={title}
                        className="block size-full border-0 bg-transparent"
                        answerState={answerState}
                        onSubmit={handleSubmit}
                        onDecline={handleDecline}
                        onDeclinePlaced={setDeclineInPage}
                        onScriptError={handleScriptError}
                        onContentHeight={handleContentHeight}
                        frameRef={frameRef}
                    />
                )}
                {isMobile || !fullscreen || loadedHtml === null ? null : (
                    <Dialog open onOpenChange={setFullscreen}>
                        <DialogContent className="max-w-[min(72rem,100%)] gap-0 overflow-hidden bg-background p-0">
                            <DialogTitle className="truncate px-5 py-4 pe-12">{title}</DialogTitle>
                            <FullscreenPage
                                partId={partId}
                                messageId={messageId}
                                html={loadedHtml}
                                title={title}
                                initialHeight={height}
                                answerState={answerState}
                                onSubmit={handleSubmit}
                                onDecline={handleDecline}
                                controls={controls}
                            />
                        </DialogContent>
                    </Dialog>
                )}
            </PageSelectionScope>
            {notDrawn ? <div className="typography-meta text-[var(--status-error)]" data-html-render-not-drawn="">{t('chat.htmlRender.pageNotDrawn')}</div> : null}
            {fullscreen ? null : controls}
            {dialog}
            <PageAskStatus
                ask={notDrawnSent && ask.kind !== 'not-drawn' ? { kind: 'not-drawn' } : decline === 'declined' && ask.kind === 'waiting' ? { kind: 'declined' } : ask}
                answeredSummary={answeredSummary}
            />
        </div>
    );
}
