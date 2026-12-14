import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { toast } from 'sonner';

import { RuntimeAPIContext } from '@/contexts/runtimeAPIContext';
import type { RuntimeAPIs } from '@/lib/api/types';
import { I18nProvider } from '@/lib/i18n';
import { installFakeRuntimeFetch, resetFakeRuntimeFetch } from '@/lib/test-runtime-fetch';
import { useFilesViewTabsStore } from '@/stores/useFilesViewTabsStore';
import { createWebAPIs } from '../../../../../web/src/api/index';

import { useFileTreeDialogs, type FileTreeDialogData, type FileTreeDialogType } from './useFileTreeDialogs';

const REFUSAL_DETAIL = 'Writing outside the workspace is not allowed';

const problemResponse = (detail: string, status = 403) => new Response(
  JSON.stringify({
    type: 'urn:ohpichamber:problem:FORBIDDEN',
    title: 'Host request failed',
    status,
    detail,
    code: 'FORBIDDEN',
    retryable: false,
  }),
  { status, headers: { 'content-type': 'application/problem+json' } },
);

type DialogControls = {
  submit: () => Promise<void>;
  openDialog: (type: FileTreeDialogType, data: FileTreeDialogData) => void;
  setInput: (value: string) => void;
};

const renderDialogs = async (root: Root, apis: RuntimeAPIs, controls: DialogControls): Promise<void> => {
  const Probe = () => {
    const dialogs = useFileTreeDialogs({
      root: '/repo',
      panelRoot: '/repo',
      selectedPath: null,
      refreshDirectory: async () => undefined,
    });
    controls.submit = () => dialogs.handleDialogSubmit();
    controls.openDialog = dialogs.handleOpenDialog;
    controls.setInput = dialogs.setDialogInputValue;
    return null;
  };
  await act(async () => {
    root.render(
      <I18nProvider>
        <RuntimeAPIContext.Provider value={apis}>
          <Probe />
        </RuntimeAPIContext.Provider>
      </I18nProvider>,
    );
  });
};

describe('useFileTreeDialogs Host problem detail', () => {
  let windowInstance: Window;
  let errorMessages: unknown[];
  let restoreGlobals: () => void = () => undefined;
  let root: Root | null = null;
  let errorSpy: ReturnType<typeof spyOn>;
  let successSpy: ReturnType<typeof spyOn>;

  beforeEach(() => {
    windowInstance = new Window({ url: 'http://localhost' });
    const globals = {
      window: windowInstance,
      document: windowInstance.document,
      navigator: windowInstance.navigator,
      location: windowInstance.location,
      localStorage: windowInstance.localStorage,
      HTMLElement: windowInstance.HTMLElement,
      Element: windowInstance.Element,
      Node: windowInstance.Node,
      Event: windowInstance.Event,
      CustomEvent: windowInstance.CustomEvent,
      MutationObserver: windowInstance.MutationObserver,
      IS_REACT_ACT_ENVIRONMENT: true,
    };
    const descriptors = Object.getOwnPropertyDescriptors(globalThis);
    Object.assign(globalThis, globals);
    restoreGlobals = () => {
      for (const key of Object.keys(globals)) {
        const descriptor = descriptors[key];
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else Reflect.deleteProperty(globalThis, key);
      }
    };
    useFilesViewTabsStore.setState({ byRoot: {} });
    errorMessages = [];
    errorSpy = spyOn(toast, 'error').mockImplementation((message) => {
      errorMessages.push(message);
      return 'toast';
    });
    successSpy = spyOn(toast, 'success').mockImplementation(() => 'toast');
    installFakeRuntimeFetch(async () => problemResponse(REFUSAL_DETAIL));
  });

  afterEach(async () => {
    if (root) {
      const mounted = root;
      root = null;
      await act(async () => mounted.unmount());
    }
    errorSpy.mockRestore();
    successSpy.mockRestore();
    resetFakeRuntimeFetch();
    useFilesViewTabsStore.setState({ byRoot: {} });
    restoreGlobals();
    windowInstance.close();
  });

  const mountRefusingHost = async (): Promise<DialogControls> => {
    const host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
    const controls: DialogControls = {
      submit: () => Promise.resolve(),
      openDialog: () => undefined,
      setInput: () => undefined,
    };
    await renderDialogs(root, createWebAPIs(), controls);
    return controls;
  };

  test('a create-file refusal toast carries the Host problem detail', async () => {
    const dialogs = await mountRefusingHost();

    await act(async () => dialogs.openDialog('createFile', { path: '/repo' }));
    await act(async () => dialogs.setInput('notes.ts'));
    await act(async () => dialogs.submit());

    expect(errorMessages.at(-1)).toBe(REFUSAL_DETAIL);
    expect(successSpy).not.toHaveBeenCalled();
  });

  test('a name conflict keeps the input open and retries only the exclusive create route', async () => {
    const requests: string[] = [];
    installFakeRuntimeFetch(async (url) => {
      requests.push(new URL(url, 'http://localhost').pathname);
      return Response.json({
        type: 'urn:ohpichamber:problem:CONFLICT', title: 'Conflict', status: 409, code: 'CONFLICT',
        retryable: false, detail: 'File already exists', details: { reason: 'already-exists' },
      }, { status: 409 });
    });
    const dialogs = await mountRefusingHost();
    await act(async () => dialogs.openDialog('createFile', { path: '/repo' }));
    await act(async () => dialogs.setInput('notes.ts'));
    await act(async () => dialogs.submit());
    await act(async () => dialogs.submit());
    expect(requests).toEqual(['/api/fs/create', '/api/fs/create']);
    expect(errorMessages.at(-1)).toContain('notes.ts');
    expect(successSpy).not.toHaveBeenCalled();
  });

  test('a create-folder refusal toast carries the Host problem detail', async () => {
    const dialogs = await mountRefusingHost();

    await act(async () => dialogs.openDialog('createFolder', { path: '/repo' }));
    await act(async () => dialogs.setInput('docs'));
    await act(async () => dialogs.submit());

    expect(errorMessages.at(-1)).toBe(REFUSAL_DETAIL);
    expect(successSpy).not.toHaveBeenCalled();
  });

  test('a rename refusal toast carries the Host problem detail', async () => {
    const dialogs = await mountRefusingHost();

    await act(async () => dialogs.openDialog('rename', { path: '/repo/old.ts', name: 'old.ts' }));
    await act(async () => dialogs.setInput('new.ts'));
    await act(async () => dialogs.submit());

    expect(errorMessages.at(-1)).toBe(REFUSAL_DETAIL);
    expect(successSpy).not.toHaveBeenCalled();
  });

  test('a delete refusal toast carries the Host problem detail', async () => {
    const dialogs = await mountRefusingHost();

    await act(async () => dialogs.openDialog('delete', { path: '/repo/old.ts' }));
    await act(async () => dialogs.submit());

    expect(errorMessages.at(-1)).toBe(REFUSAL_DETAIL);
    expect(successSpy).not.toHaveBeenCalled();
  });
});
