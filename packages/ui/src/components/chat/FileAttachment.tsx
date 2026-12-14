import { INLINE_SERVER_ATTACHMENT_ID_PREFIX } from './composer/attachments/inlineMentionAttachments';
import React, { useRef, memo } from 'react';
import type { AttachmentPart, Part } from '@ohpichamber/agent-contract';
import { canonicalClient } from '@/api/canonicalClient';
import { isCapacitorMobileApp } from '@/apps/mobileNativeChrome';
import { shareFileFromNativeApp } from '@/lib/nativeFileShare';
import { getRuntimeKey, subscribeRuntimeEndpointChanged } from '@/lib/runtime-switch';
import { useDraftAttachedFiles, useInputStore } from '@/sync/input-store';
import type { ChatDraftIdentity } from '@/lib/chatDraftPersistence';
import type { AttachedFile } from '@/sync/session-ui-store';
import { useUIStore } from '@/stores/useUIStore';
import { toast } from '@/components/ui';
import { cn } from '@/lib/utils';
import { formatFileSize } from '@/lib/fileSize';
import { getLanguageFromExtension } from '@/lib/toolHelpers';
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip';
import { FileTypeIcon } from '@/components/icons/FileTypeIcon';
import { Button } from '@/components/ui/button';
import { Icon } from "@/components/icon/Icon";
import { useI18n } from '@/lib/i18n';

import type { ToolPopupContent } from './message/types';
import { problemMessage } from '@/lib/problemMessage';

const FileAttachmentButton = memo(() => {
  const { t } = useI18n();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const addAttachedFile = useInputStore((state) => state.addAttachedFile);
  const isMobile = useUIStore((state) => state.isMobile);
  const buttonSizeClass = isMobile ? 'size-9' : 'size-7';
  const iconSizeClass = isMobile ? 'size-5' : 'size-[18px]';

  const attachFiles = async (files: FileList | File[]) => {
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      try {
        await addAttachedFile(file);
      } catch (error) {
        console.error('File attach failed', error);
        toast.error(error instanceof Error ? error.message : t('chat.fileAttachment.toast.attachFailed'));
      }
    }
  };

  const handleFileSelect = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    if (!files) return;
    await attachFiles(files);

    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="hidden"
        onChange={handleFileSelect}
      />
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="icon"
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className={cn(
              'rounded-lg text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
              buttonSizeClass
            )}
            aria-label={t('chat.fileAttachment.actions.attachAria')}
          >
            <Icon name="attachment-2" className={iconSizeClass} />
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top">
          <p>{t('chat.fileAttachment.actions.attach')}</p>
        </TooltipContent>
      </Tooltip>
    </>
  );
});

FileAttachmentButton.displayName = 'FileAttachmentButton';

interface ImagePreviewProps {
  file: AttachedFile;
  onRemove: () => void;
  onShowPopup?: (content: ToolPopupContent) => void;
  gallery?: NonNullable<ToolPopupContent['image']>['gallery'];
  index?: number;
}

