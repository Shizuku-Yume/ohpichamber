import { expect, spyOn, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { toast } from '@/components/ui';
import { installHookTestDom } from '@/components/session/sidebar/test-utils/testDom';
import type { FilesAPI } from '@/lib/api/types';
import { FilesystemError } from '@/lib/api/files-errors';
import { useFileOperations } from './useFileOperations';

test('mobile new file refuses an old adapter and preserves the name on exclusive-create conflict', async () => {
  const dom = installHookTestDom();
  const root = createRoot(dom.container);
  const error = spyOn(toast, 'error').mockImplementation(() => 'toast');
  const noop = () => undefined;
  const writes: string[] = [];
  const files: FilesAPI = {
    listDirectory: async (directory) => ({ directory, entries: [] }),
    search: async () => [],
    createDirectory: async (path) => ({ success: true, path }),
    writeFile: async (path) => {
      writes.push(path);
      return { success: true, path };
    },
  };
  let ops: ReturnType<typeof useFileOperations>;
  function Probe() {
    ops = useFileOperations({
      fileDirectory: { refreshDirectory: async () => undefined },
      fileDocument: { setDesktopImageSrc: noop, setFileContent: noop, setFileError: noop, setLoadedFilePath: noop },
      layout: { setShowMobilePageContent: noop },
      scope: { root: '/repo', panelRoot: '/repo' },
      tabs: { removeOpenPathsByPrefix: noop, selectedFile: null, setSelectedPath: noop },
      files, isMobile: true, t: (key) => key,
    });
    return null;
  }
  const current = () => ops;
  try {
    await act(async () => root.render(<Probe />));
    expect(current().canCreateFile).toBe(false);
    await act(async () => ops.handleOpenDialog('createFile', { path: '/repo' }));
    await act(async () => ops.setDialogInputValue('same.txt'));
    await act(async () => ops.handleDialogSubmit());
    expect(error).toHaveBeenCalledWith('sidebarFilesTree.toast.writeNotSupported');
    files.createFile = async () => { throw new FilesystemError('Conflict', { reason: 'already-exists' }); };
    await act(async () => ops.handleDialogSubmit());
    expect(error).toHaveBeenCalledWith('sidebarFilesTree.toast.nameTaken');
    expect(current().activeDialog).toBe('createFile');
    expect(current().dialogInputValue).toBe('same.txt');
    expect(writes).toEqual([]);
  } finally {
    await act(async () => root.unmount());
    error.mockRestore();
    dom.restore();
  }
});
