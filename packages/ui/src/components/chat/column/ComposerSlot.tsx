import React from 'react';
import type { SessionRuntimeStatus } from '@ohpichamber/agent-contract';
import { cn, formatDirectoryName } from '@/lib/utils';
import { useI18n } from '@/lib/i18n';
import { isOperatorChildSession } from '@/lib/sessionOperatorChild';
import { resolveGlobalSessionDirectory, useGlobalSessionsStore } from '@/stores/useGlobalSessionsStore';
import { useProjectsStore } from '@/stores/useProjectsStore';
import { useProjectFolderMissing } from '@/components/session/sidebar/projects/useProjectFolderMissing';
import { isSessionDirectoryAdmitted } from '@/sync/session-admission-rule';
import { abortCurrentOperation } from '@/sync/session-send-actions';
import { useSessionWorktreeStore } from '@/sync/session-worktree-store';
import { useSession } from '@/sync/sync-context';
import { registerFloatingPanelClearanceReader } from '@/components/chat/composer/state/composerInsetReaders';
import ScrollToBottomButton from '../components/ScrollToBottomButton';
import { StatusRowContainer } from '../StatusRowContainer';
import { ChatInput } from '../ChatInput';
import { PermissionDock } from '../PermissionDock';
import { FormDock } from '../FormDock';
import { MessageSelectionBar } from '../messageSelection/MessageSelectionBar';
import { ComposerPromptReadOnly } from '../composer/input/useComposerDictationState';
import { ComposerRecordingHost } from '@/components/dictation/ComposerDictation';
import { ReadOnlyPromptBanner } from './ReadOnlyPromptBanner';

const ComposerRiders: React.FC<{
    showScrollToBottom: boolean;
    sessionIsWorking: boolean;
    onResumeToLatest: () => void;
    userOwnsScroll: boolean;
    onStatusOverlayNode: (node: HTMLDivElement | null) => void;
}> = ({ showScrollToBottom, sessionIsWorking, onResumeToLatest, userOwnsScroll, onStatusOverlayNode }) => (
    <div className="oc-composer-riders absolute bottom-full inset-x-0" data-composer-riders="true">
        <ScrollToBottomButton
            visible={showScrollToBottom}
            working={sessionIsWorking}
            onClick={onResumeToLatest}
        />
        <div
            ref={registerFloatingPanelClearanceReader}
            className={cn(
                'pointer-events-none absolute bottom-full inset-x-0 mb-2 transition-opacity duration-100',
                userOwnsScroll && 'opacity-0',
            )}
            style={{ transform: 'translateY(calc(-1 * var(--chat-floating-panel-clearance, 0px)))' }}
        >
            <div className="chat-input-column">
                <div
                    ref={onStatusOverlayNode}
                    className={cn(
                        '[&:not(:has(*))]:hidden',
                        userOwnsScroll ? 'pointer-events-none' : 'pointer-events-auto',
                    )}
                >
                    <StatusRowContainer />
                </div>
            </div>
        </div>
    </div>
);

const ReadOnlyComposer: React.FC<{
    sessionId: string | null;
    directory: string | undefined;
    permissionCount: number;
    sessionStatusType: SessionRuntimeStatus;
    isMobile: boolean;
    messageSelectionActive: boolean;
}> = ({ sessionId, directory, permissionCount, sessionStatusType, isMobile, messageSelectionActive }) => {
    const { t } = useI18n();
    const listedSession = useGlobalSessionsStore((state) => (sessionId ? state.entityById.get(sessionId) : undefined));
    const session = useSession(sessionId, directory) ?? listedSession;
    const projects = useProjectsStore((state) => state.projects);
    const worktrees = useSessionWorktreeStore((state) => state.availableWorktreesByProject);
    const ownDirectory = session ? resolveGlobalSessionDirectory(session) : null;
    const outsideFolder = ownDirectory && !isSessionDirectoryAdmitted(ownDirectory, projects, worktrees) ? ownDirectory : null;
    const folderMissing = useProjectFolderMissing(outsideFolder ?? undefined);
    const sessionText = outsideFolder
        ? t(folderMissing ? 'chat.container.readOnlyFolderMissingBanner' : 'chat.container.readOnlyFolderOutsideBanner', { name: formatDirectoryName(outsideFolder) })
        : isOperatorChildSession(session)
            ? t('chat.container.readOnlyOperatorChildPromptBanner')
            : t('chat.container.readOnlySubagentPromptBanner');
    return (
        <>
            <PermissionDock
                sessionId={sessionId}
                directory={directory}
                hidden={false}
            />
            <FormDock
                sessionId={sessionId}
                directory={directory}
                hidden={permissionCount > 0}
            />
            {messageSelectionActive && sessionId ? (
                <div className="chat-input-column w-full pb-4">
                    <MessageSelectionBar
                        sessionId={sessionId}
                        directory={directory ?? null}
                        isMobile={isMobile}
                        radius={isMobile ? '1.25rem' : 'var(--radius-xl)'}
                    />
                </div>
            ) : (
                <ReadOnlyPromptBanner
                    text={sessionText}
                    onStop={sessionId && sessionStatusType !== 'idle'
                        ? () => void abortCurrentOperation(sessionId)
                        : undefined}
                    stopLabel={t('chat.chatInput.actions.stopGeneratingAria')}
                />
            )}
        </>
    );
};