const ImagePreview = memo(({ file, onRemove, onShowPopup, gallery, index = 0 }: ImagePreviewProps) => {
  const { t } = useI18n();
  const isLocalImagePreview =
    file.source !== 'server' &&
    file.mimeType.startsWith('image/') &&
    file.dataUrl?.startsWith('data:image/');

  const imageUrl = isLocalImagePreview ? file.dataUrl : (file.serverPath || '');

  const extractFilename = (path: string): string => {
    const normalized = path.replace(/\\/g, '/');
    const parts = normalized.split('/');
    return parts[parts.length - 1] || path;
  };

  const getFileExtension = (filename: string): string => {
    const parts = filename.split('.');
    return parts.length > 1 ? parts[parts.length - 1].toLowerCase() : '';
  };

  const displayName = extractFilename(file.filename);
  const extension = getFileExtension(file.filename);
  const handleOpenPreview = React.useCallback(() => {
    if (!onShowPopup || !imageUrl) return;

    onShowPopup({
      open: true,
      title: displayName || 'Image',
      content: '',
      image: {
        url: imageUrl,
        mimeType: file.mimeType,
        filename: displayName,
        size: file.size,
        gallery,
        index,
      },
    });
  }, [displayName, file.mimeType, file.size, gallery, imageUrl, index, onShowPopup]);

  if (!imageUrl) {
    // Fallback to text-only for server images without preview
    return (
      <Button
        variant="ghost"
        size="sm"
        type="button"
        className="h-5 justify-start px-0 text-start text-sm font-normal transition-opacity hover:opacity-80 has-[>svg]:px-0"
      >
        <FileTypeIcon filePath={file.filename} extension={extension} className="size-4" />
        <span className="text-foreground truncate max-w-[200px]">
          {displayName}
        </span>
        <span
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          className="flex items-center justify-center h-5 w-5 flex-shrink-0 hover:bg-interactive-hover rounded-full transition-colors cursor-pointer"
          aria-label={t('chat.fileAttachment.actions.removeNamed', { name: displayName })}
        >
          <Icon name="close" className="size-4 text-muted-foreground" />
        </span>
      </Button>
    );
  }

  return (
    <div
      role={onShowPopup ? 'button' : undefined}
      tabIndex={onShowPopup ? 0 : undefined}
      onClick={handleOpenPreview}
      onKeyDown={(event) => {
        if (!onShowPopup) return;
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          handleOpenPreview();
        }
      }}
      className="relative h-16 w-16 rounded-lg border border-edge bg-background overflow-hidden flex-shrink-0 cursor-zoom-in focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      aria-label={displayName}
    >
      <img
        src={imageUrl}
        alt={displayName}
        className="h-full w-full object-cover"
        loading="lazy"
      />
      <Button
        variant="ghost"
        size="icon"
        type="button"
        onClick={(event) => {
          event.stopPropagation();
          onRemove();
        }}
        className="absolute top-1 right-1 size-5 bg-background/80 hover:bg-background focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        // Inline: the mobile stylesheet floors every button at 36px, which
        // would swallow a 64px thumbnail; the thumbnail itself is the target.
        style={{ width: 20, height: 20, minWidth: 0, minHeight: 0 }}
        title={t('chat.fileAttachment.actions.removeImage')}
        aria-label={t('chat.fileAttachment.actions.removeNamed', { name: displayName })}
      >
        <Icon name="close" className="size-3.5" />
      </Button>
    </div>
  );
});

ImagePreview.displayName = 'ImagePreview';

const useFileDetails = (file: AttachedFile) => {
  const getFileExtension = (filename: string): string => {
    const parts = filename.split('.');
    return parts.length > 1 ? parts[parts.length - 1].toLowerCase() : '';
  };

  const extractFilename = (path: string): string => {
    const normalized = path.replace(/\\/g, '/');
    const parts = normalized.split('/');
    const filename = parts[parts.length - 1];
    return filename || path;
  };

  return {
    displayName: extractFilename(file.filename),
    fileSize: formatFileSize(file.size),
    extension: getFileExtension(file.filename),
  };
};

interface FileChipProps {
  file: AttachedFile;
  onRemove: () => void;
}

const FileChip = memo(({ file, onRemove }: FileChipProps) => {
  const { t } = useI18n();
  const { displayName, fileSize, extension } = useFileDetails(file);

  return (
    <Button
      variant="ghost"
      size="sm"
      type="button"
      className="justify-start rounded-lg border border-edge bg-background pl-2 pr-1 text-start text-xs font-normal transition-opacity hover:bg-background hover:opacity-90 has-[>svg]:px-2 has-[>svg]:pr-1"
      title={displayName}
    >
      <FileTypeIcon filePath={file.filename} extension={extension} className="size-4 flex-shrink-0" />
      <span className="truncate max-w-[200px]">{displayName}</span>
      {fileSize && <span className="text-muted-foreground flex-shrink-0">{fileSize}</span>}
      <span
        data-remove-button
        onClick={(e) => {
          e.stopPropagation();
          onRemove();
        }}
        className="flex items-center justify-center h-5 w-5 flex-shrink-0 hover:bg-interactive-hover rounded-md transition-colors cursor-pointer"
        aria-label={t('chat.fileAttachment.actions.removeNamed', { name: displayName })}
      >
        <Icon name="close" className="size-3.5 text-muted-foreground" />
      </span>
    </Button>
  );
});

