import type { useComposerSessionScope } from './useComposerSessionScope';
import type { useComposerMentionPaths } from './useComposerMentionPaths';
import type { useComposerLanguage } from './useComposerLanguage';
import type { useComposerEditorState } from './useComposerEditorState';
import type { useComposerDraftText } from './useComposerDraftText';
import type { useComposerAutocompleteState } from './useComposerAutocompleteState';
import type { ComposerSendHandlers } from './composerSendHandlers';
import type { CommandInfo } from '../../CommandAutocomplete';
import type { Snippet } from '@/types/snippet';
import type { Session } from '@ohpichamber/agent-contract';
import { withoutSnippetToken } from '@/lib/snippetNames';
import { sessionLinkText, sessionReference } from '../../composer/sessionReferences';
import { confirmMention } from '../../composer/language/mentions';
import { lastPrefixSigilIndex } from '../../composer/language/prefixTokens';
import { useComposerTextValue } from '../../composer/state/composerText';
import { useStableHandler } from './useStableHandler';

type Dependencies = {
    editorState: Pick<ReturnType<typeof useComposerEditorState>, 'composerRef'>;
    autocompleteState: Pick<ReturnType<typeof useComposerAutocompleteState>, 'completingMentionRef' | 'closeAutocomplete' | 'openAutocomplete' | 'autocompleteQuery'>;
    draftText: Pick<ReturnType<typeof useComposerDraftText>, 'confirmedMentionsRef' | 'composerText' | 'setMessage'>;
    mentionPaths: Pick<ReturnType<typeof useComposerMentionPaths>, 'toMentionPath'>;
    language: Pick<ReturnType<typeof useComposerLanguage>, 'rememberSessionMentions'>;
    sessionScope: Pick<ReturnType<typeof useComposerSessionScope>, 'currentSessionId'>;
    sendHandlers: Pick<ComposerSendHandlers, 'handleSubmitRef'>;
};

export interface ComposerCompletions {
    handleCommandSelect: (command: CommandInfo) => void;
    handleSkillSelect: (name: string) => void;
    handleSnippetSelect: (snippet: Snippet, trigger: string) => void;
    snippetDraftText: string | undefined;
    handleSnippetDraftSaved: (name: string) => void;
    handleFileSelect: (file: { name: string; path: string; relativePath?: string }) => void;
    handleAgentSelect: (name: string) => void;
    handleSessionSelect: (session: Session) => void;
    handleEmojiSelect: (emoji: string) => void;
}

export function useComposerCompletions({
    editorState, autocompleteState, draftText, mentionPaths, language,
    sessionScope, sendHandlers,
}: Dependencies): ComposerCompletions {
    const { composerRef } = editorState;
    const { completingMentionRef, closeAutocomplete, autocompleteQuery } = autocompleteState;
    const { confirmedMentionsRef, composerText, setMessage } = draftText;
    const { toMentionPath } = mentionPaths;
    const { rememberSessionMentions } = language;
    const { currentSessionId } = sessionScope;
    const { handleSubmitRef } = sendHandlers;

    const completeMentionSelection = useStableHandler((name: string) => {
        const editor = composerRef.current;
        if (!editor) return;
        const value = editor.getValue();
        const cursorPosition = editor.getSelection().start;
        const lastAtSymbol = value.substring(0, cursorPosition).lastIndexOf('@');
        const start = lastAtSymbol === -1 ? cursorPosition : lastAtSymbol;

        editor.focus();
        completingMentionRef.current = true;
        try {
            editor.replaceRange(start, cursorPosition, `@${name} `);
        } finally {
            completingMentionRef.current = false;
        }
        closeAutocomplete();
    });

    const handleAgentSelect = useStableHandler((name: string) => {
        confirmMention(name.toLowerCase(), confirmedMentionsRef.current);
        completeMentionSelection(name);
    });

    const handleFileSelect = useStableHandler((file: { name: string; path: string; relativePath?: string }) => {
        const mentionPath = (file.relativePath && file.relativePath.trim().length > 0)
            ? file.relativePath.trim()
            : (toMentionPath(file.path) || file.name);
        confirmMention(mentionPath, confirmedMentionsRef.current);
        completeMentionSelection(mentionPath);
    });

    const replaceTypedToken = (startOf: (prefix: string) => number, insert: string) => {
        const editor = composerRef.current;
        const message = editor?.getValue() ?? composerText.get();
        const cursor = editor?.getSelection().start ?? message.length;
        const start = startOf(message.slice(0, cursor));
        closeAutocomplete();
        if (start < 0) return;
        if (editor) {
            editor.focus();
            editor.replaceRange(start, cursor, insert, start + insert.length);
        } else {
            setMessage(message.slice(0, start) + insert + message.slice(cursor));
        }
    };

    const handleSessionSelect = useStableHandler((session: Session) => {
        rememberSessionMentions([sessionReference({ id: session.sessionId, title: session.title ?? '' })]);
        replaceTypedToken((prefix) => {
            const at = prefix.lastIndexOf('@');
            return at === -1 ? prefix.length : at;
        }, `${sessionLinkText(session.sessionId)} `);
    });

    const handleSkillSelect = useStableHandler((skillName: string) => {
        replaceTypedToken((prefix) => lastPrefixSigilIndex(prefix, '$'), `$${skillName} `);
    });

    const handleSnippetSelect = useStableHandler((_snippet: Snippet, trigger: string) => {
        replaceTypedToken((prefix) => prefix.lastIndexOf('#'), `#${trigger} `);
    });

    const snippetDraftText = useComposerTextValue(
        composerText,
        (): string | undefined => undefined,
    );

    const handleSnippetDraftSaved = useStableHandler((typedName: string) => {
        setMessage(withoutSnippetToken(composerText.get(), typedName));
    });

    const handleEmojiSelect = useStableHandler((emoji: string) => {
        replaceTypedToken((prefix) => prefix.length - autocompleteQuery.length - 1, `${emoji} `);
    });

    const handleCommandSelect = useStableHandler((command: CommandInfo) => {
        if (command.name === 'btw' && currentSessionId) {
            closeAutocomplete();
            void handleSubmitRef.current({ presetText: '/btw' });
            return;
        }
        const text = `/${command.name} `;
        const editor = composerRef.current;
        if (editor) editor.replaceRange(0, editor.getValue().length, text, text.length);
        else setMessage(text);

        closeAutocomplete();

        const refocus = () => {
            if (composerRef.current) {
                try {
                    composerRef.current.focus({ preventScroll: true });
                } catch {
                    composerRef.current.focus();
                }
                composerRef.current.setSelection(composerRef.current.getValue().length, composerRef.current.getValue().length);
            }
        };

        requestAnimationFrame(() => {
            refocus();
            requestAnimationFrame(refocus);
        });
        setTimeout(refocus, 60);
    });

    return {
        handleCommandSelect, handleSkillSelect, handleSnippetSelect, snippetDraftText,
        handleSnippetDraftSaved, handleFileSelect, handleAgentSelect, handleSessionSelect,
        handleEmojiSelect,
    };
}
