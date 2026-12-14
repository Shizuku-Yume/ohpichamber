import React from 'react';
import { CommentTextEditor } from '@/components/comments/CommentTextEditor';
import { useCommentImagePaste } from '@/components/comments/useCommentImagePaste';
import { InlineDictationButton } from '@/components/dictation/InlineDictationButton';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { HoverTooltip } from '@/components/ui/row-tooltip';
import { discardFieldDictations, useFieldRecording } from '@/lib/dictation/fieldDictation';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { appendInlineText } from '../composer/text';

interface SelectionCommentInputProps {
    value: string;
    onChange: (value: string) => void;
    onSubmit: () => void;
    onCancel: () => void;
    imagePaste: ReturnType<typeof useCommentImagePaste>;
    opening: boolean;
}

const ACTION_CLASS = 'inline-flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-[var(--interactive-hover)] hover:text-foreground';

function useCommentDictation(value: string, onChange: (value: string) => void) {
    const fieldKey = 'chat-comment:' + React.useId();
    const pending = Boolean(useFieldRecording(fieldKey));
    const editor = React.useRef<{ value: string; change: (text: string) => void } | null>(null);
    React.useLayoutEffect(() => {
        editor.current = { value, change: onChange };
    });
    React.useLayoutEffect(() => () => {
        editor.current = null;
        discardFieldDictations(fieldKey);
    }, [fieldKey]);
    const insert = React.useCallback((text: string) => {
        const current = editor.current;
        if (!current) return;
        current.value = appendInlineText(current.value, text);
        current.change(current.value);
    }, []);
    return {
        pending,
        mic: <InlineDictationButton fieldKey={fieldKey} panelKey={fieldKey} onTranscript={insert} buttonClassName={ACTION_CLASS} />,
    };
}

function CloseCommentButton({ onCancel }: { onCancel: () => void }) {
    const { t } = useI18n();
    return (
        <Button
            type="button"
            variant="ghost"
            size="icon"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={(event) => { event.stopPropagation(); onCancel(); }}
            className="oc-glass-popover oc-glass-floating absolute -start-1 -top-1 z-10 size-6 rounded-full text-muted-foreground hover:text-foreground"
            aria-label={t('inlineComment.actions.cancel')}
        >
            <Icon name="close" className="size-3.5" />
        </Button>
    );
}

interface CommentFieldProps {
    value: string;
    onChange: (value: string) => void;
    onCancel: () => void;
    onSubmit: () => void;
    editing?: boolean;
    hasImages?: boolean;
    opening?: boolean;
    children: (submit: () => void) => React.ReactNode;
}

export function CommentField({ value, onChange, onCancel, onSubmit, editing, hasImages, opening, children }: CommentFieldProps) {
    const { t } = useI18n();
    const { pending, mic } = useCommentDictation(value, onChange);
    const locked = Boolean(editing || value.trim() || hasImages || pending);
    const action = t(editing ? 'chat.textSelection.comment.save' : 'chat.textSelection.comment.attach');
    return (
        <div
            data-comment-locked={locked || undefined}
            className={cn(
                'oc-glass-popover oc-glass-floating relative flex w-88 max-w-[calc(100vw-24px)] flex-col rounded-3xl py-1 ps-4 pe-1',
                'transition-[opacity,transform] duration-200 ease-out',
                opening ? 'opacity-0 translate-y-[4px]' : 'opacity-100 translate-y-0'
            )}
        >
            {locked && <CloseCommentButton onCancel={onCancel} />}
            {children(() => { if (!pending) onSubmit(); })}
            <div className="flex min-w-0 flex-wrap items-center justify-end gap-1">
                {mic}
                <HoverTooltip label={action}>
                    <Button
                        type="button"
                        variant="default"
                        size="icon"
                        disabled={pending}
                        onClick={onSubmit}
                        className="size-8 shrink-0 rounded-full"
                        aria-label={action}
                    >
                        <Icon name={editing ? 'check' : 'attachment-2'} className="size-4" />
                    </Button>
                </HoverTooltip>
            </div>
        </div>
    );
}

export function SelectionCommentInput({ imagePaste, ...props }: SelectionCommentInputProps) {
    const { t } = useI18n();
    return (
        <CommentField {...props} hasImages={imagePaste.pendingFilenames.size > 0}>
            {(submit) => (
                <CommentTextEditor
                    value={props.value}
                    onChange={props.onChange}
                    onSubmit={submit}
                    onCancel={props.onCancel}
                    enterSubmits
                    imagePaste={imagePaste}
                    placeholder={t('chat.textSelection.comment.placeholder')}
                    className="min-w-0 flex-none pe-3 py-1.5 text-sm leading-5 text-foreground"
                />
            )}
        </CommentField>
    );
}