FileChip.displayName = 'FileChip';

interface AttachedFilesListProps {
  onShowPopup?: (content: ToolPopupContent) => void;
  className?: string;
  /** The composer draft whose files to show; its own even while another composer holds the slot. */
  draftIdentity?: ChatDraftIdentity | null;
}

export const AttachedFilesList = memo(({ onShowPopup, className, draftIdentity }: AttachedFilesListProps) => {
  const attachedFiles = useDraftAttachedFiles(draftIdentity);
  const removeAttachedFile = useInputStore((state) => state.removeAttachedFile);

  const localFiles = attachedFiles.filter((file) => file.source !== 'server' && !file.id.startsWith(INLINE_SERVER_ATTACHMENT_ID_PREFIX));

  if (localFiles.length === 0) return null;

  const images = localFiles.filter((f) => f.mimeType.startsWith('image/'));
  const otherFiles = localFiles.filter((f) => !f.mimeType.startsWith('image/'));
  const imageGallery = images.map((file) => ({
    url: file.dataUrl || file.serverPath || '',
    mimeType: file.mimeType,
    filename: file.filename,
    size: file.size,
  })).filter((image) => image.url);

  return (
    <div className={cn('w-full space-y-2', className)}>
      {/* Images row - inline with previews */}
      {images.length > 0 && (
        <div className="flex items-center gap-2 flex-wrap">
          {images.map((file, index) => (
            <ImagePreview
              key={file.id}
              file={file}
              onRemove={() => removeAttachedFile(file.id)}
              onShowPopup={onShowPopup}
              gallery={imageGallery}
              index={index}
            />
          ))}
        </div>
      )}

      {/* Other files row - inline text-only */}
      {otherFiles.length > 0 && (
        <div className="flex items-center gap-2 flex-wrap">
          {otherFiles.map((file) => (
            <FileChip
              key={file.id}
              file={file}
              onRemove={() => removeAttachedFile(file.id)}
            />
          ))}
        </div>
      )}
    </div>
  );
});

AttachedFilesList.displayName = 'AttachedFilesList';

type AttachmentImageState =
  | { kind: 'loading' }
  | { kind: 'ready'; url: string }
  | { kind: 'failed' };

