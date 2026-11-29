import { afterEach, describe, expect, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';

import type { IntegrateConflict } from '@/lib/git/integrateWorktreeCommits';
import { useIntegrateConflicts, type IntegrateConflictsEnvironment } from './useIntegrateConflicts';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser, document: browser.document, navigator: browser.navigator,
  Node: browser.Node, Element: browser.Element, HTMLElement: browser.HTMLElement,
  Event: browser.Event, localStorage: browser.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
});

type Listener = (event: { type: string }) => void;

const conflict: IntegrateConflict = {
  kind: 'conflict',
  state: {
    repoRoot: '/repo',
    tempWorktreePath: '/tmp/oc-integrate-x',
    revision: 1,
    sourceBranch: 'task',
    targetBranch: 'main',
    targetSha: 'aaaa1111',
    pickBase: 'bbbb2222',
    commits: ['cccc3333'],
    skippedCommits: [],
    remainingCommits: ['cccc3333'],
    currentCommit: 'cccc3333',
  },
  details: { statusPorcelain: '', unmergedFiles: [], diff: '', currentPatchMeta: '', currentPatch: '' },
};

interface ConflictProbeSnapshot {
  current: readonly IntegrateConflict[];
}

let container: HTMLElement | null = null;
let root: Root | null = null;

const flush = async () => {
  await act(async () => undefined);
};

const mount = (
  directory: string | null,
  isGitRepo: boolean,
  environment: IntegrateConflictsEnvironment,
) => {
  const seen: ConflictProbeSnapshot = { current: [] };
  const Probe = () => {
    seen.current = useIntegrateConflicts(directory, isGitRepo, environment).conflicts;
    return null;
  };
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root?.render(React.createElement(Probe)));
  return seen;
};

const makeEnvironment = () => {
  const listeners = new Set<Listener>();
  const runtimeListeners = new Set<() => void>();
  const listedIn: string[] = [];
  let result: IntegrateConflict[] = [];
  let failure: Error | null = null;
  const environment: IntegrateConflictsEnvironment = {
    source: {
      list: async (directory: string) => {
        listedIn.push(directory);
        if (failure) throw failure;
        return result;
      },
    },
    subscribeEvents: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    subscribeRuntimeChange: (listener) => {
      runtimeListeners.add(listener);
      return () => runtimeListeners.delete(listener);
    },
    isSpace: (directory) => directory.startsWith('/spaces/'),
  };
  return {
    environment,
    listedIn,
    emit: (event: { type: string }) => {
      for (const listener of listeners) listener(event);
    },
    setResult: (next: IntegrateConflict[]) => { result = next; },
    setFailure: (next: Error | null) => { failure = next; },
  };
};

afterEach(() => {
  if (root) act(() => root?.unmount());
  container?.remove();
  container = null;
  root = null;
});

describe('useIntegrateConflicts', () => {
  test('loads conflicts for the directory once mounted', async () => {
    const harness = makeEnvironment();
    harness.setResult([conflict]);
    const seen = mount('/repo', true, harness.environment);
    await flush();
    expect(harness.listedIn).toEqual(['/repo']);
    expect(seen.current).toEqual([conflict]);
  });

  test('a failed read shows no conflicts instead of a stale or crashing state', async () => {
    const harness = makeEnvironment();
    harness.setFailure(new Error('offline'));
    const seen = mount('/repo', true, harness.environment);
    await flush();
    expect(seen.current).toEqual([]);
  });

  test('a worktree-changed event reloads the conflicts', async () => {
    const harness = makeEnvironment();
    const seen = mount('/repo', true, harness.environment);
    await flush();
    expect(harness.listedIn).toHaveLength(1);
    harness.setResult([conflict]);
    await act(async () => harness.emit({ type: 'worktree-changed' }));
    await flush();
    expect(harness.listedIn).toEqual(['/repo', '/repo']);
    expect(seen.current).toEqual([conflict]);
  });

  test('no listing happens outside git repositories, without a directory, or in a space', async () => {
    const harness = makeEnvironment();
    mount('/repo', false, harness.environment);
    mount(null, true, harness.environment);
    mount('/spaces/abcdef123456/app', true, harness.environment);
    await flush();
    expect(harness.listedIn).toEqual([]);
  });

  test('a runtime endpoint change clears the loaded conflicts', async () => {
    const harness = makeEnvironment();
    harness.setResult([conflict]);
    const runtimeListeners = new Set<() => void>();
    const environment: IntegrateConflictsEnvironment = {
      ...harness.environment,
      subscribeRuntimeChange: (listener) => {
        runtimeListeners.add(listener);
        return () => runtimeListeners.delete(listener);
      },
    };
    const seen = mount('/repo', true, environment);
    await flush();
    expect(seen.current).toEqual([conflict]);
    await act(async () => {
      for (const listener of runtimeListeners) listener();
    });
    expect(seen.current).toEqual([]);
  });
});
