import React from 'react';
import { createPortal } from 'react-dom';
import { cn } from '@/lib/utils';
import type { ToolPopupContent } from './types';
import { Button } from '@/components/ui/button';
import { Icon } from "@/components/icon/Icon";
import { useI18n } from '@/lib/i18n';
import { MediaArtifact } from '@/components/views/files/previews/MediaArtifact';
import { formatFileSize } from '@/lib/fileSize';
import { getPreviewViewportBounds, PREVIEW_CLOSE_CLASS, usePreviewOverlayState, usePreviewViewport } from './useToolOutputPreview';

const PREVIEW_NAV_CLASS = 'absolute top-1/2 -translate-y-1/2 z-10 size-10 rounded-full bg-surface-elevated/90 text-surface-elevated-foreground hover:bg-surface-elevated hover:text-surface-elevated-foreground focus:outline-none focus:ring-2 focus:ring-ring';

type PreviewMediaKind = 'image' | 'pdf' | 'audio' | 'video';

/**
 * Attachments forward their native MIME type. Browsers can render PDFs inline
 * and play audio/video with their own controls; anything else keeps the image
 * viewer it had before.
 */
const getPreviewMediaKind = (mimeType: string | undefined, filename: string | undefined): PreviewMediaKind => {
    const mime = (mimeType ?? '').toLowerCase().split(';', 1)[0]?.trim() ?? '';
    if (mime.startsWith('audio/')) return 'audio';
    if (mime.startsWith('video/')) return 'video';
    if (mime === 'application/pdf' || mime === 'application/x-pdf') return 'pdf';
    if (mime.startsWith('image/')) return 'image';

    const extension = filename?.split('.').pop()?.toLowerCase() ?? '';
    if (extension === 'pdf') return 'pdf';
    if (extension === 'mp3' || extension === 'wav' || extension === 'ogg' || extension === 'm4a'
        || extension === 'aac' || extension === 'flac' || extension === 'opus') return 'audio';
    if (extension === 'mp4' || extension === 'webm' || extension === 'mov' || extension === 'm4v'
        || extension === 'ogv' || extension === 'mkv') return 'video';
    return 'image';
};

interface PreviewGalleryItem {
    url: string;
    mimeType?: string;
    filename?: string;
    size?: number;
}

