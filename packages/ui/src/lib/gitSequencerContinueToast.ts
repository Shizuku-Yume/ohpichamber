import { toast } from '@/components/ui';
import type { HostGitSequencerResult } from '@ohpichamber/agent-contract';
import type { I18nKey, I18nParams } from '@/lib/i18n';

type Translate = (key: I18nKey, params?: I18nParams) => string;

type SequencerContinueOutcome =
  | { readonly conflicted: true; readonly conflictFiles: string[] }
  | { readonly conflicted: false };

export const reportSequencerContinueResult = (
  result: HostGitSequencerResult,
  operation: 'merge' | 'rebase',
  t: Translate,
): SequencerContinueOutcome => {
  if (result.conflict) {
    toast.error(t(operation === 'merge' ? 'gitView.toast.mergeConflictsDetected' : 'gitView.toast.rebaseConflictsDetected'));
    return { conflicted: true, conflictFiles: result.conflictFiles ?? [] };
  }
  if (operation === 'rebase' && result.parentRecordUnreadable) {
    toast.warning(t('gitView.toast.rebaseParentRecordUnreadable'));
  } else {
    toast.success(t(operation === 'merge' ? 'gitView.toast.mergeCompleted' : 'gitView.toast.rebaseStepCompleted'));
  }
  return { conflicted: false };
};
