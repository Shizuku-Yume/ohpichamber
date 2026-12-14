import React from 'react';
import { toast } from '@/components/ui';
import { useConfirmDialog } from '@/components/ui/confirm-dialog';
import { useI18n } from '@/lib/i18n';
import { answerRenderedPage } from '@/lib/renderPageAnswer';
import { captureRuntimeInstance } from '@/lib/runtime-switch';
import type { HtmlRenderSubmission } from './htmlRender';

export type PageDecline = 'idle' | 'sending' | 'declined';

export function usePageDecline(sessionId: string, callId: string, waiting: boolean) {
    const { t } = useI18n();
    const { confirm, dialog } = useConfirmDialog();
    const [decline, setDecline] = React.useState<PageDecline>('idle');
    const [submitting, setSubmitting] = React.useState(false);
    const canAnswer = React.useRef(waiting);
    canAnswer.current = waiting;

    const claimed = React.useRef(false);
    const submit = React.useCallback(async (answer: HtmlRenderSubmission) => {
        if (claimed.current || !canAnswer.current) throw new Error(t('chat.htmlRender.answerFailed'));
        claimed.current = true;
        setSubmitting(true);
        try {
            await answerRenderedPage({ sessionId, callId, ...answer });
        } catch (error) {
            claimed.current = false;
            const message = error instanceof Error ? error.message : String(error);
            toast.error(t('chat.htmlRender.answerFailed'), { description: message });
            throw error;
        } finally {
            setSubmitting(false);
        }
    }, [sessionId, callId, t]);

    const sendDecline = React.useCallback(async (note: string, field: HTMLTextAreaElement | null): Promise<boolean> => {
        if (claimed.current || !canAnswer.current) return false;
        claimed.current = true;
        if (note.trim()) {
            const currentRuntime = captureRuntimeInstance();
            const confirmed = await confirm({
                title: t('settings.snippets.sidebar.dialog.discardTitle'),
                message: t('chat.uiBlock.note.label') + ': ' + note.trim(),
                action: t('chat.htmlRender.decline'),
                destructive: true,
            });
            if (!confirmed || !canAnswer.current || !currentRuntime()) {
                claimed.current = false;
                if (!confirmed) field?.focus({ preventScroll: true });
                return false;
            }
        }
        setDecline('sending');
        try {
            await answerRenderedPage({ sessionId, callId, declined: true });
            setDecline('declined');
            return true;
        } catch (error) {
            claimed.current = false;
            setDecline('idle');
            const message = error instanceof Error ? error.message : String(error);
            toast.error(t('chat.htmlRender.answerFailed'), { description: message });
            return false;
        }
    }, [callId, confirm, sessionId, t]);
    return { decline, sendDecline, dialog, submit, submitting };
}
