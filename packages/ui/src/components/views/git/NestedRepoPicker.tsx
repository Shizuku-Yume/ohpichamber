import React from 'react';

import { Icon } from '@/components/icon/Icon';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from '@/components/ui/select';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Button } from '@/components/ui/button';
import { useRepositoryStatusRead } from '@/stores/gitStoreNestedRepos';
import { getRelativeFilePath, normalizeFilePath } from '@/lib/path-utils';
import { useGitStatus, useGitStore, useIsGitRepo, useGitLoadingStatus, useGitRepoUnreadable } from '@/stores/useGitStore';
import { getDeferredSafeStorage } from '@/stores/utils/safeStorage';
import { isStagedStatusFile, isWorkingStatusFile } from '../diffView/diffData';
import { useI18n } from '@/lib/i18n';

const repositoryLabel = (directory: string, root?: string) => {
  const relative = getRelativeFilePath(directory, root);
  return relative === '.' ? normalizeFilePath(directory).split('/').pop() || directory : relative;
};

type NestedRepoPickerProps = {
  repositories: string[];
  selectedRepository: string | null;
  onSelectRepository: (repository: string) => void;
  repositoryRoot?: string;
};

export const NestedRepoPicker: React.FC<NestedRepoPickerProps> = ({
  repositories,
  selectedRepository,
  onSelectRepository,
  repositoryRoot,
}) => {
  const { t } = useI18n();

  return (
    <Select
      value={selectedRepository ?? undefined}
      onValueChange={(value) => {
        if (value) {
          onSelectRepository(value);
        }
      }}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <SelectTrigger
            className="max-w-[13rem] gap-1.5 px-2 py-1"
            aria-label={t('gitView.empty.selectRepositoryPlaceholder')}
          >
            <Icon name="folder-3" className="size-4 text-muted-foreground" />
            <span className="grid min-w-0 grid-cols-[minmax(0,max-content)]">
              <span className="truncate font-medium text-start">
                {selectedRepository ? repositoryLabel(selectedRepository, repositoryRoot) : t('gitView.empty.selectRepositoryPlaceholder')}
              </span>
            </span>
          </SelectTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom" sideOffset={6}>{t('contextTooltips.git.switchRepository')}</TooltipContent>
      </Tooltip>
      <SelectContent align="start">
        {repositories.map((repository) => (
          <SelectItem key={repository} value={repository}>
            <span className="truncate">{repositoryLabel(repository, repositoryRoot)}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
};

type RepositoryChangesProps = {
  root: string;
  repositories: string[] | null;
  selected: string | null;
  visible: boolean;
  failed: boolean;
  onRetry: () => void;
  onSelect: (directory: string, file?: { path: string; staged: boolean }) => void;
};

function useRepositoryRow(directory: string, selected: string | null, visible: boolean) {
  const status = useGitStatus(directory);
  const loading = useGitLoadingStatus(directory);
  const isRepo = useIsGitRepo(directory);
  const unreadable = useGitRepoUnreadable(directory);
  const active = selected === directory;
  const recheck = useGitStore((state) => state.recheckRepository);
  const fetchStatus = useGitStore((state) => state.fetchStatus);
  const { failed, retry } = useRepositoryStatusRead(directory, visible && !active, fetchStatus, recheck);
  const unavailable = failed || unreadable !== null || isRepo === false;
  return { active, loading, unavailable, status, retry };
}

function RepositoryRow({ directory, root, selected, visible, onSelect }: Pick<RepositoryChangesProps, 'root' | 'selected' | 'visible' | 'onSelect'> & { directory: string }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = React.useState(false);
  const { active, loading, unavailable, status, retry } = useRepositoryRow(directory, selected, visible);
  const label = repositoryLabel(directory, root);
  return (
    <div data-repository={directory}>
      <div className="flex min-w-0 items-center gap-1">
        <Button type="button" variant="ghost" size="xs" className="min-w-0 flex-1 justify-start"
          aria-current={active ? 'true' : undefined} disabled={unavailable || !status} onClick={() => onSelect(directory)}>
          <Icon name={active ? 'check' : 'folder-3'} className="size-3.5 shrink-0" />
          <span dir="auto" className="truncate">{label}</span>
          {status?.current && <span dir="auto" className="truncate text-muted-foreground">{status.current}</span>}
        </Button>
        {unavailable ? (
          <Button variant="ghost" size="xs" disabled={loading} onClick={() => void retry()}>
            {t('gitView.empty.repositoryUnreadable')} · {t('gitView.empty.retryDiscovery')}
          </Button>
        ) : !status ? <span className="typography-micro">{t('gitView.loading.checkingRepository')}</span>
          : status.files.length > 0 ? (
            <Button variant="ghost" size="xs" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}
              aria-label={t(expanded ? 'gitView.changes.collapseDirectoryAria' : 'gitView.changes.expandDirectoryAria', { path: label })}>
              {status.files.length}
              <Icon name={expanded ? 'arrow-down-s' : 'arrow-right-s'} className="size-3.5" />
            </Button>
          ) : <span className="typography-micro text-muted-foreground">{t('gitView.empty.cleanTitle')}</span>}
      </div>
      {expanded && status && !unavailable && [true, false].map((staged) => {
        const files = status.files.filter(staged ? isStagedStatusFile : isWorkingStatusFile);
        if (!files.length) return null;
        return (
          <div key={staged ? 'index' : 'working'} className="ms-4 border-s border-edge-muted ps-2">
            <div className="typography-micro text-muted-foreground">{t(staged ? 'gitView.changes.stagedTitle' : 'gitView.changes.title')}</div>
            {files.map(({ path }) => (
              <Button key={path} type="button" size="xs" variant="ghost" className="flex w-full justify-start"
                onClick={() => onSelect(directory, { path, staged })}>
                <span dir="auto" className="truncate">{path}</span>
              </Button>
            ))}
          </div>
        );
      })}
    </div>
  );
}

const SHOW_REPOSITORIES_KEY = 'oc.git.showAllRepositories.v1';

export function RepositoryChanges({ root, repositories, selected, visible, failed, onRetry, onSelect }: RepositoryChangesProps) {
  const { t } = useI18n();
  const [showAll, setShowAll] = React.useState(() => getDeferredSafeStorage().getItem(SHOW_REPOSITORIES_KEY) !== 'false');
  const toggleAll = () => {
    getDeferredSafeStorage().setItem(SHOW_REPOSITORIES_KEY, String(!showAll));
    setShowAll(!showAll);
  };
  if (!failed && !repositories?.length) return null;
  return (
    <section className="max-h-48 shrink-0 overflow-y-auto border-b border-edge-muted px-3 py-1">
      {failed && (
        <div role="status" className="flex items-center justify-between gap-2 text-muted-foreground typography-meta">
          {t('gitView.empty.discoverFailed')}
          <Button type="button" variant="outline" size="xs" onClick={onRetry}>{t('gitView.empty.retryDiscovery')}</Button>
        </div>
      )}
      {repositories?.length ? <>
        <Button type="button" variant="ghost" size="xs" aria-expanded={showAll} onClick={toggleAll}>
          <Icon name={showAll ? 'arrow-down-s' : 'arrow-right-s'} className="size-3.5" />
          {t('gitView.header.repositoryViews')} · {repositories.length}
        </Button>
        {showAll && repositories.map((directory) => (
          <RepositoryRow key={directory} directory={directory} root={root} selected={selected} visible={visible} onSelect={onSelect} />
        ))}
      </> : null}
    </section>
  );
}
