import { ensureOmpCommand, OMP_COMMAND_UPDATE_MESSAGE_NPM } from '../../server/lib/omp-command/index.js';
import { buildHostOmpCommandContext } from '../../server/lib/omp-command/host-context.js';
import {
  isJsonMode,
  isQuietMode,
  shouldRenderHumanOutput,
  logStatus,
} from '../cli-output.js';
import type { CliOptions } from './cli-args.js';

interface OmpEnsureOutcome {
  state?: string | undefined;
  launcherPath?: string | undefined;
  binDir?: string | undefined;
  pathHint?: string | undefined;
}

export async function ensureOmpCommandForCli(options: Partial<CliOptions> = {}): Promise<void> {
  let outcome: OmpEnsureOutcome | null = null;
  try {
    const context = buildHostOmpCommandContext({ appUpdateMessage: OMP_COMMAND_UPDATE_MESSAGE_NPM });
    if (!context) return;
    outcome = await ensureOmpCommand(context);
  } catch {
    return;
  }
  if (!outcome) return;
  if (outcome.state !== 'installed' && outcome.state !== 'path-missing') return;
  if (isQuietMode(options)) return;
  const notice = outcome.pathHint
    ? `Installed the \`omp\` terminal command at ${outcome.launcherPath}. ${outcome.pathHint}`
    : `Installed the \`omp\` terminal command at ${outcome.launcherPath}.`;
  if (isJsonMode(options)) {
    process.stderr.write(`${notice}\n`);
    return;
  }
  if (shouldRenderHumanOutput(options)) {
    logStatus('info', notice);
  }
}
