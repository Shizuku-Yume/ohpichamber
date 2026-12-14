import { isCompleteIdentity } from '@/lib/api/git-identity';
import React from 'react';
import { useIsContributorWorktree } from '@/hooks/useIsContributorWorktree';
import { toast } from '@/components/ui';
import { useGitIdentitiesStore } from '@/stores/useGitIdentitiesStore';
import { applyIdentityToRepository, identityApplicability, type IdentityApplicability } from '@/lib/source-control/applyIdentity';
import {
  repositoryRemoteTraits,
  selectableIdentities,
  identityDisplayName,
  identityAccountConnected,
  activeIdentityFor,
} from '@/lib/source-control/identity';
import { useConnectedAccountIds, useSourceControlAuthStore } from '@/stores/useSourceControlAuthStore';
import type { GitIdentityProfile } from '@/lib/api/types';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { useRepositoryBinding } from '@/lib/source-control/repository-binding';
import { hasConfigChangedGrant } from '@/lib/source-control/types';
import type { useNestedGitDirectory } from '@/hooks/useNestedGitDirectory';
import { usePullRequestSelectionStore } from '@/stores/usePullRequestSelectionStore';
import { useI18n } from '@/lib/i18n';
import { useGitStore, useGitIdentity, useGitStatus, useGitBranches, useIsGitRepo, useGitLoadingStatus } from '@/stores/useGitStore';

export function useMobileChangesRepository(rootDirectory: string, repository: ReturnType<typeof useNestedGitDirectory>) {
 const { t } = useI18n();
 const { git, sourceControl } = useRuntimeAPIs();
 // When the root is not itself a repository, changes come from the resolved
 // nested repository instead.
 const { gitDirectory } = repository;
 const requestedRepository = usePullRequestSelectionStore((state) => state.changesRepositories.get(rootDirectory));
 const currentDirectory = requestedRepository ?? gitDirectory ?? rootDirectory;
 const status = useGitStatus(currentDirectory || null);
 const choosesPushDestination = useIsContributorWorktree(currentDirectory);
 const branches = useGitBranches(currentDirectory || null);

 const isGitRepo = useIsGitRepo(currentDirectory || null);
 const isLoadingStatus = useGitLoadingStatus(currentDirectory || null);
 const ensureNestedRepos = useGitStore((state) => state.ensureNestedRepos);
 const selectNestedRepo = useGitStore((state) => state.selectNestedRepo);

 const currentBranch = status?.current ?? null;

 const binding = useRepositoryBinding(currentDirectory || null, sourceControl, isGitRepo === true);

 const currentIdentity = useGitIdentity(currentDirectory || null);
 const [isRepositoryConfigurationOpen, setRepositoryConfigurationOpen] = React.useState(false);
 const [isApplyingIdentity, setIsApplyingIdentity] = React.useState(false);
 const gitIdentityProfiles = useGitIdentitiesStore((state) => state.profiles);
 const globalGitIdentity = useGitIdentitiesStore((state) => state.globalIdentity);
 const connectedAccountIds = useConnectedAccountIds();
 const refreshIdentityAccounts = useSourceControlAuthStore((state) => state.refreshIdentityAccounts);
 const availableIdentities = React.useMemo(
  () => selectableIdentities(gitIdentityProfiles, globalGitIdentity,
   (identity) => isCompleteIdentity(identity)
    && identityAccountConnected(identity, connectedAccountIds)),
  [gitIdentityProfiles, globalGitIdentity, connectedAccountIds],
 );

 /**
  * Switching identity here writes the same three answers the add and clone
  * screens write. System Git is the exception: trusting whatever the machine
  * holds is confirmed in the repository configuration, not by a menu pick.
  */
 const handleApplyIdentity = async (profile: GitIdentityProfile) => {
  if (!currentDirectory || isApplyingIdentity) return;
  setIsApplyingIdentity(true);
  try {
   const outcome = await applyIdentityToRepository(
    { directory: currentDirectory, identity: profile, remoteName: bindingRemoteName || null },
    { git, sourceControl },
   );
   if (outcome.status === 'failed') toast.error(t('gitView.toast.applyIdentityFailed'));
   else toast.success(t('gitView.toast.appliedIdentity', { name: identityDisplayName(profile, t) }));
  } finally {
   setIsApplyingIdentity(false);
  }
 };

 // The remote an identity is judged against and applied to: the bound
 // primary remote, resolved the way the desktop Git view resolves it.
 const bindingRemoteName = binding.read?.binding?.remotes[0]?.name
  ?? binding.read?.repository.remotes.find((remote) => remote.name === 'origin')?.name
  ?? binding.read?.repository.remotes[0]?.name
  ?? '';
 const boundAccountId = binding.read
  ? binding.read.binding?.providers.find((provider) => provider.readiness === 'ready')?.accountId ?? null
  : undefined;
 const activeIdentityProfile = React.useMemo(
  () => activeIdentityFor(gitIdentityProfiles, globalGitIdentity, currentIdentity, (author) => ({
   id: 'local-config', name: author.userName, ...author, color: 'info', icon: 'user',
  }), boundAccountId),
  [boundAccountId, currentIdentity, gitIdentityProfiles, globalGitIdentity],
 );
 // The same answer the desktop chip gives: a binding that stopped matching
 // its repository, most often a bound remote repointed after the identity
 // was applied.
 const identityAttention = React.useMemo(() => {
  const read = binding.read;
  if (!read?.binding || binding.status !== 'ready' || read.binding.state === 'bound') return null;
  return hasConfigChangedGrant(read.binding)
   ? t('gitView.identity.configChanged')
   : t('gitView.context.needsAttention');
 }, [binding.read, binding.status, t]);

 const refreshAccounts = () => void refreshIdentityAccounts(sourceControl, gitIdentityProfiles.map((profile) => profile.account));
 const applicability = (identity: GitIdentityProfile): IdentityApplicability => {
  const remote = binding.read?.repository.remotes.find((entry) => entry.name === bindingRemoteName);
  return remote ? identityApplicability(identity, repositoryRemoteTraits(remote)) : { applicable: true };
 };

 return {
  rootDirectory, repository, requestedRepository, currentDirectory, status, branches, currentBranch, isGitRepo,
  isLoadingStatus, ensureNestedRepos, selectNestedRepo, binding, choosesPushDestination,
  isRepositoryConfigurationOpen, setRepositoryConfigurationOpen, activeIdentityProfile, availableIdentities,
  handleApplyIdentity, isApplyingIdentity, refreshAccounts, identityAttention, applicability,
 };
}

export type MobileChangesRepository = ReturnType<typeof useMobileChangesRepository>;
