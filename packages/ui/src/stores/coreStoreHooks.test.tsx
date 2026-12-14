import { expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { installHookTestDom } from '@/components/session/sidebar/test-utils/testDom';
import { nativeHostSession, nativeSnapshot } from '@/sync/session-message-loader-test-fixtures';
import { useGitBranchLabel, useGitStore } from './useGitStore';
import { useTerminalStore } from './useTerminalStore';
import { useGlobalSessionsStore } from './useGlobalSessionsStore';

test('workbench selectors observe public store actions without rerendering on unrelated updates', async () => {
  const git = useGitStore.getState();
  const terminal = useTerminalStore.getState();
  const sessions = useGlobalSessionsStore.getState();
  const dom = installHookTestDom();
  const root = createRoot(dom.container);
  const selections: Array<[string | null, string | undefined, string | undefined]> = [];
  const Header = () => {
    const branch = useGitBranchLabel('/repo');
    const label = useTerminalStore((state) => state.getActiveTab('/repo')?.label);
    const title = useGlobalSessionsStore((state) => state.entityById.get('one')?.title);
    selections.push([branch, label, title]);
    return null;
  };

  try {
    await act(async () => root.render(<Header />));
    await act(async () => {
      git.setActiveDirectory('/repo');
      git.restoreStatus('/repo', {
        current: 'main', tracking: null, unborn: false, aheadBase: null,
        ahead: 0, behind: 0, files: [], isClean: true,
      });
      terminal.createTab('/repo', 'tab-build');
      terminal.setTabLabel('/repo', 'tab-build', 'Build');
      sessions.upsertSession({ ...nativeHostSession(nativeSnapshot('one')), archivedAt: undefined, title: 'Plan' });
    });
    expect(selections.at(-1)).toEqual(['main', 'Build', 'Plan']);
    const before = selections.length;
    await act(async () => {
      git.setLogMaxCount('/other', 100);
      terminal.appendToBuffer('/repo', 'tab-build', 'output', 1);
      sessions.upsertSession(nativeHostSession(nativeSnapshot('other')));
    });
    expect(selections).toHaveLength(before);
    expect(terminal.getBuffer('/repo', 'tab-build').chunks[0]?.data).toBe('output');

    await act(async () => {
      git.restoreStatus('/repo', null);
      terminal.removeDirectory('/repo');
      sessions.removeSessions(['one']);
    });
    expect(selections.at(-1)).toEqual([null, undefined, undefined]);
  } finally {
    await act(async () => root.unmount());
    useGitStore.setState(git);
    useTerminalStore.setState(terminal);
    useGlobalSessionsStore.setState(sessions);
    dom.restore();
  }
});
