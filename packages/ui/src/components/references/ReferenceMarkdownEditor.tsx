
import * as React from 'react';

import { ComposerEditor, type ComposerEditorHandle } from '@/components/chat/composer/editor/ComposerEditor';
import type { ComposerLanguageContext } from '@/components/chat/composer/language/tokenize';
import { emojiInlinePicker } from '@/components/emoji/emojiInlinePicker';
import { useInlinePicker } from '@/components/inline-picker/useInlinePicker';
import { useOptionalThemeSystem } from '@/contexts/useThemeSystem';
import { isIMECompositionEvent } from '@/lib/ime';

const EMOJI_ONLY = [emojiInlinePicker];
const NO_NAMES: ReadonlySet<string> = new Set();

interface ReferenceMarkdownEditorProps {
    value: string;
    onChange: (value: string) => void;
    onSubmit: () => void;
    onCancel?: () => void;
    field?: boolean;
    placeholder: string;
    disabled?: boolean;
    autoFocus?: boolean;
    maxLines?: number;
    'aria-label'?: string;
}

export const ReferenceMarkdownEditor: React.FC<ReferenceMarkdownEditorProps> = ({
    value, onChange, onSubmit, onCancel, placeholder, disabled = false, autoFocus = false, maxLines = 6, field = false, 'aria-label': ariaLabel,
}) => {
    const editorRef = React.useRef<ComposerEditorHandle>(null);
    const emojiPicker = useInlinePicker({
        pickers: EMOJI_ONLY,
        getText: React.useCallback(() => editorRef.current?.getValue() ?? '', []),
        getCaret: React.useCallback(() => editorRef.current?.getSelection().start ?? 0, []),
        replaceRange: React.useCallback((from: number, to: number, insert: string) => {
            editorRef.current?.replaceRange(from, to, insert);
            editorRef.current?.focus();
        }, []),
        caretCoords: React.useCallback((position: number) => editorRef.current?.caretCoords(position) ?? null, []),
    });
    const themeVariant = useOptionalThemeSystem()?.currentTheme.metadata.variant === 'light' ? 'light' : 'dark';
    const languageContext = React.useMemo<ComposerLanguageContext>(() => ({
        inputMode: 'normal',
        knownAgentNames: NO_NAMES,
        confirmedMentions: NO_NAMES,
        knownSlashNames: NO_NAMES,
        knownSnippetTriggers: NO_NAMES,
        attachmentFilenames: [],
        fileIconVariant: themeVariant,
    }), [themeVariant]);

    React.useLayoutEffect(() => {
        if (!autoFocus) return;
        const editor = editorRef.current;
        if (!editor) return;
        editor.focus({ preventScroll: true });
        editor.setSelection(editor.getValue().length);
    }, [autoFocus]);

    const handleKeyDown = (event: KeyboardEvent): boolean => {
        if (isIMECompositionEvent(event)) return false;
        if (disabled) return false;
        if (emojiPicker.handleKeyDown(event)) return true;
        if (event.key === 'Escape' && onCancel) {
            event.stopPropagation();
            event.preventDefault();
            onCancel();
            return true;
        }
        if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault();
            onSubmit();
            return true;
        }
        return false;
    };

    return (
        <div className="relative min-w-0">
            {emojiPicker.picker}
            <ComposerEditor
                ref={editorRef}
                dataChatInput="reference-body"
                value={value}
                languageContext={languageContext}
                onChange={(change) => {
                    onChange(change.value);
                    emojiPicker.sync(change.value, change.selection.start, !change.fromPaste && !change.fromValueProp);
                }}
                onSelectionChange={({ start }) => emojiPicker.sync(editorRef.current?.getValue() ?? value, start, false)}
                className={field
                    ? 'typography-markdown oc-field oc-raised min-h-20 rounded-[var(--radius-xl)] bg-surface-elevated px-3 py-2.5'
                    : 'typography-markdown'}
                onKeyDown={handleKeyDown}
                editable={!disabled}
                placeholder={placeholder}
                spellCheck
                maxLines={maxLines}
                aria-label={ariaLabel ?? placeholder}
            />
        </div>
    );
};
