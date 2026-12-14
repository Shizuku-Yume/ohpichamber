import React from 'react';
import { useUIStore } from '@/stores/useUIStore';
import { useChatSessionSelection } from '../../chatColumnSession';
import type { ToolPopupContent } from '../../message/types';

export function useComposerAttachmentPreview() {
    const { sessionId } = useChatSessionSelection();
    const [attachmentPreview, setAttachmentPreview] = React.useState<ToolPopupContent>({
        open: false,
        title: '',
        content: '',
    });

    const [attachmentPreviewMounted, setAttachmentPreviewMounted] = React.useState(false);

    React.useLayoutEffect(() => {
        if (!attachmentPreview.open) return;
        const { setImagePreviewOpen } = useUIStore.getState();
        setImagePreviewOpen(true);
        return () => {
            setImagePreviewOpen(false);
            setAttachmentPreviewMounted(false);
            setAttachmentPreview((preview) => preview.open ? { ...preview, open: false } : preview);
        };
    }, [attachmentPreview.open, sessionId]);
    const handleShowAttachmentPreview = React.useCallback((preview: ToolPopupContent) => {
        if (preview.open) setAttachmentPreviewMounted(true);
        setAttachmentPreview(preview);
    }, []);
    const handleAttachmentPreviewOpenChange = React.useCallback((open: boolean) => {
        setAttachmentPreview((prev) => ({ ...prev, open }));
    }, []);

    return {
        attachmentPreview, attachmentPreviewMounted, handleShowAttachmentPreview,
        handleAttachmentPreviewOpenChange,
    };
}
