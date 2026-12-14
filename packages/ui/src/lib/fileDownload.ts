import { toast } from '@/components/ui';
import type { FilesAPI } from '@/lib/api/types';
import { formatFileSize } from '@/lib/fileSize';
import type { useI18n } from '@/lib/i18n';
import { getRuntimeKey, subscribeRuntimeEndpointWillChange } from '@/lib/runtime-switch';

// A Markdown link identifies an existing runtime file, never a new server or
// an outside-workspace permission. The caller supplies any grants separately.
export const parseFileDownloadLink = (href: string, windowHref: string): { path: string } | null => {
  try {
    const current = new URL(windowHref);
    const target = new URL(href, current);
    if (!['http:', 'https:', 'ohpichamber-ui:'].includes(current.protocol)
      || target.protocol !== current.protocol || target.host !== current.host || target.username || target.password
      || target.pathname !== '/api/fs/raw' || target.searchParams.get('download') !== 'true') return null;
    const path = target.searchParams.get('path');
    return path && !path.includes('\0') ? { path } : null;
  } catch {
    return null;
  }
};

type Download = NonNullable<FilesAPI['downloadFile']>;
let downloadSequence = 0;

export const startFileDownload = async (
  download: Download | undefined,
  path: string,
  options: Parameters<Download>[1],
  runtimeKey: string,
  t: ReturnType<typeof useI18n>['t'],
): Promise<void> => {
  if (!download || runtimeKey !== getRuntimeKey()) {
    toast.error(t(download ? 'sidebarFilesTree.toast.operationFailed' : 'filesView.toast.savingNotSupported'));
    return;
  }

  const id = `file-download-${++downloadSequence}`;
  const name = path.split(/[/\\]/).pop() || t('sidebarFilesTree.menu.download');
  const controller = new AbortController();
  let committing = false;
  let shown = false;
  let saved = false;
  let lastProgress = -Infinity;
  const cancel = () => {
    if (!committing) controller.abort();
  };
  const unsubscribe = subscribeRuntimeEndpointWillChange(cancel);
  window.addEventListener('pagehide', cancel);
  const show = (description: string) => {
    shown = true;
    toast.loading(name, {
      id,
      description,
      duration: Infinity,
      closeButton: false,
      cancel: committing ? undefined : { label: t('filesView.dialog.cancel'), onClick: cancel },
      onDismiss: cancel,
    });
  };

  try {
    await download(path, options, {
      signal: controller.signal,
      beforeTransfer: async () => { show(t('updateDialog.status.downloading')); },
      onProgress: ({ receivedBytes, totalBytes }) => {
        if (controller.signal.aborted || committing) return;
        const now = performance.now();
        if (receivedBytes !== totalBytes && now - lastProgress < 150) return;
        if (receivedBytes > 0) lastProgress = now;
        const received = formatFileSize(receivedBytes) || '0 B';
        show(totalBytes ? `${received} / ${formatFileSize(totalBytes)}` : received);
      },
      onCommitStart: () => {
        committing = true;
        show(t('filesView.editor.saving'));
      },
      onComplete: (result) => { saved = result.status === 'saved'; },
    });
    if (saved) toast.success(t('filesView.editor.saved'), { description: name });
  } catch (error) {
    if (!(error instanceof Error && error.name === 'AbortError' && !committing)) {
      toast.error(t('filesView.toast.saveFailed'), {
        description: error instanceof Error && error.message ? error.message : name,
      });
    }
  } finally {
    unsubscribe();
    window.removeEventListener('pagehide', cancel);
    if (shown) toast.dismiss(id);
  }
};