const NativeAttachmentThumbnail = memo(({ part, workspaceId, runtimeKey, compact, onReady, onOpen }: {
  part: AttachmentPart;
  workspaceId: string | undefined;
  runtimeKey: string;
  compact: boolean;
  onReady: (attachmentId: string, url: string | null) => void;
  onOpen: () => void;
}) => {
  const { t } = useI18n();
  const [state, setState] = React.useState<AttachmentImageState>({ kind: 'loading' });
  const objectUrlRef = React.useRef<string | null>(null);
  const sizeText = formatFileSize(part.size);

  const fail = React.useCallback(() => {
    const url = objectUrlRef.current;
    objectUrlRef.current = null;
    if (url) {
      onReady(part.attachmentId, null);
      URL.revokeObjectURL(url);
    }
    setState({ kind: 'failed' });
  }, [onReady, part.attachmentId]);

  React.useEffect(() => {
    if (!workspaceId) {
      setState({ kind: 'failed' });
      return;
    }
    let active = true;
    setState({ kind: 'loading' });
    void canonicalClient.readAttachment(workspaceId, part.attachmentId).then((blob) => {
      if (!active || getRuntimeKey() !== runtimeKey) return;
      const url = URL.createObjectURL(blob);
      objectUrlRef.current = url;
      setState({ kind: 'ready', url });
      onReady(part.attachmentId, url);
    }).catch(() => {
      if (active && getRuntimeKey() === runtimeKey) setState({ kind: 'failed' });
    });
    return () => {
      active = false;
      const url = objectUrlRef.current;
      objectUrlRef.current = null;
      if (url) {
        onReady(part.attachmentId, null);
        URL.revokeObjectURL(url);
      }
    };
  }, [workspaceId, runtimeKey, part.attachmentId, onReady]);

  const failed = state.kind === 'failed';
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          type="button"
          aria-label={part.name}
          disabled={state.kind !== 'ready'}
          onClick={onOpen}
          title={failed ? t('filesView.error.readFileFailed') : undefined}
          className={cn(
            'overflow-hidden rounded-lg border border-border/40 bg-muted/10 disabled:pointer-events-auto disabled:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-ring',
            compact
              ? 'size-12 flex-none snap-start sm:size-14 md:size-16'
              : 'aspect-video h-auto w-full',
          )}
        >
          {state.kind === 'ready' ? (
            <img
              src={state.url}
              alt={part.name}
              className="h-full w-full object-cover"
              loading="lazy"
              onError={fail}
            />
          ) : (
            <span className="flex h-full w-full items-center justify-center bg-muted/30 text-muted-foreground">
              <Icon name="file-image" className="size-6" />
            </span>
          )}
          {!compact && state.kind === 'ready' && (
            <>
              <span className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[var(--surface-foreground)]/60 via-transparent to-transparent opacity-0 transition-opacity group-hover:opacity-100" />
              <span className="pointer-events-none absolute inset-x-0 bottom-0 p-2 text-left text-[var(--surface-background)] opacity-0 transition-opacity group-hover:opacity-100">
                <span className="block truncate text-xs font-medium">{part.name}</span>
                {sizeText && <span className="block text-xs opacity-80">{sizeText}</span>}
              </span>
            </>
          )}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={6} className="typography-meta px-2 py-1">
        {failed ? t('filesView.error.readFileFailed') : `${part.name}${sizeText ? ` (${sizeText})` : ''}`}
      </TooltipContent>
    </Tooltip>
  );
});

NativeAttachmentThumbnail.displayName = 'NativeAttachmentThumbnail';

