import { createGit, createGitForGlobalConfig, gitMutationTimeoutMs, runGitCommand } from './git-exec.js';
import { normalizeDirectoryPath } from './mutation-queue.js';
import { withGitRepositoryMutationQueue } from './repository-context.js';
import { isString } from '../shared/guards.js';

export async function getGlobalIdentity() {
  const git = await createGitForGlobalConfig();

  try {
    const userName = await git.getConfig('user.name', 'global').catch(() => null);
    const userEmail = await git.getConfig('user.email', 'global').catch(() => null);
    const sshCommand = await git.getConfig('core.sshCommand', 'global').catch(() => null);

    return {
      userName: userName?.value || null,
      userEmail: userEmail?.value || null,
      sshCommand: sshCommand?.value || null
    };
  } catch (error) {
    console.error('Failed to get global Git identity:', error);
    return {
      userName: null,
      userEmail: null,
      sshCommand: null
    };
  }
}

export async function getRemoteUrl(directory: string, remoteName = 'origin') {
  const git = await createGit(directory);

  try {
    const url = await git.remote(['get-url', '--', remoteName]);
    return url?.trim() || null;
  } catch {
    return null;
  }
}

const readConfigValue = async (directory: string, scope: 'local' | 'global', key: string) => {
  const result = await runGitCommand(directory, ['config', `--${scope}`, '--get', '--null', key]);
  if (result.success) {
    const value = result.stdout.endsWith('\0') ? result.stdout.slice(0, -1) : result.stdout;
    return value || null;
  }
  if (result.exitCode === 1) {
    return null;
  }
  throw new Error(result.message || `Failed to read git config ${key}`);
};

export async function getCurrentIdentity(directory: string) {
  const directoryPath = normalizeDirectoryPath(directory);
  const localOrGlobal = async (key: string) => {
    const local = await readConfigValue(directoryPath, 'local', key);
    if (local) return local;
    return readConfigValue(directoryPath, 'global', key);
  };

  try {
    const [userName, userEmail, sshCommand] = await Promise.all([
      localOrGlobal('user.name'),
      localOrGlobal('user.email'),
      localOrGlobal('core.sshCommand'),
    ]);
    return { userName, userEmail, sshCommand };
  } catch (error) {
    console.error('Failed to get current Git identity:', error);
    throw error;
  }
}

export async function hasLocalIdentity(directory: string) {
  const directoryPath = normalizeDirectoryPath(directory);
  try {
    const [localUserName, localUserEmail] = await Promise.all([
      readConfigValue(directoryPath, 'local', 'user.name'),
      readConfigValue(directoryPath, 'local', 'user.email'),
    ]);
    return Boolean(localUserName?.trim() && localUserEmail?.trim());
  } catch (error) {
    console.error('Failed to check local Git identity:', error);
    throw error;
  }
}

export async function clearLocalIdentity(directory: string) {
  return withGitRepositoryMutationQueue(directory, async () => {
    const directoryPath = normalizeDirectoryPath(directory);
    for (const key of ['user.name', 'user.email', 'user.signingkey', 'commit.gpgsign', 'gpg.format']) {
      const removed = await runGitCommand(directoryPath, ['config', '--local', '--unset-all', key], { timeoutMs: gitMutationTimeoutMs() });
      if (!removed.success && removed.exitCode !== 5) {
        throw new Error(removed.stderr.trim() || `Failed to clear ${key}`);
      }
    }
    return true;
  });
}

export async function setLocalIdentity(directory: string, profile: { userName: string; userEmail: string; signCommits?: unknown; signingKey?: unknown }) {
  return withGitRepositoryMutationQueue(directory, async () => {
    const git = await createGit(directory, { stallTimeoutMs: gitMutationTimeoutMs() });

    try {
      await git.addConfig('user.name', profile.userName, false, 'local');
      await git.addConfig('user.email', profile.userEmail, false, 'local');

      if (profile.signCommits === true && isString(profile.signingKey) && profile.signingKey.trim()) {
        await git.addConfig('gpg.format', 'ssh', false, 'local');
        await git.addConfig('user.signingkey', profile.signingKey.trim(), false, 'local');
        await git.addConfig('commit.gpgsign', 'true', false, 'local');
      }

      return true;
    } catch (error) {
      console.error('Failed to set Git identity:', error);
      throw error;
    }
  });
}

export async function configureRepositoryTransport(directory: string, { credentialHelper = null, sshCommand = null }: { credentialHelper?: string | null; sshCommand?: string | null } = {}) {
  return withGitRepositoryMutationQueue(directory, async () => {
    const directoryPath = normalizeDirectoryPath(directory);
    if (!isString(directoryPath) || !directoryPath.trim()) throw new Error('Git directory is required');
    const config = (args: string[]) => runGitCommand(directoryPath, ['config', '--local', ...args], { timeoutMs: gitMutationTimeoutMs() });
    const ourHelper = (value: string) => value.startsWith('!') && /git-credential-ohpichamber/.test(value);
    const helpers = await config(['--get-all', 'credential.helper']);
    if (!helpers.success && helpers.exitCode !== 1) throw new Error(helpers.stderr || 'Failed to read the repository credential helper');
    const current = helpers.success ? helpers.stdout.replace(/\n$/, '').split('\n') : [];
    const others = [];
    for (const value of current) {
      if (!ourHelper(value)) { others.push(value); continue; }
      if (others.at(-1) === '') others.pop();
    }
    const wanted = credentialHelper ? [...others, '', credentialHelper] : others;
    if (JSON.stringify(current) !== JSON.stringify(wanted)) {
      const removed = await config(['--unset-all', 'credential.helper']);
      if (!removed.success && removed.exitCode !== 5) throw new Error(removed.stderr || 'Failed to update the repository credential helper');
      for (const value of wanted) {
        const added = await config(['--add', 'credential.helper', value]);
        if (!added.success) throw new Error(added.stderr || 'Failed to write the repository credential helper');
      }
    }
    const ownedPathKey = 'ohpichamber.credentialusehttppath';
    const owned = (await config(['--get', ownedPathKey])).success;
    if (credentialHelper && !owned) {
      const existingPath = await config(['--get', 'credential.useHttpPath']);
      if (!existingPath.success && existingPath.exitCode !== 1) throw new Error(existingPath.stderr || 'Failed to read the repository credential settings');
      if (!existingPath.success) {
        for (const args of [['credential.useHttpPath', 'true'], [ownedPathKey, 'true']]) {
          const written = await config(args);
          if (!written.success) throw new Error(written.stderr || 'Failed to write the repository credential settings');
        }
      }
    } else if (!credentialHelper && owned) {
      for (const key of ['credential.useHttpPath', ownedPathKey]) {
        const removed = await config(['--unset-all', key]);
        if (!removed.success && removed.exitCode !== 5) throw new Error(removed.stderr || 'Failed to remove the repository credential settings');
      }
    }
    const currentSsh = await config(['--get', 'core.sshCommand']);
    const existingSsh = currentSsh.success ? currentSsh.stdout.trim() : '';
    const oursSsh = /ssh-wrapper\.js/.test(existingSsh);
    if (sshCommand) {
      if (existingSsh !== sshCommand) {
        const written = await config(['core.sshCommand', sshCommand]);
        if (!written.success) throw new Error(written.stderr || 'Failed to write the repository SSH command');
      }
    } else if (oursSsh) {
      const removed = await config(['--unset', 'core.sshCommand']);
      if (!removed.success && removed.exitCode !== 5) throw new Error(removed.stderr || 'Failed to remove the repository SSH command');
    }
    return true;
  });
}

