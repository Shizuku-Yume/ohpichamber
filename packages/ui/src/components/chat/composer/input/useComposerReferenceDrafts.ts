import type { useComposerDraftText } from './useComposerDraftText';
import React from 'react';
import { type ChatDraftIdentity } from '@/lib/chatDraftPersistence';
import { type ComposerReference } from '../../composer/composerReferences';
import { readLinkedReferences, useLinkedReferenceDrafts } from '../../composer/linkedReferenceDrafts';
import { useReceivedPageBases } from '../../sharePages/received/useReceivedPage';

type Dependencies = {
    draftText: Pick<ReturnType<typeof useComposerDraftText>, 'currentChatDraftIdentityRef'>;
};

export function useComposerReferenceDrafts({
    draftText,
}: Dependencies) {
    const { currentChatDraftIdentityRef } = draftText;

    const receivedPageBases = useReceivedPageBases();

    const setLinkedReferencesFor = React.useCallback((
        target: ChatDraftIdentity | null,
        references: ComposerReference[],
    ) => {
        useLinkedReferenceDrafts.getState().set(references, target);
    }, []);

    const updateLinkedReferencesFor = React.useCallback((
        target: ChatDraftIdentity | null,
        update: (current: ComposerReference[]) => ComposerReference[],
    ) => {
        useLinkedReferenceDrafts.getState().set(update(readLinkedReferences(target)), target);
    }, []);

    const updateLinkedReferences = React.useCallback((update: (current: ComposerReference[]) => ComposerReference[]) => {
        updateLinkedReferencesFor(currentChatDraftIdentityRef.current, update);
    }, [updateLinkedReferencesFor, currentChatDraftIdentityRef]);

    return {
        setLinkedReferencesFor, updateLinkedReferencesFor, updateLinkedReferences, receivedPageBases,
    };
}
