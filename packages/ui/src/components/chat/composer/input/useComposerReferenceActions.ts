import type { useComposerSessionScope } from './useComposerSessionScope';
import type { useComposerReferenceDrafts } from './useComposerReferenceDrafts';
import type { useComposerMentionAttachments } from './useComposerMentionAttachments';
import type { useComposerLanguage } from './useComposerLanguage';
import type { useComposerFileIntake } from './useComposerFileIntake';
import type { useComposerEditorState } from './useComposerEditorState';
import type { useComposerDraftText } from './useComposerDraftText';
import type { useComposerColumn } from './useComposerColumn';
import type { useComposerAttachmentPreview } from './useComposerAttachmentPreview';
import React from 'react';
import { composerReferenceKey, withComposerReferences, type ComposerReference } from '../../composer/composerReferences';
import { referencesLinkedIn, referenceTextLink } from '../../composer/referenceLinks';
import { usePendingComposerReferences, resolveComposerReferenceHandoffTarget, type ComposerReferenceHandoff } from '../../composer/pendingComposerReferences';
import { type ComposerChipTarget } from '../../composer/language/tokenize';
import { useOpenAttachment } from '../../message/useOpenAttachment';
import { findAttachmentPart, resolveAttachmentOpenTarget } from '@/lib/messages/attachmentPreview';

type Dependencies = {
    referenceDrafts: Pick<ReturnType<typeof useComposerReferenceDrafts>, 'updateLinkedReferences'>;
    sessionScope: Pick<ReturnType<typeof useComposerSessionScope>, 'attachedFiles' | 'isBtwActive' | 'currentSessionId' | 'newSessionDraftOpen' | 'newSessionDraft' | 'activeRuntimeKey' | 'pendingComposerReferenceCount'>;
    editorState: Pick<ReturnType<typeof useComposerEditorState>, 'composerRef'>;
    draftText: Pick<ReturnType<typeof useComposerDraftText>, 'composerText'>;
    column: Pick<ReturnType<typeof useComposerColumn>, 'columnPinned'>;
    language: Pick<ReturnType<typeof useComposerLanguage>, 'openSharedPageKey' | 'linkedReferences' | 'chipOpenRef' | 'setOpenSharedPageKey' | 'chatDraftIdentityKey'>;
    attachmentPreview: Pick<ReturnType<typeof useComposerAttachmentPreview>, 'handleShowAttachmentPreview'>;
    mentionAttachments: Pick<ReturnType<typeof useComposerMentionAttachments>, 'sanitizeAttachmentsForSend'>;
    fileIntake: Pick<ReturnType<typeof useComposerFileIntake>, 'insertCitationAtSelection'>;
};

export function useComposerReferenceActions({
    referenceDrafts, sessionScope, editorState, draftText, column, language, attachmentPreview,
    mentionAttachments, fileIntake,
}: Dependencies) {
    const { updateLinkedReferences } = referenceDrafts;
    const {
        attachedFiles, isBtwActive,
        currentSessionId, newSessionDraftOpen, newSessionDraft, activeRuntimeKey,
        pendingComposerReferenceCount,
    } = sessionScope;
    const { composerRef } = editorState;
    const { composerText } = draftText;
    const { columnPinned } = column;
    const {
        openSharedPageKey, linkedReferences, chipOpenRef, setOpenSharedPageKey, chatDraftIdentityKey,
    } = language;
    const { handleShowAttachmentPreview } = attachmentPreview;
    const { sanitizeAttachmentsForSend } = mentionAttachments;
    const { insertCitationAtSelection } = fileIntake;


    const openSharedPage = React.useMemo(() => {
        const reference = openSharedPageKey ? linkedReferences.find((entry) => composerReferenceKey(entry) === openSharedPageKey) : undefined;
        return reference?.kind === 'shared-page' ? reference : null;
    }, [linkedReferences, openSharedPageKey]);

    const openAttachmentTarget = useOpenAttachment(handleShowAttachmentPreview);

    chipOpenRef.current = (target: ComposerChipTarget) => {
        if (target.kind === 'link') {
            const reference = linkedReferences.find((entry) => referenceTextLink(entry) === target.url);
            if (reference?.kind === 'shared-page') {
                setOpenSharedPageKey(composerReferenceKey(reference));
                return;
            }
            openAttachmentTarget({ kind: 'external', url: target.url });
            return;
        }
        if (target.kind === 'path') {
            openAttachmentTarget({ kind: 'file', path: target.path });
            return;
        }
        const files = sanitizeAttachmentsForSend(attachedFiles).map((file) => ({ filename: file.filename, mime: file.mimeType, url: file.dataUrl }));
        const opened = resolveAttachmentOpenTarget(findAttachmentPart(target.filename, files), files);
        if (opened) openAttachmentTarget(opened);
    };

    const openAttachmentByName = React.useCallback((filename: string) => chipOpenRef.current({ kind: 'attachment', filename }), [chipOpenRef]);

    const seenReferencesRef = React.useRef<{ draftKey: string; items: Map<string, ComposerReference> } | null>(null);

    React.useEffect(() => {
        const draftKey = chatDraftIdentityKey ?? '';
        const items = new Map(linkedReferences.map((reference) => [composerReferenceKey(reference), reference]));
        const seen = seenReferencesRef.current;
        seenReferencesRef.current = { draftKey, items };
        if (!seen || seen.draftKey !== draftKey) return;
        const fresh = linkedReferences.filter((reference) => {
            const before = seen.items.get(composerReferenceKey(reference));
            return !before || (before !== reference && before.kind !== 'shared-page');
        });
        if (fresh.length === 0) return;
        const text = composerRef.current?.getValue() ?? composerText.get();
        const missing = fresh.filter((reference) => referencesLinkedIn(text, [reference]).length === 0);
        if (missing.length > 0) insertCitationAtSelection(missing.map(referenceTextLink).join(' '), '');
    }, [chatDraftIdentityKey, composerText, insertCitationAtSelection, linkedReferences, composerRef]);


    const composerReferenceHandoffTarget = React.useMemo<ComposerReferenceHandoff | null>(() => (
        resolveComposerReferenceHandoffTarget({
            columnPinned,
            btwActive: isBtwActive,
            currentSessionId,
            draftOpen: newSessionDraftOpen,
            workDraftId: newSessionDraft?.workDraftId ?? null,
            runtimeKey: activeRuntimeKey,
        })
    ), [activeRuntimeKey, columnPinned, currentSessionId, isBtwActive, newSessionDraft?.workDraftId, newSessionDraftOpen]);

    React.useEffect(() => {
        if (pendingComposerReferenceCount === 0 || !composerReferenceHandoffTarget) return;
        const references = usePendingComposerReferences.getState().consume(composerReferenceHandoffTarget);
        if (references.length > 0) {
            updateLinkedReferences((current) => withComposerReferences(current, references));
        }
    }, [composerReferenceHandoffTarget, pendingComposerReferenceCount, updateLinkedReferences]);

    return {
        openAttachmentByName,
        openSharedPage,
    };
}
