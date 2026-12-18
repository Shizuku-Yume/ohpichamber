import { beforeEach, expect, test } from 'bun:test';
import { useFilesViewTabsStore } from '@/stores/useFilesViewTabsStore';
import { renderFileContent } from './renderFileContent';
import type { PendingPathMove } from './useFileDocument';

const root = '/repo';
const json = '/repo/data.json';
const md = '/repo/notes.md';
const loading = <span>Loading</span>;

function view(loadedPath: string, text: string, move: PendingPathMove | null = null) {
  const path = useFilesViewTabsStore.getState().byRoot[root]?.selectedPath;
  const selectedFile = path ? { type: 'file' as const, path, name: path.slice(path.lastIndexOf('/') + 1) } : null;
  return renderFileContent({
    tabs: { selectedFile }, draft: { draftContent: text },
    fileDocument: { loadedFilePath: loadedPath, editorDocumentPath: loadedPath, fileContent: text,
      fileError: null, fileLoading: false, pendingPathMoveRef: { current: move } },
    artifacts: { artifactPreview: null, fileLoadingState: loading, renderFileErrorState: () => <span>Error</span> },
    diagram: { diagramEditorRef: { current: null }, drawioRemountNonce: 0 },
    fileAssets: { htmlPreviewUnreachable: false, isPdfAssetAuthLoading: false },
    fileKinds: { isDrawio: false, isHtml: false, isJson: path === json, isMarkdown: path?.endsWith('.md') ?? false, canUseShikiFileView: false },
    filePreviewModes: { diagramEditorXml: '', getMdViewMode: () => 'preview', handleDiagramChange: () => {} },
    filePreviewRendering: { renderShikiFileView: () => <span /> },
    viewModes: { drawioViewMode: 'edit', htmlViewMode: 'edit', jsonViewMode: 'text', textViewMode: 'edit' },
    markdownContent: () => text, sourceEditor: () => text, htmlContent: () => null, htmlUnavailableContent: () => null, t: (key) => key,
  });
}

beforeEach(() => { useFilesViewTabsStore.setState({ byRoot: {} }); });

test('switching or closing a large JSON tab never renders its text as Markdown', () => {
  const tabs = useFilesViewTabsStore.getState();
  tabs.addOpenPath(root, json);
  tabs.addOpenPath(root, md);
  const oldText = JSON.stringify('x'.repeat(2 * 1024 * 1024));
  tabs.setSelectedPath(root, md);
  expect(view(json, oldText) === loading).toBe(true);
  tabs.setSelectedPath(root, json);
  tabs.removeOpenPath(root, json);
  expect(view(json, oldText) === loading).toBe(true);
  expect(view(md, '# Notes')).toBe('# Notes');
});

test('a rename keeps its document visible while the loaded path catches up', () => {
  const tabs = useFilesViewTabsStore.getState();
  tabs.addOpenPath(root, md);
  const renamed = '/repo/renamed.md';
  const move = { from: md, to: renamed };
  tabs.movePaths(root, md, renamed);
  expect(useFilesViewTabsStore.getState().byRoot[root]?.selectedPath).toBe(renamed);
  expect(view(md, '# Draft', move)).toBe('# Draft');
  expect(view(renamed, '# Draft')).toBe('# Draft');
});
