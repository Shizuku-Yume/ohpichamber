import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const isOnPath = (name, pathEnv = process.env.PATH) => (pathEnv || '').split(':').some((dir) => {
  if (!dir) return false;
  try {
    fs.accessSync(path.join(dir, name), fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
});

// external: https://github.com/electron-userland/electron-builder/tree/v26.0.12/packages/electron-updater Use one package-manager invocation; cancellation must not trigger a second password prompt, and downgrades need explicit flags.
/** @type {[string, (file: string) => string[]][]} */
const RPM_INSTALLERS = [
  ['zypper', (file) => ['zypper', '--non-interactive', '--no-refresh', 'install', '--allow-unsigned-rpm', '-f', file]],
  ['dnf', (file) => ['dnf', 'install', '--nogpgcheck', '-y', file]],
  ['yum', (file) => ['yum', 'install', '--nogpgcheck', '-y', file]],
  ['rpm', (file) => ['rpm', '-Uvh', '--replacepkgs', '--replacefiles', '--nodeps', file]],
];

export const buildPackageInstallCommand = ({ packageType, file, hasCommand = isOnPath, isRoot = process.getuid?.() === 0 }) => {
  let command;
  if (packageType === 'deb') {
    command = ['apt', 'install', '-y', '--allow-unauthenticated', '--allow-downgrades', '--allow-change-held-packages', file];
  } else if (packageType === 'rpm') {
    const installer = RPM_INSTALLERS.find(([name]) => hasCommand(name));
    if (!installer) throw new Error('No rpm package manager found (zypper, dnf, yum or rpm).');
    command = installer[1](file);
  } else {
    throw new Error(`Unsupported Linux package type: ${packageType}`);
  }
  return isRoot ? command : ['pkexec', '--disable-internal-agent', ...command];
};

const execFileAsync = (file, args) => new Promise((resolve, reject) => {
  execFile(file, args, { maxBuffer: 16 * 1024 * 1024 }, (error, stdout, stderr) => {
    if (error) {
      reject(new Error(`${file} exited with code ${error.code}: ${String(stderr).trim().slice(-2000)}`));
    } else {
      resolve(stdout);
    }
  });
});

export const installLinuxPackage = async ({ packageType, file, run = execFileAsync }) => {
  if (!file) throw new Error('The downloaded update file is missing.');
  const [command, ...args] = buildPackageInstallCommand({ packageType, file });
  await run(command, args);
};
