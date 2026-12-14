import { useScrollToLineTarget } from '@/lib/timing/useScrollToLineTarget';
import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { WhitespaceToggleIcon } from '@/components/views/WhitespaceToggleIcon';
import { Button } from '@/components/ui/button';
import { ScrollShadow } from '@/components/ui/ScrollShadow';
import { PierreDiffViewer, type ContextExpansionRequest, type PierreDiffViewerHandle } from '@/components/views/PierreDiffViewer';
import { useUIStore } from '@/stores/useUIStore';
import { type FileDiffMetadata } from '@pierre/diffs';
import type { GitSubmoduleState } from '@/lib/api/types';
import { SubmoduleDiffSummary } from '@/components/views/SubmoduleDiffSummary';
import { useI18n } from '@/lib/i18n';
import { getLanguageFromExtension, isImageFile } from '@/lib/toolHelpers';
import { MobileChangesState } from './MobileChangesState';

export interface MobileDiffData {
 original: string;
 modified: string;
 isBinary?: boolean;
 fileDiff?: FileDiffMetadata;
 submodule?: GitSubmoduleState | null;
}

export const MobileDiffDetail: React.FC<{
 path: string;
 previousPath?: string;
 subtitle?: string;
 diff: MobileDiffData | null;
 staged?: boolean;
 fileExists: boolean;
 unavailableReason?: 'nested_repository' | 'untracked_directory' | null;
 notice?: string | null;
 error: string | null;
 onBack: () => void;
 onRetry: () => void;
 onExpandContextRequest?: (request: ContextExpansionRequest) => void;
 pendingContextExpansion?: ContextExpansionRequest | null;
 contextLoading?: boolean;
 targetLine?: { line: number; side: 'additions' | 'deletions'; nonce: number } | null;
 onTargetReached?: () => void;
}> = ({ path, previousPath, subtitle, diff, staged = false, fileExists, unavailableReason = null, notice = null, error, onBack, onRetry, onExpandContextRequest, pendingContextExpansion, contextLoading, targetLine = null, onTargetReached }) => {
 const { t } = useI18n();
 const separator = path.lastIndexOf('/');
 const filename = path.slice(separator + 1) || path;
 const directory = separator < 0 ? '' : path.slice(0, separator);
 const location = previousPath ? `${previousPath} → ${directory || '.'}` : directory;
 const renameOnly = diff && previousPath && !diff.isBinary && !diff.submodule
  && (diff.fileDiff ? diff.fileDiff.hunks.length === 0 : diff.original === diff.modified);
 const language = React.useMemo(() => getLanguageFromExtension(path) || 'text', [path]);
 const hideWhitespace = useUIStore((state) => state.diffHideWhitespace);
 const setHideWhitespace = useUIStore((state) => state.setDiffHideWhitespace);
 const whitespaceState = hideWhitespace ? t('diffView.whitespace.hidden') : t('diffView.whitespace.shown');
 const viewerRef = React.useRef<PierreDiffViewerHandle | null>(null);
 useScrollToLineTarget({ viewerRef, target: targetLine, revision: diff, onReached: onTargetReached });

 return (
  <div className="flex h-full flex-col overflow-hidden bg-background text-foreground">
   <header className="flex h-[var(--oc-header-height,56px)] shrink-0 items-center gap-3 border-b border-border/70 px-3 text-foreground">
    <Button
     variant="ghost"
     size="icon"
     className="size-9 rounded-lg text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
     aria-label={t('header.actions.backAria')}
     onClick={onBack}
    >
     <Icon name="arrow-left" className="size-5" />
    </Button>
    <div className="min-w-0 flex-1 px-2">
     <h2 className="truncate typography-ui-header text-foreground" title={path}>{filename}</h2>
     {location && <p className="truncate typography-meta text-muted-foreground">{location}</p>}
     {subtitle && <p className="truncate typography-meta text-muted-foreground">{subtitle}</p>}
    </div>
    <Button
     variant="chip"
     size="icon"
     className="size-9 rounded-lg text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
     aria-label={t('diffView.actions.hideWhitespace')}
     aria-pressed={hideWhitespace}
     title={whitespaceState}
     onClick={() => setHideWhitespace(!hideWhitespace)}
    >
     <WhitespaceToggleIcon hidden={hideWhitespace} className="size-5" />
    </Button>
   </header>
   <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
    {notice ? (
     <div role="status" className="mx-3 mt-2 shrink-0 rounded-md border border-border/60 bg-muted/30 px-3 py-2 typography-micro text-muted-foreground">
      {notice}
     </div>
    ) : null}
    <div className="min-h-0 flex-1 overflow-hidden">
     {!fileExists ? (
      <MobileChangesState icon message={t('mobile.changes.diffDetail.missingTitle')} description={t('mobile.changes.diffDetail.missingDescription')} />
     ) : unavailableReason === 'nested_repository' ? (
      <MobileChangesState icon message={t('diffView.unavailable.nestedRepositoryTitle')} description={t('diffView.unavailable.nestedRepositoryDescription')} />
     ) : unavailableReason === 'untracked_directory' ? (
      <MobileChangesState icon message={t('diffView.unavailable.untrackedDirectoryTitle')} description={t('diffView.unavailable.untrackedDirectoryDescription')} />
     ) : error ? (
      <div className="flex h-full items-center justify-center px-6 text-center">
       <div className="flex max-w-sm flex-col items-center gap-3">
        <p className="typography-ui-label font-semibold text-foreground">{t('mobile.changes.diffDetail.loadFailed')}</p>
        <p className="typography-meta text-muted-foreground">{error}</p>
        <Button type="button" size="sm" variant="outline" onClick={onRetry}>{t('diffView.actions.retry')}</Button>
       </div>
      </div>
     ) : !diff ? (
      <MobileChangesState loading message={t('diffView.state.loadingDiff')} />
     ) : diff.submodule ? (
      <div className="p-3"><SubmoduleDiffSummary state={diff.submodule} staged={staged} /></div>
     ) : diff.isBinary ? (
      <MobileChangesState icon message={t('diffView.binary.unavailable')} />
     ) : renameOnly ? (
      <div className="px-4 py-3 typography-meta text-muted-foreground">
       {t('diffView.change.renamedFrom', { from: previousPath ?? '' })}
      </div>
     ) : isImageFile(path) && !diff.fileDiff ? (
      <MobileChangesState icon message={t('mobile.changes.diffDetail.imageUnavailable')} />
     ) : (
      <ScrollShadow
       className="h-full overflow-y-auto overflow-x-hidden p-3"
       data-diff-virtual-root
       data-diff-virtual-content
      >
       <PierreDiffViewer
        ref={viewerRef}
        original={diff.original}
        modified={diff.modified}
        fileDiff={diff.fileDiff}
        language={language}
        fileName={path}
        renderSideBySide={false}
        wrapLines={true}
        hideWhitespace={hideWhitespace}
        layout="inline"
        onExpandContextRequest={onExpandContextRequest}
        pendingContextExpansion={pendingContextExpansion}
        contextLoading={contextLoading}
       />
      </ScrollShadow>
     )}
    </div>
   </div>
  </div>
 );
};