const NativeAttachmentChip = memo(({ part, compact, onOpen, onDownload }: {
  part: AttachmentPart;
  compact: boolean;
  onOpen: (part: AttachmentPart) => void;
  onDownload: (part: AttachmentPart) => void;
}) => {
  const { t } = useI18n();
  const sizeText = formatFileSize(part.size);
  const downloadLabel = t('sidebarFilesTree.menu.download');
  const extension = part.name.split('.').pop() || '';
  const isPdf = part.mediaType.includes('pdf');

  if (compact) {
    return (
      <div className="inline-flex max-w-full items-stretch overflow-hidden rounded-lg border border-border/30 bg-muted/30 typography-meta">
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              type="button"
              onClick={() => onOpen(part)}
              className="h-auto min-w-0 shrink justify-start gap-1 rounded-none px-2 py-0.5 typography-meta font-normal hover:text-primary has-[>svg]:px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-ring"
            >
              {isPdf ? (
                <Icon name="file-pdf" className="size-3.5 text-muted-foreground" />
              ) : (
                <FileTypeIcon filePath={part.name} extension={extension} className="size-3.5 text-muted-foreground" />
              )}
              <span className="block max-w-[140px] truncate" title={part.name}>{part.name}</span>
              {sizeText && <span className="shrink-0 text-muted-foreground">{sizeText}</span>}
            </Button>
          </TooltipTrigger>
          <TooltipContent>
            <p>{part.name}{sizeText ? ` (${sizeText})` : ''}</p>
          </TooltipContent>
        </Tooltip>
        <Button
          variant="ghost"
          size="icon"
          type="button"
          onClick={() => onDownload(part)}
          aria-label={downloadLabel}
          title={downloadLabel}
          className="h-auto w-5 rounded-none border-l border-border/30 text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        >
          <Icon name="download" className="size-3" />
        </Button>
      </div>
    );
  }

  return (
    <div className="flex items-center gap-2 rounded-lg border border-border/40 bg-muted/10 text-left text-sm transition-colors hover:bg-muted/20">
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            type="button"
            onClick={() => onOpen(part)}
            className="h-auto min-w-0 flex-1 shrink justify-start gap-2 p-2 text-start text-sm font-normal focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-1 focus-visible:ring-ring"
          >
            <span className="flex-shrink-0">
              {isPdf ? (
                <Icon name="file-pdf" className="size-4 text-muted-foreground" />
              ) : (
                <Icon name="file" className="size-4 text-muted-foreground" />
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium">{part.name}</span>
              {sizeText && <span className="block text-xs text-muted-foreground">{sizeText}</span>}
            </span>
          </Button>
        </TooltipTrigger>
        <TooltipContent>
          <p>{part.name}{sizeText ? ` (${sizeText})` : ''}</p>
        </TooltipContent>
      </Tooltip>
      <Button
        variant="ghost"
        size="icon"
        type="button"
        onClick={() => onDownload(part)}
        aria-label={downloadLabel}
        title={downloadLabel}
        className="mr-2 size-7 text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <Icon name="download" className="size-4" />
      </Button>
    </div>
  );
});

NativeAttachmentChip.displayName = 'NativeAttachmentChip';

interface MessageFilesDisplayProps {
  files: readonly Part[];
  workspaceId: string | undefined;
  onShowPopup?: (content: ToolPopupContent) => void;
  compact?: boolean;
  className?: string;
}

export const MessageFilesDisplay = memo(({ files, workspaceId, onShowPopup, compact = false, className }: MessageFilesDisplayProps) => {
  const { t } = useI18n();
  const runtimeKey = React.useSyncExternalStore(subscribeRuntimeEndpointChanged, getRuntimeKey, getRuntimeKey);
  const scope = JSON.stringify([runtimeKey, workspaceId]);
  const attachments = files.filter((part): part is AttachmentPart => part.type === 'attachment');
  const currentFiles = React.useRef(files);
  currentFiles.current = files;
  const scopeRef = React.useRef(scope);
  scopeRef.current = scope;
  const [images, setImages] = React.useState<{ scope: string; urls: Map<string, string> }>(() => ({ scope, urls: new Map() }));
  const popupUrl = React.useRef<{ attachmentId: string; url: string } | null>(null);
  const clearPopupUrl = React.useCallback(() => {
    if (popupUrl.current) URL.revokeObjectURL(popupUrl.current.url);
    popupUrl.current = null;
  }, []);
  const generation = React.useRef(0);
  React.useEffect(() => {
    generation.current += 1;
    return () => {
      generation.current += 1;
      clearPopupUrl();
    };
  }, [scope, clearPopupUrl]);
  React.useEffect(() => {
    const popup = popupUrl.current;
    if (popup && !files.some((part) => part.type === 'attachment' && part.attachmentId === popup.attachmentId)) clearPopupUrl();
  }, [files, clearPopupUrl]);
  const onImageReady = React.useCallback((attachmentId: string, url: string | null) => {
    setImages((current) => {
      const urls = new Map(current.scope === scope ? current.urls : []);
      if (url) urls.set(attachmentId, url);
      else urls.delete(attachmentId);
      return { scope, urls };
    });
  }, [scope]);
  const openImage = (attachmentId: string) => {
    if (!onShowPopup || images.scope !== scope) return;
    const gallery = attachments.flatMap((part) => {
      const url = images.urls.get(part.attachmentId);
      return url ? [{ url, mimeType: part.mediaType, filename: part.name, size: part.size }] : [];
    });
    const url = images.urls.get(attachmentId);
    const index = gallery.findIndex((image) => image.url === url);
    const image = gallery[index];
    if (image) {
      generation.current += 1;
      clearPopupUrl();
      onShowPopup({ open: true, title: image.filename, content: '', image: { ...image, gallery, index } });
    }
  };
  const showFilePopup = async (part: AttachmentPart) => {
    if (!onShowPopup) return;
    if (!workspaceId) {
      toast.error(t('filesView.error.readFileFailed'));
      return;
    }
    generation.current += 1;
    const requestGeneration = generation.current;
    const current = () => requestGeneration === generation.current && getRuntimeKey() === runtimeKey
      && currentFiles.current.some((item) => item.type === 'attachment' && item.attachmentId === part.attachmentId);
    try {
      const blob = await canonicalClient.readAttachment(workspaceId, part.attachmentId);
      if (!current()) return;
      if (part.mediaType.startsWith('text/') || part.mediaType === 'application/json') {
        const content = await blob.text();
        if (!current()) return;
        clearPopupUrl();
        onShowPopup({ open: true, title: part.name, content, language: getLanguageFromExtension(part.name) || undefined });
        return;
      }
      clearPopupUrl();
      const url = URL.createObjectURL(blob);
      popupUrl.current = { attachmentId: part.attachmentId, url };
      onShowPopup({ open: true, title: part.name, content: '', image: { url, mimeType: part.mediaType, filename: part.name, size: part.size } });
    } catch (error) {
      if (current()) toast.error(problemMessage(error, t('filesView.error.readFileFailed')));
    }
  };
  const downloadAttachment = React.useCallback(async (part: AttachmentPart) => {
    if (!workspaceId) {
      toast.error(t('filesView.error.readFileFailed'));
      return;
    }
    const requestScope = scope;
    const current = () => scopeRef.current === requestScope && getRuntimeKey() === runtimeKey
      && currentFiles.current.some((item) => item.type === 'attachment' && item.attachmentId === part.attachmentId);
    let url: string | null = null;
    try {
      const blob = await canonicalClient.readAttachment(workspaceId, part.attachmentId);
      if (!current()) return;
      if (isCapacitorMobileApp()) {
        await shareFileFromNativeApp(new File([blob], part.name, { type: part.mediaType || blob.type || 'application/octet-stream' }));
        return;
      }
      url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = part.name;
      anchor.rel = 'noopener';
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    } catch (error) {
      if (current()) toast.error(problemMessage(error, t('filesView.toast.saveFailed')));
    } finally {
      const createdUrl = url;
      if (createdUrl) setTimeout(() => URL.revokeObjectURL(createdUrl), 0);
    }
  }, [scope, runtimeKey, t, workspaceId]);
  if (attachments.length === 0) return null;

  const renderThumbnail = (part: AttachmentPart) => (
    <NativeAttachmentThumbnail
      key={`${scope}:${part.partId}`}
      part={part}
      workspaceId={workspaceId}
      runtimeKey={runtimeKey}
      compact={compact}
      onReady={onImageReady}
      onOpen={() => openImage(part.attachmentId)}
    />
  );
  const renderChip = (part: AttachmentPart) => (
    <NativeAttachmentChip
      key={`${scope}:${part.partId}`}
      part={part}
      compact={compact}
      onOpen={(file) => { void showFilePopup(file); }}
      onDownload={(file) => { void downloadAttachment(file); }}
    />
  );

  if (compact) {
    const imageAttachments = attachments.filter((part) => part.mediaType.startsWith('image/'));
    const fileAttachments = attachments.filter((part) => !part.mediaType.startsWith('image/'));
    return (
      <div className={cn('space-y-1.5', className ?? 'mt-1.5')}>
        {fileAttachments.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {fileAttachments.map(renderChip)}
          </div>
        )}
        {imageAttachments.length > 0 && (
          <div className="overflow-x-auto -mx-1 px-1 py-0.5 scrollbar-thin">
            <div className="flex snap-x snap-mandatory gap-2">
              {imageAttachments.map(renderThumbnail)}
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className={cn('grid grid-cols-1 sm:grid-cols-2 gap-2', className)}>
      {attachments.map((part) => (
        part.mediaType.startsWith('image/') ? renderThumbnail(part) : renderChip(part)
      ))}
    </div>
  );
});

MessageFilesDisplay.displayName = 'MessageFilesDisplay';
