import React from 'react';
import type { GitIdentityProfile } from '@/lib/api/types';
import { useGitIdentitiesStore } from '@/stores/useGitIdentitiesStore';
import { useShallow } from 'zustand/react/shallow';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { useGitStore, useGitIdentity } from '@/stores/useGitStore';
import { toast } from '@/components/ui';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { useChangeRequestTerm } from '@/lib/source-control/providers/registry';
import { getFreshestSourceControlStatusForBranch, useGitHubPrStatusStore } from '@/stores/useGitHubPrStatusStore';
import {
  getSourceControlAuthKey,
  getSourceControlReadContextAuthState,
  useSourceControlAuthStore,
  useConnectedAccountIds,
} from '@/stores/useSourceControlAuthStore';
import { hasConfigChangedGrant } from '@/lib/source-control/types';
import { useI18n } from '@/lib/i18n';
import { applyIdentityToRepository, identityApplicability, type IdentityApplicability } from '@/lib/source-control/applyIdentity';
import { repositoryRemoteTraits, identityDisplayName } from '@/lib/source-control/identity';
import { activeAuthor, offeredAuthors } from './gitAuthors';
import type { GitViewRepository } from './useGitViewRepository';

export function useGitViewIdentity(
 { gitDirectory, currentDirectory, binding, status, isGitRepo }: GitViewRepository,
 isActive: boolean,
) {
 const { t } = useI18n();
 const { git, sourceControl } = useRuntimeAPIs();
 const fetchIdentity = useGitStore((state) => state.fetchIdentity);

 const { profiles, globalIdentity, defaultGitIdentityId } =
  useGitIdentitiesStore(useShallow((s) => ({
   profiles: s.profiles,
   globalIdentity: s.globalIdentity,
   defaultGitIdentityId: s.defaultGitIdentityId,
  })));

 const currentIdentity = useGitIdentity(gitDirectory ?? null);

 const prChangeRequestTerm = useChangeRequestTerm(binding.contexts[0]?.provider);
 const [isRepositoryConfigurationOpen, setRepositoryConfigurationOpen] = React.useState(false);

 /**
  * The one thing the identity's name cannot say: whether the binding still
  * does what it claims. Everything else about the configuration is the
  * identity, so this is all that is left to surface.
  */
 const identityAttention = React.useMemo(() => {
  const read = binding.read;
  if (!read?.binding || binding.status !== 'ready' || read.binding.state === 'bound') return null;
  // The commonest way a binding stops matching is a bound remote renamed,
  // repointed or removed after the identity was applied. That has a remedy
  // the generic words do not name — choose the identity again — so it is
  // said here.
  return hasConfigChangedGrant(read.binding)
   ? t('gitView.identity.configChanged')
   : t('gitView.context.needsAttention');
 }, [binding.read, binding.status, t]);

 /**
  * The remote an identity answers for: the one the binding already names, or
  * the repository's own anchor. Without one there is nothing to bind, and
  * applying an identity writes only the signature.
  */
 const bindingRemoteName = binding.read?.binding?.remotes[0]?.name
  ?? binding.read?.repository.remotes.find((remote) => remote.name === 'origin')?.name
  ?? binding.read?.repository.remotes[0]?.name
  ?? '';
 const identityApplicabilityOf = React.useCallback((identity: GitIdentityProfile): IdentityApplicability => {
  const remote = binding.read?.repository.remotes.find((entry) => entry.name === bindingRemoteName);
  return remote ? identityApplicability(identity, repositoryRemoteTraits(remote)) : { applicable: true };
 }, [binding.read, bindingRemoteName]);
 const sourceControlAuthEntries = useSourceControlAuthStore((state) => state.entries);
 const refreshIdentityAccounts = useSourceControlAuthStore((state) => state.refreshIdentityAccounts);
 const beginActiveSourceControlContextsLoad = useGitHubPrStatusStore((state) => state.beginActiveContextsLoad);
 const commitActiveSourceControlContexts = useGitHubPrStatusStore((state) => state.commitActiveContexts);
 const releaseActiveSourceControlContexts = useGitHubPrStatusStore((state) => state.releaseActiveContexts);
 const sourceControlContextsOwnerId = React.useId();
 React.useEffect(() => {
  if (!isActive || !currentDirectory) return;
  const capturedRuntimeKey = binding.scope.runtimeKey;
  const contextRequestId = beginActiveSourceControlContextsLoad(
   capturedRuntimeKey,
   currentDirectory,
   sourceControlContextsOwnerId,
  );
  commitActiveSourceControlContexts(
   capturedRuntimeKey, currentDirectory, sourceControlContextsOwnerId, contextRequestId,
   binding.contexts.filter((context) => getSourceControlReadContextAuthState(
    sourceControlAuthEntries[getSourceControlAuthKey(context)], context,
   ).connected),
  );
  return () => {
   releaseActiveSourceControlContexts(capturedRuntimeKey, currentDirectory, sourceControlContextsOwnerId);
  };
 }, [beginActiveSourceControlContextsLoad, binding.contexts, binding.scope.runtimeKey, commitActiveSourceControlContexts, currentDirectory, isActive, releaseActiveSourceControlContexts, sourceControlAuthEntries, sourceControlContextsOwnerId]);
 const prReadContext = binding.contexts[0] ?? null;

 const prStatusBranch = status?.current ?? null;
 const prChipStatus = useGitHubPrStatusStore((state) => {
  if (!prStatusBranch || !prReadContext || !getSourceControlReadContextAuthState(
   sourceControlAuthEntries[getSourceControlAuthKey(prReadContext)], prReadContext,
  ).connected) {
   return null;
  }
  return getFreshestSourceControlStatusForBranch(state.entries, prReadContext, prStatusBranch);
 });

 const mountedRef = React.useRef(true);
 React.useEffect(() => () => { mountedRef.current = false; }, []);

 const [isSettingIdentity, setIsSettingIdentity] = React.useState(false);

 const autoAppliedDefaultRef = React.useRef<Map<string, string>>(new Map());
 const identityApplyCountRef = React.useRef(0);

 const beginIdentityApply = React.useCallback(() => {
  identityApplyCountRef.current += 1;
  if (mountedRef.current) {
   setIsSettingIdentity(true);
  }
 }, []);

 const endIdentityApply = React.useCallback(() => {
  identityApplyCountRef.current = Math.max(0, identityApplyCountRef.current - 1);
  if (mountedRef.current && identityApplyCountRef.current === 0) {
   setIsSettingIdentity(false);
  }
 }, []);

 const refreshIdentity = React.useCallback(async () => {
  if (!gitDirectory) return;
  await fetchIdentity(gitDirectory, git);
 }, [gitDirectory, git, fetchIdentity]);

 React.useEffect(() => {
  if (!isActive) return;
  if (!gitDirectory) return;
  if (!git?.hasLocalIdentity) return;
  if (isGitRepo !== true) return;

  const defaultId = defaultGitIdentityId?.trim() ?? '';
  if (!defaultId || defaultId === 'global') return;

  const runtimeKey = getRuntimeKey();
  // Keyed on the effective repository, so a nested selection is tracked apart
  // from its root, and on the runtime key, so a runtime switch re-attempts.
  const attemptKey = JSON.stringify([runtimeKey, gitDirectory]);
  const previousAttempt = autoAppliedDefaultRef.current.get(attemptKey);
  if (previousAttempt === defaultId) return;

  let cancelled = false;
  let started = false;

  const run = async () => {
   try {
    const hasLocal = await git.hasLocalIdentity?.(gitDirectory);
    if (cancelled || getRuntimeKey() !== runtimeKey) return;
    if (hasLocal === true) return;

    beginIdentityApply();
    started = true;
    await git.setGitIdentity(gitDirectory, defaultId);
    if (cancelled || getRuntimeKey() !== runtimeKey) return;
    autoAppliedDefaultRef.current.set(attemptKey, defaultId);
    await refreshIdentity();
   } catch (error) {
    if (!cancelled && getRuntimeKey() === runtimeKey) {
     console.warn('Failed to auto-apply default git identity:', error);
    }
   } finally {
    if (started) endIdentityApply();
   }
  };

  void run();

  return () => {
   cancelled = true;
  };
 }, [isActive, beginIdentityApply, gitDirectory, defaultGitIdentityId, endIdentityApply, git, isGitRepo, refreshIdentity]);

 /**
  * Switching a repository's identity switches all of it.
  *
  * An identity is the account, the transport and the signature, so choosing
  * one here writes the same three answers the add and clone screens write.
  */
 const handleApplyIdentity = async (profile: GitIdentityProfile) => {
  if (!gitDirectory) return;
  const runtimeKey = getRuntimeKey();
  beginIdentityApply();

  try {
   const outcome = await applyIdentityToRepository(
    { directory: gitDirectory, identity: profile, remoteName: bindingRemoteName || null },
    { git, sourceControl },
   );
   if (getRuntimeKey() !== runtimeKey) return;
   if (outcome.status === 'failed') toast.error(t('gitView.toast.applyIdentityFailed'));
   else toast.success(t('gitView.toast.appliedIdentity', { name: identityDisplayName(profile, t) }));
   await refreshIdentity();
  } catch (err) {
   if (getRuntimeKey() !== runtimeKey) return;
   const message = err instanceof Error ? err.message : t('gitView.toast.applyIdentityFailed');
   toast.error(message);
  } finally {
   endIdentityApply();
  }
 };

 const connectedAccountIds = useConnectedAccountIds();
 const availableIdentities = React.useMemo(
  () => offeredAuthors(profiles, globalIdentity, connectedAccountIds),
  [profiles, globalIdentity, connectedAccountIds],
 );

 // Which account the repository is bound to, so two identities that share an
 // author (the machine's own and an account with the same email) resolve to
 // the one that was actually chosen. Unknown while the binding is unread.
 const boundAccountId = binding.read
  ? binding.read.binding?.providers.find((provider) => provider.readiness === 'ready')?.accountId ?? null
  : undefined;
 const activeIdentityProfile = React.useMemo(
  () => activeAuthor(profiles, globalIdentity, currentIdentity, boundAccountId),
  [boundAccountId, currentIdentity, profiles, globalIdentity],
 );

 return {
  prChangeRequestTerm, prChipStatus, identityAttention, identityApplicabilityOf, handleApplyIdentity,
  activeIdentityProfile, availableIdentities, isSettingIdentity, isRepositoryConfigurationOpen, setRepositoryConfigurationOpen,
  refreshAccounts: () => void refreshIdentityAccounts(sourceControl, profiles.map((profile) => profile.account)),
 };
}
