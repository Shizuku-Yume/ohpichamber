import { expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { installHookTestDom } from '@/components/session/sidebar/test-utils/testDom';
import { useUIStore } from '@/stores/useUIStore';
import { ChatColumnSessionContext } from '../../chatColumnSession';
import { useComposerAttachmentPreview } from './useComposerAttachmentPreview';

test('switching a column session and leaving the composer both release the preview and keyboard', async () => {
    const dom = installHookTestDom();
    const root = createRoot(dom.container);
    let preview: ReturnType<typeof useComposerAttachmentPreview>;
    function Composer() {
        preview = useComposerAttachmentPreview();
        return null;
    }
    const show = (sessionId: string) => act(() => root.render(
        <ChatColumnSessionContext.Provider value={{ sessionId, directory: '/repo' }}>
            <Composer />
        </ChatColumnSessionContext.Provider>,
    ));
    const open = () => act(() => preview.handleShowAttachmentPreview({ open: true, title: 'Notes', content: 'Hello' }));
    const isOpen = () => preview.attachmentPreview.open;
    const isMounted = () => preview.attachmentPreviewMounted;
    try {
        await show('one');
        await open();
        expect(isOpen()).toBe(true);
        expect(isMounted()).toBe(true);
        expect(useUIStore.getState().isImagePreviewOpen).toBe(true);
        await show('two');
        expect(isOpen()).toBe(false);
        expect(isMounted()).toBe(false);
        expect(useUIStore.getState().isImagePreviewOpen).toBe(false);
        await open();
        await act(() => root.render(null));
        expect(useUIStore.getState().isImagePreviewOpen).toBe(false);
    } finally {
        await act(() => root.unmount());
        dom.restore();
    }
});
