import React from 'react';
import { CodeMirrorEditor } from '@/components/ui/CodeMirrorEditor';
import { SimpleMarkdownRenderer } from '@/components/chat/MarkdownRenderer';
import { ErrorBoundary } from '@/components/ui/ErrorBoundary';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import { buildCodeMirrorCommentWidgets, FilePreviewCommentMenu, normalizeLineRange, useInlineCommentController } from '@/components/comments';
import { getLanguageFromExtension } from '@/lib/toolHelpers';
import { useDeviceInfo } from '@/lib/device';
import { useThemeSystem } from '@/contexts/useThemeSystem';
import { createFlexokiCodeMirrorTheme } from '@/lib/codemirror/flexokiTheme';
import { codeHighlightExtension } from '@/lib/codemirror/codeHighlight';
import { getCodeTokenTheme } from '@/lib/shiki/appThemeRegistry';
import { languageByExtension } from '@/lib/codemirror/languageByExtension';
import { useUIStore } from '@/stores/useUIStore';
import { EditorView } from '@codemirror/view';
import { useI18n } from '@/lib/i18n';

type SelectedLineRange = {
  start: number;
  end: number;
};

type PlanEditorProps = {
  commentFileLabel: string;
  content: string;
  handleContentChange: (next: string) => void;
  heldForMove: boolean;
  loading: boolean;
  planFileLabel: string;
  previewContent: string;
  resolvedPath: string | null;
  viewMode: 'preview' | 'edit';
};

