import { beforeEach, describe, expect, test } from 'bun:test';

import { normalizePath } from '@/components/views/files/view/fileViewPaths';
import { normalizeContextPanelDirectoryKey } from './contextTabs';
import { useUIStore } from '../useUIStore';

beforeEach(() => {
  useUIStore.setState({ contextPanelByDirectory: {} });
});

describe('context panel directory keys at filesystem roots', () => {
  test('preserves the Unix root so the tree lookup finds tabs opened there', () => {
    expect(normalizeContextPanelDirectoryKey('/')).toBe('/');
    useUIStore.getState().openContextFile('/', '/etc/hosts');
    const treeKey = normalizeContextPanelDirectoryKey(normalizePath('/'));
    const tabs = useUIStore.getState().contextPanelByDirectory[treeKey]?.tabs ?? [];
    expect(tabs.map((tab) => tab.targetPath)).toEqual(['/etc/hosts']);
  });

  test('preserves a Windows drive root so the tree lookup finds tabs opened there', () => {
    expect(normalizeContextPanelDirectoryKey('C:/')).toBe('C:/');
    expect(normalizeContextPanelDirectoryKey('C://')).toBe('C:/');
    useUIStore.getState().openContextFile('C:/', 'C:/Users/person/a.ts');
    const treeKey = normalizeContextPanelDirectoryKey(normalizePath('C:/'));
    const tabs = useUIStore.getState().contextPanelByDirectory[treeKey]?.tabs ?? [];
    expect(tabs.map((tab) => tab.targetPath)).toEqual(['C:/Users/person/a.ts']);
  });

  test('the tree root key and the panel directory key agree at both roots', () => {
    for (const root of ['/', 'C:/']) {
      expect(normalizePath(root)).toBe(root);
      expect(normalizeContextPanelDirectoryKey(normalizePath(root))).toBe(normalizePath(root));
    }
  });
});
