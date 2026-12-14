import React from 'react';
import { useConfigStore } from '@/stores/useConfigStore';
import { useGitmojiList } from '@/hooks/useGitmojiList';
import { readGitViewSnapshot, rememberGitViewSnapshot } from '@/components/views/gitViewSnapshots';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { toast } from '@/components/ui';
import { generateCommitMessage as generateSessionCommitMessage } from '@/lib/gitApi';
import { useCommitSettings } from '@/lib/gitCommitSettings';
import { useI18n } from '@/lib/i18n';
import type { GitStatus } from '@/lib/api/types';

type GitmojiEntry = {
 emoji: string;
 code: string;
 description: string;
};

const GITMOJI_CODES = new Map(Object.entries({
 'feat': ':sparkles:',
 'feature': ':sparkles:',
 'fix': ':bug:',
 'bug': ':bug:',
 'hotfix': ':ambulance:',
 'docs': ':memo:',
 'documentation': ':memo:',
 'style': ':lipstick:',
 'refactor': ':recycle:',
 'perf': ':zap:',
 'performance': ':zap:',
 'test': ':white_check_mark:',
 'tests': ':white_check_mark:',
 'build': ':construction_worker:',
 'ci': ':green_heart:',
 'chore': ':wrench:',
 'revert': ':rewind:',
 'wip': ':construction:',
 'security': ':lock:',
 'release': ':bookmark:',
 'merge': ':twisted_rightwards_arrows:',
 'mv': ':truck:',
 'move': ':truck:',
 'rename': ':truck:',
 'remove': ':fire:',
 'delete': ':fire:',
 'add': ':sparkles:',
 'create': ':sparkles:',
 'implement': ':sparkles:',
 'update': ':recycle:',
 'improve': ':zap:',
 'optimize': ':zap:',
 'upgrade': ':arrow_up:',
 'downgrade': ':arrow_down:',
 'deploy': ':rocket:',
 'init': ':tada:',
 'initial': ':tada:',
}));

const matchGitmojiFromSubject = (subject: string, gitmojis: GitmojiEntry[]): GitmojiEntry | null => {
 const lowerSubject = subject.toLowerCase();

 const conventionalType = lowerSubject.match(/^([a-z]+)(?:\(.*\))?!?:/)?.[1];
 const code = (conventionalType && GITMOJI_CODES.get(conventionalType)) ?? GITMOJI_CODES.get(lowerSubject.split(' ')[0]);
 return code ? gitmojis.find((entry) => entry.code === code) ?? null : null;
};

export function useGitCommitDraft(
 gitDirectory: string | null,
 stagedChangeEntries: GitStatus['files'],
) {
 const { t } = useI18n();

 const snapshotKey = gitDirectory ? JSON.stringify([getRuntimeKey(), gitDirectory]) : null;
 const initialSnapshot = React.useMemo(() => snapshotKey ? readGitViewSnapshot(snapshotKey) : null, [snapshotKey]);

 const settingsGitmojiEnabled = useConfigStore((state) => state.settingsGitmojiEnabled);
 const { settings: commitSettings } = useCommitSettings();

 const { gitmojis: gitmojiEmojis } = useGitmojiList(settingsGitmojiEnabled);

 const [commitMessage, setCommitMessage] = React.useState(
  initialSnapshot?.commitMessage ?? ''
 );

 const [isGeneratingMessage, setIsGeneratingMessage] = React.useState(false);
 const [generatedHighlights, setGeneratedHighlights] = React.useState<string[]>(
  initialSnapshot?.generatedHighlights ?? []
 );

 const [isGitmojiPickerOpen, setIsGitmojiPickerOpen] = React.useState(false);
 const [gitmojiSearch, setGitmojiSearch] = React.useState('');

 // Restore the per-repository draft when the effective repository changes
 // (e.g. the user picks a different nested repository from the picker),
 // mirroring the fresh-mount behavior of a directory switch.
 React.useEffect(() => {
  if (!gitDirectory) return;
  const snapshot = snapshotKey ? readGitViewSnapshot(snapshotKey) : null;
  setCommitMessage(snapshot?.commitMessage ?? '');
  setGeneratedHighlights(snapshot?.generatedHighlights ?? []);
 }, [gitDirectory, snapshotKey]);

 React.useEffect(() => {
  if (!gitDirectory) return;
  if (!snapshotKey) return;
  rememberGitViewSnapshot(snapshotKey, {
   directory: gitDirectory,
   commitMessage,
   generatedHighlights,
  });
 }, [commitMessage, gitDirectory, generatedHighlights, snapshotKey]);

 const decorateSubject = React.useCallback((subject: string) => {
  if (!subject || !settingsGitmojiEnabled) return subject;
  const match = matchGitmojiFromSubject(subject, gitmojiEmojis);
  if (!match || subject.startsWith(match.code) || subject.startsWith(match.emoji)) return subject;
  return `${match.code} ${subject}`;
 }, [settingsGitmojiEnabled, gitmojiEmojis]);

 const handleGenerateCommitMessage = React.useCallback(async () => {
  if (!gitDirectory || !commitSettings.generateCommitMessages) return;
  const selectedFilePaths = stagedChangeEntries.map((file) => file.path).sort();
  if (selectedFilePaths.length === 0) {
   toast.error(t('gitView.toast.stageFileToDescribe'));
   return;
  }
  setIsGeneratingMessage(true);
  try {
   const { message } = await generateSessionCommitMessage(gitDirectory, selectedFilePaths, {
    reasoning: commitSettings.commitMessageReasoning,
   });
   const subject = message.subject?.trim() ?? '';
   const highlights = Array.isArray(message.highlights) ? message.highlights : [];   if (subject) setCommitMessage(decorateSubject(subject));
   setGeneratedHighlights(highlights);

  } catch (error) {
   const message =
    error instanceof Error ? error.message : t('gitView.toast.generateCommitMessageFailed');
   toast.error(message);
  } finally {
   setIsGeneratingMessage(false);
  }
 }, [gitDirectory, stagedChangeEntries, decorateSubject, commitSettings, t]);

 const handleSelectGitmoji = React.useCallback((emoji: string, code: string) => {
  const token = code || emoji;
  setCommitMessage((current) => {
   const trimmed = current.trimStart();
   if (trimmed.startsWith(emoji) || (code && trimmed.startsWith(code))) {
    return current;
   }
   const prefix = token.endsWith(' ') ? token : `${token} `;
   return `${prefix}${current}`.trimStart();
  });
  setGitmojiSearch('');
  setIsGitmojiPickerOpen(false);
 }, []);

 return {
  commitMessage, setCommitMessage, generatedHighlights, setGeneratedHighlights, isGeneratingMessage, commitSettings,
  handleGenerateCommitMessage, settingsGitmojiEnabled, decorateSubject, gitmojiEmojis, gitmojiSearch, setGitmojiSearch,
  isGitmojiPickerOpen, setIsGitmojiPickerOpen, handleSelectGitmoji,
 };
}

export type GitCommitDraft = ReturnType<typeof useGitCommitDraft>;