export const MediaPreviewDialog: React.FC<{
    popup: ToolPopupContent;
    onOpenChange: (open: boolean) => void;
    isMobile: boolean;
}> = ({ popup, onOpenChange, isMobile }) => {
    const { t } = useI18n();
    const mediaKind = getPreviewMediaKind(popup.image?.mimeType, popup.image?.filename);
    const gallery = React.useMemo<PreviewGalleryItem[]>(() => {
        const baseImage = popup.image;
        if (!baseImage || mediaKind !== 'image') return [];
        const fromPopup = Array.isArray(baseImage.gallery)
            ? baseImage.gallery.filter((item): item is PreviewGalleryItem => Boolean(item?.url))
            : [];

        if (fromPopup.length > 0) {
            return fromPopup;
        }

        return [{
            url: baseImage.url,
            mimeType: baseImage.mimeType,
            filename: baseImage.filename,
            size: baseImage.size,
        }];
    }, [mediaKind, popup.image]);

    const [currentIndex, setCurrentIndex] = React.useState(0);
    const [mediaNaturalSize, setMediaNaturalSize] = React.useState<{ url: string; width: number; height: number } | null>(null);
    const { isRendered, isVisible, isTransitioning } = usePreviewOverlayState(popup.open);
    const viewport = usePreviewViewport(popup.open);

    React.useEffect(() => {
        if (!popup.open || gallery.length === 0) {
            return;
        }

        const requestedIndex = popup.image?.index ?? -1;
        if (requestedIndex >= 0 && requestedIndex < gallery.length) {
            setCurrentIndex(requestedIndex);
            return;
        }

        const matchingIndex = popup.image?.url
            ? gallery.findIndex((item) => item.url === popup.image?.url)
            : -1;
        setCurrentIndex(matchingIndex >= 0 ? matchingIndex : 0);
    }, [gallery, popup.image?.index, popup.image?.url, popup.open]);

    const currentMedia = mediaKind === 'image'
        ? gallery[currentIndex] ?? gallery[0] ?? popup.image
        : popup.image;
    const titleFallback = mediaKind === 'image' ? 'Image preview'
        : mediaKind === 'pdf' ? 'PDF preview'
            : mediaKind === 'audio' ? 'Audio preview'
                : 'Video preview';
    const mediaTitle = currentMedia?.filename || popup.title || titleFallback;
    const hasMultipleImages = mediaKind === 'image' && gallery.length > 1;
    const mediaSizeLabel = formatFileSize(currentMedia?.size);

    const showPrevious = React.useCallback(() => {
        if (gallery.length <= 1) return;
        setCurrentIndex((prev) => (prev - 1 + gallery.length) % gallery.length);
    }, [gallery.length]);

    const showNext = React.useCallback(() => {
        if (gallery.length <= 1) return;
        setCurrentIndex((prev) => (prev + 1) % gallery.length);
    }, [gallery.length]);

    React.useEffect(() => {
        if (!popup.open) {
            return;
        }

        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                onOpenChange(false);
                return;
            }

            if (event.key === 'ArrowLeft' && hasMultipleImages) {
                event.preventDefault();
                showPrevious();
                return;
            }

            if (event.key === 'ArrowRight' && hasMultipleImages) {
                event.preventDefault();
                showNext();
            }
        };

        window.addEventListener('keydown', onKeyDown);
        return () => {
            window.removeEventListener('keydown', onKeyDown);
        };
    }, [hasMultipleImages, onOpenChange, popup.open, showNext, showPrevious]);

    // The measured size belongs to one URL. Resetting it in an effect on URL
    // change raced the load event of an already-cached image, which left the
    // viewer stuck at its maximum box with wide dead margins around the image.
    const currentMediaUrl = currentMedia?.url;
    const currentNaturalSize = mediaNaturalSize && mediaNaturalSize.url === currentMediaUrl
        ? mediaNaturalSize
        : null;

    const imageDisplaySize = React.useMemo(() => {
        const maxWidth = Math.max(160, viewport.width * (isMobile ? 0.86 : 0.75));
        const maxHeight = Math.max(160, viewport.height * (isMobile ? 0.72 : 0.75));

        if (!currentNaturalSize) {
            return {
                width: Math.round(maxWidth),
                height: Math.round(maxHeight),
            };
        }

        const widthScale = maxWidth / currentNaturalSize.width;
        const heightScale = maxHeight / currentNaturalSize.height;
        const scale = Math.min(widthScale, heightScale);

        return {
            width: Math.max(1, Math.round(currentNaturalSize.width * scale)),
            height: Math.max(1, Math.round(currentNaturalSize.height * scale)),
        };
    }, [currentNaturalSize, isMobile, viewport.height, viewport.width]);

    const mediaDisplaySize = React.useMemo(() => {
        if (mediaKind === 'image') return imageDisplaySize;

        const bounds = getPreviewViewportBounds(viewport, isMobile);
        if (mediaKind === 'audio') {
            return { width: Math.round(Math.min(480, bounds.maxWidth)), height: 220 };
        }
        if (mediaKind === 'pdf') {
            return {
                width: Math.round(Math.min(bounds.maxWidth, 1024)),
                height: Math.round(Math.min(bounds.maxHeight, 900)),
            };
        }
        const width = Math.round(bounds.maxWidth);
        return {
            width,
            height: Math.round(Math.min(bounds.maxHeight, Math.max(180, width * 9 / 16))),
        };
    }, [imageDisplaySize, isMobile, mediaKind, viewport]);

    if (!isRendered || !currentMedia) {
        return null;
    }

    const content = (
        <div className={cn('fixed inset-0 z-50', popup.open ? 'pointer-events-auto' : 'pointer-events-none')}>
            <div
                aria-hidden="true"
                className={cn(
                    // Same scrim as DialogOverlay, so the image viewer sits on
                    // the app the way every other dialog does.
                    'oc-glass-backdrop absolute inset-0 bg-surface-overlay/60',
                    isTransitioning && 'transition-opacity duration-150 ease-out',
                    isVisible ? 'opacity-100' : 'opacity-0'
                )}
                onMouseDown={() => onOpenChange(false)}
            />

            {hasMultipleImages && (
                <>
                    <Button type="button" variant="ghost" size="icon"
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={showPrevious}
                        className={cn(PREVIEW_NAV_CLASS, 'left-3')}
                        aria-label={t('chat.toolOutputDialog.image.previousAria')}
                    >
                        <Icon name="arrow-left-s" className="size-6" />
                    </Button>
                    <Button type="button" variant="ghost" size="icon"
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={showNext}
                        className={cn(PREVIEW_NAV_CLASS, 'right-3')}
                        aria-label={t('chat.toolOutputDialog.image.nextAria')}
                    >
                        <Icon name="arrow-right-s" className="size-6" />
                    </Button>
                </>
            )}

            <div
                className={cn(
                    'absolute inset-0 flex items-center justify-center pointer-events-none',
                    isMobile ? 'p-2.5' : 'p-4'
                )}
            >
                <div
                    className={cn(
                        'pointer-events-auto flex flex-col gap-2',
                        isTransitioning && 'transition-opacity duration-150 ease-out',
                        isVisible ? 'opacity-100' : 'opacity-0'
                    )}
                    style={{ width: `${mediaDisplaySize.width}px` }}
                >
                    <div className="flex items-center justify-between gap-2">
                        <div className="min-w-0 flex-1 text-foreground typography-ui-header font-semibold truncate" title={mediaTitle}>
                            {mediaTitle}
                        </div>
                        {mediaSizeLabel ? (
                            <span className="shrink-0 typography-meta text-muted-foreground">{mediaSizeLabel}</span>
                        ) : null}
                        <Button type="button" variant="ghost" size="icon"
                            className={PREVIEW_CLOSE_CLASS}
                            onClick={() => onOpenChange(false)}
                            aria-label={t('chat.toolOutputDialog.image.closeAria')}
                        >
                            <Icon name="close" className="size-4" />
                        </Button>
                    </div>

                    {mediaKind === 'pdf' ? (
                        <iframe
                            src={currentMedia.url}
                            title={mediaTitle}
                            className="block w-full rounded-lg border border-border/30 bg-white"
                            style={{ height: `${mediaDisplaySize.height ?? 480}px` }}
                        />
                    ) : mediaKind === 'audio' ? (
                        <div
                            className="w-full overflow-hidden rounded-lg border border-border/30 bg-[var(--surface-elevated)]"
                            style={{ height: `${mediaDisplaySize.height ?? 220}px` }}
                        >
                            <MediaArtifact
                                kind="audio"
                                src={currentMedia.url}
                                name={mediaTitle}
                                sizeBytes={currentMedia.size ?? null}
                            />
                        </div>
                    ) : mediaKind === 'video' ? (
                        <div
                            className="w-full overflow-hidden rounded-lg border border-border/30 bg-[var(--surface-background)]"
                            style={{ height: `${mediaDisplaySize.height ?? 320}px` }}
                        >
                            <MediaArtifact
                                kind="video"
                                src={currentMedia.url}
                                name={mediaTitle}
                                sizeBytes={currentMedia.size ?? null}
                            />
                        </div>
                    ) : (
                        <img
                            src={currentMedia.url}
                            alt={mediaTitle}
                            className="block object-contain"
                            style={{ width: `${imageDisplaySize.width}px`, height: `${imageDisplaySize.height}px` }}
                            loading="lazy"
                            onLoad={(event) => {
                                const element = event.currentTarget;
                                const width = element.naturalWidth;
                                const height = element.naturalHeight;
                                const url = element.getAttribute('src') ?? '';
                                if (width > 0 && height > 0) {
                                    setMediaNaturalSize((previous) => {
                                        if (previous && previous.url === url && previous.width === width && previous.height === height) {
                                            return previous;
                                        }
                                        return { url, width, height };
                                    });
                                }
                            }}
                        />
                    )}
                </div>
            </div>
        </div>
    );

    return createPortal(content, document.body);
};
