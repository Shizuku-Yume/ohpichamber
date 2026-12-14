import React from 'react';

export const ComposerPromptReadOnly = React.createContext(false);
export const DictationTargetRevision = React.createContext<React.RefObject<number> | null>(null);

export function useComposerDictationState() {
    const dictationSendInFlightRef = React.useRef(false);
    const dictationSendEndRef = React.useRef<(() => void) | null>(null);

    return {
        dictationSendInFlightRef, dictationSendEndRef,
    };
}
