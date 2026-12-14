import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { IntegrateCommitsDialog } from './IntegrateCommitsDialog';
import { StashDialog } from './StashDialog';
import { BranchIntegrationSection } from './BranchIntegrationSection';
import { useI18n } from '@/lib/i18n';
import type { GitViewRepository } from './useGitViewRepository';
import type { GitViewBranches } from './useGitViewBranches';
import type { useGitBranchIntegration } from './useGitBranchIntegration';

interface GitBranchDialogsProps {
 view: GitViewRepository;
 branches: GitViewBranches;
 integration: ReturnType<typeof useGitBranchIntegration>;
 disabled: boolean;
}

export function GitBranchDialogs({ view, branches, integration, disabled }: GitBranchDialogsProps) {
 const { t } = useI18n();
 const { gitDirectory, currentDirectory, status, repository: { isCurrent }, refreshHistory } = view;
 const {
  localBranches, branchIntegrationRemoteBranches, updateTargetBranch, defaultTargetBranch, canShowBranchWorkflows,
  isUpdateBranchDialogOpen, setIsUpdateBranchDialogOpen, isIntegrateCommitsDialogOpen, setIsIntegrateCommitsDialogOpen,
  integrateCommitsProps, integrateConflicts, integrateRefreshKey,
 } = branches;
 const {
  branchOperation, operationLogs, handleOperationComplete, handleMerge, handleRebase,
  stashRetry, setStashRetry, handleStashAndRetry,
 } = integration;
 return (
  <>
   <Dialog
    open={isUpdateBranchDialogOpen}
    onOpenChange={(open) => {
     // Keep the dialog up while a merge/rebase is running so the
     // operation log stays visible until it completes or fails.
     if (!open && branchOperation !== null) {
      return;
     }
     setIsUpdateBranchDialogOpen(open);
    }}
   >
    <DialogContent className="max-w-2xl min-h-[26rem]">
     <DialogHeader>
      <DialogTitle>{t('gitView.branch.updateTitle')}</DialogTitle>
      <DialogDescription>
       {t('gitView.branch.updateDescriptionPrefix')}{' '}
       <span className="font-mono text-foreground">{status?.current ?? ''}</span>.
      </DialogDescription>
     </DialogHeader>
     {canShowBranchWorkflows ? (
      <BranchIntegrationSection
       mode="bare"
       currentBranch={status?.current}
       localBranches={localBranches}
       remoteBranches={branchIntegrationRemoteBranches}
       defaultTargetBranch={updateTargetBranch}
       onMerge={handleMerge}
       onRebase={handleRebase}
       disabled={disabled}
       isOperating={branchOperation !== null}
       operationLogs={operationLogs}
       onOperationComplete={handleOperationComplete}
      />
     ) : (
      <p className="typography-meta text-muted-foreground">{t('gitView.branch.actionsUnavailable')}</p>
     )}
    </DialogContent>
   </Dialog>

   {gitDirectory ? (
    <IntegrateCommitsDialog
     open={isIntegrateCommitsDialogOpen}
     onOpenChange={setIsIntegrateCommitsDialogOpen}
     directory={gitDirectory}
     promptDirectory={currentDirectory ?? undefined}
     source={integrateCommitsProps}
     conflicts={integrateConflicts.conflicts}
     onReloadConflicts={integrateConflicts.reload}
     localBranches={localBranches}
     defaultTargetBranch={defaultTargetBranch}
     refreshKey={integrateRefreshKey}
     onRefresh={refreshHistory}
    />
   ) : null}

   {stashRetry?.isCurrent === isCurrent && (
    <StashDialog
     open
     onOpenChange={(open) => { if (!open) setStashRetry((current) => current === stashRetry ? null : current); }}
     operation={stashRetry.operation}
     targetBranch={stashRetry.label}
     onConfirm={handleStashAndRetry}
    />
   )}
  </>
 );
}