export const ComposerSlot: React.FC<{
    attachComposerSlot: (node: HTMLDivElement | null) => void;
    floatingComposer: boolean;
    isDesktopExpandedInput: boolean;
    draftLayoutVisible: boolean;
    useCompactDraftLayout: boolean;
    draftPresentationExiting: boolean;
    showRiders: boolean;
    showScrollToBottom: boolean;
    sessionIsWorking: boolean;
    onResumeToLatest: () => void;
    userOwnsScroll: boolean;
    onStatusOverlayNode: (node: HTMLDivElement | null) => void;
    promptReadOnly: boolean;
    messageSelectionActive?: boolean;
    currentSessionId: string | null;
    directory: string | undefined;
    isMobile: boolean;
    permissionCount: number;
    sessionStatusType: SessionRuntimeStatus;
    active: boolean;
    scrollToBottomOnSend: () => void;
    resumeToLatestInstant: () => void;
}> = ({
    attachComposerSlot,
    floatingComposer,
    isDesktopExpandedInput,
    draftLayoutVisible,
    useCompactDraftLayout,
    draftPresentationExiting,
    showRiders,
    showScrollToBottom,
    sessionIsWorking,
    onResumeToLatest,
    userOwnsScroll,
    onStatusOverlayNode,
    promptReadOnly,
    messageSelectionActive = false,
    currentSessionId,
    directory,
    isMobile,
    permissionCount,
    sessionStatusType,
    active,
    scrollToBottomOnSend,
}) => {
        const [recording, setRecording] = React.useState(false);
        return (
            <div
                ref={attachComposerSlot}
                data-composer-slot={floatingComposer ? 'floating' : 'flow'}
                className={cn(
                    'z-10 flex min-h-0',
                    floatingComposer
                        ? 'absolute inset-x-0 bottom-0'
                        : 'relative',
                    isDesktopExpandedInput
                        ? 'flex-1 min-h-0 bg-background'
                        : draftLayoutVisible && !useCompactDraftLayout
                            ? 'flex-1 items-center justify-center bg-background pb-[6vh]'
                            : !floatingComposer && 'bg-background',
                )}
            >
                {showRiders && (
                    <ComposerRiders
                        showScrollToBottom={showScrollToBottom}
                        sessionIsWorking={sessionIsWorking}
                        onResumeToLatest={onResumeToLatest}
                        userOwnsScroll={userOwnsScroll}
                        onStatusOverlayNode={onStatusOverlayNode}
                    />
                )}
                {promptReadOnly ? (
                    <ReadOnlyComposer
                        sessionId={currentSessionId}
                        directory={directory}
                        permissionCount={permissionCount}
                        sessionStatusType={sessionStatusType}
                        isMobile={isMobile}
                        messageSelectionActive={messageSelectionActive}
                    />
                ) : null}
                <ComposerRecordingHost covered={promptReadOnly || messageSelectionActive} onRecordingChange={setRecording}>
                    {(!promptReadOnly || recording) && (
                        <ComposerPromptReadOnly.Provider value={promptReadOnly}>
                            <ChatInput
                                active={active && !promptReadOnly}
                                scrollToBottom={scrollToBottomOnSend}
                                draftPresentationExiting={draftPresentationExiting}
                            />
                        </ComposerPromptReadOnly.Provider>
                    )}
                </ComposerRecordingHost>
            </div>
        );
    };
