import { generateCompletionScript, showTunnelHelp, type CliOptions } from './cli-args.js';
import { EXIT_CODE, TunnelCliError } from './cli-errors.js';
import type { TunnelProfilesStore } from './cli-tunnel-profiles.js';
import type { createLifecycleCommands } from './commands-lifecycle.js';
import type { createServeCommand } from './commands-serve.js';
import { runTunnelDoctor } from './commands-tunnel-doctor.js';
import { startTunnel, stopTunnel } from './commands-tunnel-lifecycle.js';
import { unknownTunnelCommand } from './commands-tunnel-output.js';
import { handleTunnelProfileSubcommand } from './commands-tunnel-profile.js';
import { listTunnelProviders, checkTunnelReadiness, showTunnelStatus } from './commands-tunnel-status.js';

export { isValidTunnelDoctorResponse } from './commands-tunnel-doctor.js';
export { shouldDisplayTunnelQr } from './commands-tunnel-output.js';

export interface TunnelCommandOptions extends CliOptions {
  noQr?: boolean;
}

type ServeCommand = ReturnType<typeof createServeCommand>;
type StopCommand = ReturnType<typeof createLifecycleCommands>['stop'];

export interface TunnelCommandDependencies {
  serveCommand: ServeCommand;
  stopCommand: StopCommand;
  setCancelCleanup: (handler: (() => Promise<void>) | null) => void;
  boldText: (text: string) => string;
  ensureTunnelProfilesMigrated: () => TunnelProfilesStore;
}

export function createTunnelCommand(deps: TunnelCommandDependencies) {
  return (options: TunnelCommandOptions, subcommand?: string | null, action?: string | null) => tunnelCommand(options, subcommand, action, deps);
}

async function tunnelCommand(
  options: TunnelCommandOptions,
  subcommand: string | null | undefined,
  action: string | null | undefined,
  deps: TunnelCommandDependencies,
) {
  const { serveCommand, stopCommand, setCancelCleanup, boldText, ensureTunnelProfilesMigrated } = deps;
  switch (subcommand) {
    case 'help':
      showTunnelHelp();
      return;
    case 'profile':
      return handleTunnelProfileSubcommand(options, action, { boldText, ensureTunnelProfilesMigrated });
    case 'providers':
      return listTunnelProviders(options);
    case 'ready':
      return checkTunnelReadiness(options);
    case 'status':
      return showTunnelStatus(options);
    case 'doctor':
      return runTunnelDoctor(options, { boldText, ensureTunnelProfilesMigrated });
    case 'start':
      return startTunnel(options, { serveCommand, stopCommand, setCancelCleanup, boldText, ensureTunnelProfilesMigrated });
    case 'stop':
      return stopTunnel(options, serveCommand);
    case 'completion': {
      const shell = action || 'bash';
      const completionScript = generateCompletionScript(shell);
      if (!completionScript) {
        throw new TunnelCliError(
          `Unsupported shell '${shell}'. Supported: bash, zsh, fish.`,
          EXIT_CODE.USAGE_ERROR
        );
      }
      process.stdout.write(completionScript);
      return;
    }
    default:
      throw unknownTunnelCommand('tunnel', subcommand, [
        'help', 'providers', 'ready', 'doctor', 'status', 'start', 'stop', 'profile', 'completion',
      ]);
  }
}
