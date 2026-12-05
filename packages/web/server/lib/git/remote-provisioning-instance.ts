import { runGitCommand, runGitCommandOrThrow } from './git-exec.js';
import { createRemoteProvisioning } from './remote-provisioning.js';

export const remoteProvisioning = createRemoteProvisioning({ runGitCommand, runGitCommandOrThrow });
export const {
  networkRemoteName, withRemoteProvisioningQueue, isSameRemoteUrl, ensureRemoteWithUrlUnlocked,
  ensureRemoteWithUrl, captureRemoteUrl, restoreProvisionedRemote,
} = remoteProvisioning;
