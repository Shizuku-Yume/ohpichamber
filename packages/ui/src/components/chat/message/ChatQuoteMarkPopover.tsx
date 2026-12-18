import React from 'react';
import { createPortal } from 'react-dom';

import { useEmojiPicker } from '@/components/emoji/useEmojiPicker';
import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { useCommentEnterSubmit } from '@/components/comments/useCommentEnterSubmit';
import { toast } from '@/components/ui';
import { HoverTooltip } from '@/components/ui/row-tooltip';
import { useI18n } from '@/lib/i18n';
import { isIMECompositionEvent } from '@/lib/ime';
import { cn } from '@/lib/utils';
import { CommentField } from './SelectionCommentInput';

const POPOVER_GAP_PX = 8;
const VIEWPORT_MARGIN_PX = 12;

const ACTION_CLASS = 'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-[var(--interactive-hover)] hover:text-foreground';

export interface ChatQuoteMarkPopoverProps {
    ref?: React.Ref<HTMLDivElement>;
    anchorRect: DOMRect;
    comment: string;
    editing: boolean;
    onEditingChange: (editing: boolean) => void;
    onSave: (text: string) => boolean;
    onRemove: () => void;
    portalTarget?: HTMLElement | null;
}

function QuoteEditor({ comment, onEditingChange, onSave }: Pick<ChatQuoteMarkPopoverProps, 'comment' | 'onEditingChange' | 'onSave'>) {
    const { t } = useI18n();
    const [draft, setDraft] = React.useState(comment);
    const inputRef = React.useRef<HTMLTextAreaElement>(null);
    const emojiPicker = useEmojiPicker(inputRef, true);
    const commentKeys = useCommentEnterSubmit();

    React.useLayoutEffect(() => {
        const element = inputRef.current;
        if (!element) return;
        element.style.height = 'auto';
        element.style.height = `${Math.min(element.scrollHeight, 120)}px`;
    }, [draft]);

    const attachInput = React.useCallback((element: HTMLTextAreaElement | null) => {
        inputRef.current = element;
        if (!element) return;
        element.focus();
        element.setSelectionRange(element.value.length, element.value.length);
    }, []);

    const save = () => {
        if (!onSave(draft.trim())) {
            toast.error(t('inlineComment.toast.noRoom'));
            return;
        }
        onEditingChange(false);
    };

    return (
        <CommentField value={draft} onChange={setDraft} onSubmit={save} onCancel={() => onEditingChange(false)} editing>
            {(submit) => (
                <>
                    <textarea
                        ref={attachInput}
                        rows={1}
                        value={draft}
                        onChange={(event) => setDraft(event.target.value)}
                        onKeyDown={(event) => {
                            if (isIMECompositionEvent(event)) return;
                            if (event.key === 'Enter' && commentKeys.shouldSubmit(event)) {
                                event.preventDefault();
                                submit();
                            } else if (event.key === 'Escape') {
                                event.preventDefault();
                                onEditingChange(false);
                            }
                        }}
                        enterKeyHint={commentKeys.returnKeySends ? 'send' : undefined}
                        placeholder={t('chat.textSelection.comment.placeholder')}
                        className="min-w-0 w-full resize-none overflow-y-auto wrap-anywhere pe-3 bg-transparent py-1.5 text-sm leading-5 text-foreground outline-none placeholder:text-muted-foreground placeholder:opacity-60"
                        style={{ minHeight: 0, height: 'auto' }}
                    />
                    {emojiPicker}
                </>
            )}
        </CommentField>
    );
}

export function ChatQuoteMarkPopover({
    ref,
    anchorRect,
    comment,
    editing,
    onEditingChange,
    onSave,
    onRemove,
    portalTarget,
}: ChatQuoteMarkPopoverProps) {
    const { t } = useI18n();
    const placeBelow = anchorRect.top < window.innerHeight - anchorRect.bottom;
    const available = (placeBelow ? window.innerHeight - anchorRect.bottom : anchorRect.top) - POPOVER_GAP_PX - VIEWPORT_MARGIN_PX;
    const left = anchorRect.left + anchorRect.width / 2;
    const translateX = `clamp(${VIEWPORT_MARGIN_PX - left}px, -50%, calc(100vw - ${left + VIEWPORT_MARGIN_PX}px - 100%))`;

    return createPortal(
        <div
            ref={ref}
            className={cn(
                'app-region-no-drag fixed z-50 w-max max-w-[calc(100vw-24px)]',
                editing ? 'rounded-3xl' : 'rounded-2xl',
            )}
            style={{
                left,
                maxHeight: Math.max(100, available),
                overflowY: available < 200 ? 'auto' : undefined,
                top: placeBelow ? anchorRect.bottom + POPOVER_GAP_PX : anchorRect.top - POPOVER_GAP_PX,
                transform: `translate(${translateX}, ${placeBelow ? '0' : '-100%'})`,
            }}
        >
            {editing ? (
                <QuoteEditor comment={comment} onEditingChange={onEditingChange} onSave={onSave} />
            ) : (
                <div className="oc-glass-popover oc-glass-floating flex max-w-[min(360px,80vw)] items-start gap-1 rounded-2xl py-1 ps-3 pe-1">
                    {comment ? (
                        <div className="max-h-[min(40vh,18rem)] min-w-0 flex-1 overflow-y-auto overscroll-contain whitespace-pre-wrap wrap-anywhere py-1 text-sm text-foreground">{comment}</div>
                    ) : null}
                    <div className={cn('flex shrink-0 items-center', !comment && '-ms-2')}>
                        <HoverTooltip label={t('chat.chatInput.contextPreview.edit')}>
                            <Button variant={null} size="icon"
                                type="button"
                                className={ACTION_CLASS}
                                style={{ minHeight: 0, minWidth: 0 }}
                                onClick={() => onEditingChange(true)}
                                aria-label={t('chat.chatInput.contextPreview.edit')}
                            >
                                <Icon name="pencil" className="size-3.5" />
                            </Button>
                        </HoverTooltip>
                        <HoverTooltip label={t('chat.chatInput.contextPreview.remove')}>
                            <Button variant={null} size="icon"
                                type="button"
                                className={ACTION_CLASS}
                                style={{ minHeight: 0, minWidth: 0 }}
                                onClick={onRemove}
                                aria-label={t('chat.chatInput.contextPreview.remove')}
                            >
                                <Icon name="delete-bin" className="size-3.5" />
                            </Button>
                        </HoverTooltip>
                    </div>
                </div>
            )}
        </div>,
        portalTarget ?? document.body,
    );
}