export function PlanEditor({
  commentFileLabel, content, handleContentChange, heldForMove, loading,
  planFileLabel, previewContent, resolvedPath, viewMode,
}: PlanEditorProps) {
  const { t } = useI18n();
  const { isMobile } = useDeviceInfo();
  const { currentTheme } = useThemeSystem();
  const [lineSelection, setLineSelection] = React.useState<SelectedLineRange | null>(null);
  const editorViewRef = React.useRef<EditorView | null>(null);
  const editorWrapperRef = React.useRef<HTMLDivElement | null>(null);
  const previewRef = React.useRef<HTMLDivElement | null>(null);

  const isSelectingRef = React.useRef(false);
  const selectionStartRef = React.useRef<number | null>(null);
  const [isDragging, setIsDragging] = React.useState(false);

  React.useEffect(() => {
    const handleGlobalMouseUp = () => {
      isSelectingRef.current = false;
      selectionStartRef.current = null;
      setIsDragging(false);
    };
    document.addEventListener('mouseup', handleGlobalMouseUp);
    return () => document.removeEventListener('mouseup', handleGlobalMouseUp);
  }, []);

  const extractSelectedCode = React.useCallback((text: string, range: SelectedLineRange): string => {
    const lines = text.split('\n');
    const startLine = Math.max(1, range.start);
    const endLine = Math.min(lines.length, range.end);
    if (startLine > endLine) return '';
    return lines.slice(startLine - 1, endLine).join('\n');
  }, []);

  const commentController = useInlineCommentController<SelectedLineRange>({
    source: 'plan',
    fileLabel: commentFileLabel,
    language: resolvedPath ? getLanguageFromExtension(resolvedPath) || 'markdown' : 'markdown',
    getCodeForRange: (range) => extractSelectedCode(content, normalizeLineRange(range)),
    toStoreRange: (range) => ({ startLine: range.start, endLine: range.end }),
    fromDraftRange: (draft) => ({ start: draft.startLine, end: draft.endLine }),
  });

  const {
    drafts: planFileDrafts,
    commentText,
    setCommentText,
    editingDraftId,
    setSelection: setCommentSelection,
    saveComment,
    cancel,
    reset,
    startEdit,
    deleteDraft,
  } = commentController;

  React.useEffect(() => {
    setLineSelection(null);
    reset();
  }, [content, reset]);

  React.useEffect(() => {
    setCommentSelection(lineSelection);
  }, [lineSelection, setCommentSelection]);

  const handleCancelComment = React.useCallback(() => {
    setLineSelection(null);
    cancel();
  }, [cancel]);

  const handleSaveComment = React.useCallback((textToSave: string, rangeOverride?: { start: number; end: number }): boolean => {
    if (rangeOverride) {
      setLineSelection(rangeOverride);
    }
    const saved = saveComment(textToSave, rangeOverride ?? lineSelection ?? undefined);
    if (saved) setLineSelection(null);
    return saved;
  }, [lineSelection, saveComment]);

  React.useEffect(() => {
    if (!lineSelection) return;

    const handleClickOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (
        target.closest('[data-comment-card="true"]') ||
        target.closest('[data-comment-input="true"]') ||
        target.closest('.oc-block-widget')
      ) {
        return;
      }

      if (target.closest('.cm-gutterElement')) return;
      if (target.closest('[data-sonner-toast]') || target.closest('[data-sonner-toaster]')) return;

      if (!commentText.trim()) {
        setLineSelection(null);
        cancel();
      }
    };

    const timeoutId = window.setTimeout(() => {
      document.addEventListener('click', handleClickOutside);
    }, 100);

    return () => {
      window.clearTimeout(timeoutId);
      document.removeEventListener('click', handleClickOutside);
    };
  }, [cancel, commentText, lineSelection]);

  const editorFontSize = useUIStore((state) => state.editorFontSize);

  const editorExtensions = React.useMemo(() => {
    // Shiki token colors only for code files; markdown keeps the lezer
    // highlighter (markdown-aware bold headings etc., and no Shiki view to match).
    const shikiLanguage = resolvedPath ? getLanguageFromExtension(resolvedPath) : null;
    const useShiki = Boolean(shikiLanguage) && shikiLanguage !== 'markdown';
    const extensions = [createFlexokiCodeMirrorTheme(currentTheme, useShiki ? { syntaxColors: false, fontSize: editorFontSize } : { fontSize: editorFontSize })];
    const language = languageByExtension(resolvedPath || 'plan.md');
    if (language) {
      extensions.push(language);
    }
    if (useShiki && shikiLanguage) {
      extensions.push(codeHighlightExtension({
        language: shikiLanguage,
        theme: getCodeTokenTheme(currentTheme).zed,
      }));
    }
    extensions.push(EditorView.lineWrapping);
    return extensions;
  }, [currentTheme, resolvedPath, editorFontSize]);

  const blockWidgets = React.useMemo(() => {
    return buildCodeMirrorCommentWidgets({
      drafts: planFileDrafts,
      editingDraftId,
      commentText,
      onTextChange: setCommentText,
      selection: lineSelection,
      isDragging,
      fileLabel: planFileLabel,
      newWidgetId: 'plan-new-comment-input',
      mapDraftToRange: (draft) => ({ start: draft.startLine, end: draft.endLine }),
      onSave: handleSaveComment,
      onCancel: handleCancelComment,
      onEdit: (draft) => {
        startEdit(draft);
        setLineSelection({ start: draft.startLine, end: draft.endLine });
      },
      onDelete: deleteDraft,
    });
  }, [commentText, deleteDraft, editingDraftId, handleCancelComment, handleSaveComment, isDragging, lineSelection, planFileDrafts, planFileLabel, setCommentText, startEdit]);

  return (
    <div className="flex-1 min-h-0 min-w-0 relative">
      <ScrollableOverlay outerClassName="h-full min-w-0" className="h-full min-w-0">
        {loading ? (
          <div className="p-3 text-muted-foreground">{t('planView.state.loading')}</div>
        ) : (
          <div className="relative h-full">
            <div className="h-full">
              {viewMode === 'preview' ? (
                <div className="h-full overflow-auto p-3" ref={previewRef}>
                  {/* Same comment-on-selection as a markdown file preview. */}
                  <FilePreviewCommentMenu
                    containerRef={previewRef}
                    filePath={commentFileLabel}
                    fileContent={content}
                  />
                  <ErrorBoundary
                    fallback={
                      <div className="rounded-md border border-destructive/20 bg-destructive/10 px-3 py-2">
                        <div className="mb-1 font-medium text-destructive">{t('planView.error.previewUnavailable')}</div>
                        <div className="text-sm text-muted-foreground">
                          {t('planView.error.switchToEditMode')}
                        </div>
                      </div>
                    }
                  >
                    <SimpleMarkdownRenderer content={previewContent} className="typography-markdown-body" enableFileReferences={false} hostsDiagramPreview />
                  </ErrorBoundary>
                </div>
              ) : (
                <div className="relative h-full" ref={editorWrapperRef}>
                  <CodeMirrorEditor
                    value={content}
                    onChange={handleContentChange}
                    readOnly={heldForMove}
                    className="h-full"
                    extensions={editorExtensions}
                    onViewReady={(view) => { editorViewRef.current = view; }}
                    onViewDestroy={() => { editorViewRef.current = null; }}
                    blockWidgets={blockWidgets}
                    highlightLines={lineSelection
                      ? {
                        start: Math.min(lineSelection.start, lineSelection.end),
                        end: Math.max(lineSelection.start, lineSelection.end),
                      }
                      : undefined}
                    lineNumbersConfig={{
                      domEventHandlers: {
                        mousedown: (view, line, event) => {
                          if (!(event instanceof MouseEvent)) return false;
                          if (event.button !== 0) return false;
                          event.preventDefault();
                          const lineNumber = view.state.doc.lineAt(line.from).number;

                          if (
                            lineSelection &&
                            !event.shiftKey &&
                            Math.min(lineSelection.start, lineSelection.end) === lineNumber &&
                            Math.max(lineSelection.start, lineSelection.end) === lineNumber
                          ) {
                            setLineSelection(null);
                            cancel();
                            isSelectingRef.current = false;
                            selectionStartRef.current = null;
                            setIsDragging(false);
                            return true;
                          }

                          if (isMobile && lineSelection && !event.shiftKey) {
                            const start = Math.min(lineSelection.start, lineSelection.end, lineNumber);
                            const end = Math.max(lineSelection.start, lineSelection.end, lineNumber);
                            setLineSelection({ start, end });
                            isSelectingRef.current = false;
                            selectionStartRef.current = null;
                            setIsDragging(false);
                            return true;
                          }

                          isSelectingRef.current = true;
                          selectionStartRef.current = lineNumber;
                          setIsDragging(true);

                          if (lineSelection && event.shiftKey) {
                            const start = Math.min(lineSelection.start, lineNumber);
                            const end = Math.max(lineSelection.end, lineNumber);
                            setLineSelection({ start, end });
                          } else {
                            setLineSelection({ start: lineNumber, end: lineNumber });
                          }

                          return true;
                        },
                        mouseover: (view, line, event) => {
                          if (!(event instanceof MouseEvent)) return false;
                          if (event.buttons !== 1) return false;
                          if (!isSelectingRef.current || selectionStartRef.current === null) return false;
                          const lineNumber = view.state.doc.lineAt(line.from).number;
                          const start = Math.min(selectionStartRef.current, lineNumber);
                          const end = Math.max(selectionStartRef.current, lineNumber);
                          setLineSelection({ start, end });
                          setIsDragging(true);
                          return false;
                        },
                        mouseup: () => {
                          isSelectingRef.current = false;
                          selectionStartRef.current = null;
                          setIsDragging(false);
                          return false;
                        },
                      },
                    }}
                  />
                </div>
              )}
            </div>
          </div>
        )}
      </ScrollableOverlay>
    </div>
  );
}
