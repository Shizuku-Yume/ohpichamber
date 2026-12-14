import { TunnelCliError, EXIT_CODE } from './cli-errors.js';
import { createCliOptions, type CliOptions } from './cli-option-defaults.js';

export { DEFAULT_PORT, type CliOptions } from './cli-option-defaults.js';
export { generateCompletionScript } from './cli-completion.js';
export { findClosestMatch, showHelp, showControlHelp, showStartupHelp, showConnectUrlHelp, showTunnelHelp } from './cli-help.js';

function splitOptionToken(arg: string): { name: string; inlineValue: string | undefined; long: boolean } | null {
  if (!arg.startsWith('-')) return null;
  if (arg.startsWith('--')) {
    const eqIndex = arg.indexOf('=');
    return {
      name: eqIndex >= 0 ? arg.slice(2, eqIndex) : arg.slice(2),
      inlineValue: eqIndex >= 0 ? arg.slice(eqIndex + 1) : undefined,
      long: true,
    };
  }
  return {
    name: arg.slice(1),
    inlineValue: undefined,
    long: false,
  };
}

const SCHEDULE = ['schedule'];
const SESSION = ['session'];
const SESSION_OR_SCHEDULE = ['session', 'schedule'];
const TUNNEL = ['tunnel'];
const LOGS = ['logs'];
const COMMAND_OWNED_FLAGS = new Map([
  ['daily', SCHEDULE], ['weekly', SCHEDULE], ['once', SCHEDULE], ['time', SCHEDULE], ['cron', SCHEDULE],
  ['timezone', SCHEDULE], ['disabled', SCHEDULE], ['task', SCHEDULE], ['target-session', SCHEDULE],
  ['role', SESSION], ['last', SESSION], ['last-assistant', SESSION], ['wait', SESSION], ['timeout', SESSION],
  ['with-status', SESSION], ['worktree', SESSION], ['branch', SESSION], ['start-ref', SESSION], ['base', SESSION],
  ['upstream', SESSION], ['no-upstream', SESSION], ['title', SESSION],
  ['session', SESSION_OR_SCHEDULE], ['message', SESSION_OR_SCHEDULE], ['prompt', SESSION_OR_SCHEDULE],
  ['model', SESSION_OR_SCHEDULE], ['agent', SESSION_OR_SCHEDULE], ['variant', SESSION_OR_SCHEDULE],
  ['goal', SESSION_OR_SCHEDULE], ['goal-token-budget', SESSION_OR_SCHEDULE], ['project', SESSION_OR_SCHEDULE],
  ['dir', SESSION_OR_SCHEDULE], ['directory', SESSION_OR_SCHEDULE],
  ['provider', TUNNEL], ['mode', TUNNEL], ['profile', TUNNEL], ['config', TUNNEL], ['token', TUNNEL],
  ['token-file', TUNNEL], ['token-stdin', TUNNEL], ['connect-ttl', TUNNEL], ['session-ttl', TUNNEL], ['https-port', TUNNEL],
  ['show-secrets', TUNNEL], ['dry-run', TUNNEL], ['force', TUNNEL],
  ['lines', LOGS], ['no-follow', LOGS],
]);

const SCHEDULE_UPDATE_VALUE_FLAGS: [string, keyof CliOptions][] = [
  ['name', 'name'], ['prompt', 'prompt'], ['model', 'model'], ['agent', 'agent'], ['variant', 'variant'],
  ['daily', 'daily'], ['weekly', 'weekly'], ['once', 'once'], ['time', 'time'], ['cron', 'cron'],
  ['timezone', 'timezone'], ['goal-token-budget', 'goalTokenBudget'],
];

type TextOption = {
  [Key in keyof CliOptions]-?: CliOptions[Key] extends string | undefined ? Key : never
}[keyof CliOptions];

const OPTIONAL_VALUE_FLAGS = new Map<string, TextOption>([
  ['provider', 'provider'], ['mode', 'mode'], ['profile', 'profile'], ['name', 'name'],
  ['title', 'title'], ['worktree', 'worktree'], ['branch', 'branch'], ['start-ref', 'startRef'],
  ['base', 'startRef'], ['project', 'project'], ['dir', 'directory'], ['directory', 'directory'],
  ['task', 'task'], ['session', 'session'], ['message', 'message'], ['prompt', 'prompt'],
  ['model', 'model'], ['daily', 'daily'], ['weekly', 'weekly'], ['once', 'once'],
  ['time', 'time'], ['cron', 'cron'], ['timezone', 'timezone'], ['agent', 'agent'],
  ['variant', 'variant'], ['token', 'token'], ['token-file', 'tokenFile'], ['hostname', 'hostname'],
  ['connect-ttl', 'connectTtl'], ['session-ttl', 'sessionTtl'], ['timeout', 'timeout'], ['role', 'role'],
]);

interface ParsedCliArgs {
  command: string;
  subcommand: string | null;
  tunnelAction: string | null;
  startupAction: string | null;
  scheduleAction: string | null;
  sessionAction: string | null;
  controlAction: string | null;
  options: CliOptions;
  removedFlagErrors: string[];
  helpRequested: boolean;
  versionRequested: boolean;
}

export function parseArgs(argv: string[] = process.argv.slice(2)): ParsedCliArgs {
  const args = Array.isArray(argv) ? [...argv] : [];
  const options = createCliOptions();

  const removedFlagErrors: string[] = [];
  const seenLongFlags: string[] = [];
  const positional: string[] = [];
  let helpRequested = false;
  let versionRequested = false;

  const consumeValue = (index: number, inlineValue: string | undefined) => {
    if (inlineValue !== undefined && inlineValue.length > 0) {
      return { value: inlineValue, nextIndex: index };
    }
    const candidate = args[index + 1];
    if (candidate !== undefined && !candidate.startsWith('-')) {
      return { value: candidate, nextIndex: index + 1 };
    }
    return { value: undefined, nextIndex: index };
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) throw new Error('Missing CLI argument');
    const parsedToken = splitOptionToken(arg);
    if (!parsedToken) {
      positional.push(arg);
      continue;
    }

    const { name, inlineValue, long } = parsedToken;
    if (long) seenLongFlags.push(name);
    const valueKey = OPTIONAL_VALUE_FLAGS.get(name);
    if (valueKey !== undefined) {
      const { value, nextIndex } = consumeValue(i, inlineValue);
      i = nextIndex;
      options[valueKey] = value ?? options[valueKey];
      continue;
    }
    switch (name) {
      case 'port':
      case 'p': {
        const { value: consumedValue, nextIndex: consumedIndex } = consumeValue(i, inlineValue);
        let value = consumedValue;
        let nextIndex = consumedIndex;

        if (value === undefined && inlineValue === undefined) {
          const candidate = args[i + 1];
          if (candidate !== undefined && /^-\d+$/.test(candidate)) {
            value = candidate;
            nextIndex = i + 1;
          }
        }

        i = nextIndex;

        if (value === undefined || value.trim().length === 0) {
          throw new TunnelCliError('Missing value for --port.', EXIT_CODE.USAGE_ERROR);
        }

        if (!/^-?\d+$/.test(value.trim())) {
          throw new TunnelCliError(`Invalid port value: ${value}`, EXIT_CODE.USAGE_ERROR);
        }

        const parsed = parseInt(value, 10);
        if (parsed < 1 || parsed > 65535) {
          throw new TunnelCliError(`Invalid port value: ${parsed}`, EXIT_CODE.USAGE_ERROR);
        }

        options.port = parsed;
        options.explicitPort = true;
        break;
      }
      case 'host': {
        const { value, nextIndex } = consumeValue(i, inlineValue);
        i = nextIndex;
        if (value === undefined || value.trim().length === 0) {
          throw new TunnelCliError('Missing value for --host.', EXIT_CODE.USAGE_ERROR);
        }
        options.host = value.trim();
        break;
      }
      case 'lan':
        options.lan = true;
        break;
      case 'ui-password': {
        const { value, nextIndex } = consumeValue(i, inlineValue);
        i = nextIndex;
        options.uiPassword = value !== undefined ? value : '';
        options.explicitUiPassword = true;
        break;
      }
      case 'upstream':
        options.setUpstream = true;
        break;
      case 'no-upstream':
        options.setUpstream = false;
        break;
      case 'target-session': {
        const { value, nextIndex } = inlineValue === '' ? { value: undefined, nextIndex: i } : consumeValue(i, inlineValue);
        i = nextIndex;
        const targetSession = value?.trim();
        if (!targetSession) {
          removedFlagErrors.push('Missing value for --target-session.');
          break;
        }
        options.targetSession = targetSession;
        break;
      }
      case 'disabled':
        options.disabled = true;
        break;
      case 'goal':
        options.goal = true;
        break;
      case 'goal-token-budget': {
        const { value, nextIndex } = consumeValue(i, inlineValue);
        i = nextIndex;
        options.goalTokenBudget = value;
        break;
      }
      case 'config': {
        const { value, nextIndex } = consumeValue(i, inlineValue);
        i = nextIndex;
        options.configPath = value !== undefined ? value : null;
        break;
      }
      case 'token-stdin':
        options.tokenStdin = true;
        break;
      case 'server':
      case 'server-url': {
        const { value, nextIndex } = consumeValue(i, inlineValue);
        i = nextIndex;
        if (value === undefined || value.trim().length === 0) {
          throw new TunnelCliError('Missing value for --server.', EXIT_CODE.USAGE_ERROR);
        }
        options.server = value.trim();
        break;
      }
      case 'https-port': {
        const { value, nextIndex } = consumeValue(i, inlineValue);
        i = nextIndex;
        if (value === undefined || !/^\d+$/.test(value.trim())) {
          throw new TunnelCliError('Missing or invalid value for --https-port.', EXIT_CODE.USAGE_ERROR);
        }
        options.httpsPort = Number(value.trim());
        break;
      }
      case 'json':
        options.json = true;
        break;
      case 'all':
        options.all = true;
        break;
      case 'last':
        options.last = true;
        break;
      case 'last-assistant':
        options.lastAssistant = true;
        break;
      case 'wait':
        options.wait = true;
        break;
      case 'with-status':
        options.withStatus = true;
        break;
      case 'no-follow':
        options.follow = false;
        break;
      case 'no-env-snapshot':
        options.envSnapshot = false;
        break;
      case 'lines': {
        const { value, nextIndex } = consumeValue(i, inlineValue);
        i = nextIndex;
        const parsed = parseInt(value ?? '', 10);
        if (Number.isFinite(parsed) && parsed > 0) {
          options.lines = parsed;
        }
        break;
      }
      case 'limit': {
        const { value, nextIndex } = consumeValue(i, inlineValue);
        i = nextIndex;
        const parsed = parseInt(value ?? '', 10);
        if (!Number.isFinite(parsed) || parsed < 1) {
          throw new TunnelCliError('Invalid limit value. Provide a positive integer.', EXIT_CODE.USAGE_ERROR);
        }
        options.limit = parsed;
        break;
      }
      case 'relay':
        options.relay = true;
        break;
      case 'qr':
        options.qr = true;
        options.explicitQr = true;
        break;
      case 'no-qr':
        options.qr = false;
        options.explicitQr = true;
        break;
      case 'force':
        options.force = true;
        break;
      case 'show-secrets':
        options.showSecrets = true;
        break;
      case 'dry-run':
        options.dryRun = true;
        break;
      case 'plain':
        options.plain = true;
        break;
      case 'quiet':
      case 'q':
        options.quiet = true;
        break;
      case 'help':
      case 'h':
        helpRequested = true;
        break;
      case 'version':
      case 'v':
        versionRequested = true;
        break;
      case 'foreground':
      case 'no-daemon':
        options.foreground = true;
        break;
      case 'api-only':
        options.apiOnly = true;
        break;
      case 'daemon':
      case 'd':
        break;
      case 'try-cf-tunnel':
        removedFlagErrors.push('`--try-cf-tunnel` was removed. Use: ohpichamber tunnel start --provider cloudflare --mode quick');
        break;
      case 'tunnel-qr':
        removedFlagErrors.push('`--tunnel-qr` was removed. Use: ohpichamber tunnel start ... --qr');
        break;
      case 'tunnel-password-url':
        removedFlagErrors.push('`--tunnel-password-url` was removed. Use UI password auth directly after tunnel start.');
        break;
      case 'tunnel-provider':
      case 'tunnel-mode':
      case 'tunnel-config':
      case 'tunnel-token':
      case 'tunnel-hostname':
      case 'tunnel':
        removedFlagErrors.push(`\`--${name}\` was removed from top-level serve flow. Use: ohpichamber tunnel start ...`);
        break;
      default:
        if (!long && name.length === 1) {
          removedFlagErrors.push(`Unknown option: -${name}`);
        } else {
          removedFlagErrors.push(`Unknown option: --${name}`);
        }
        break;
    }
  }

  const command = positional[0] || 'serve';
  for (const name of new Set(seenLongFlags)) {
    const owners = COMMAND_OWNED_FLAGS.get(name);
    if (owners && !owners.includes(command)) {
      removedFlagErrors.push(`Unknown option for ${command}: --${name} (used by: ${owners.join(', ')})`);
    }
  }
  const subcommand = command === 'tunnel' ? (positional[1] || 'help') : null;
  const tunnelAction = command === 'tunnel' ? (positional[2] || null) : null;
  const startupAction = command === 'startup' ? (positional[1] || 'status') : null;
  const scheduleAction = command === 'schedule' ? (positional[1] || 'help') : null;
  const sessionAction = command === 'session' ? (positional[1] || 'help') : null;
  const controlAction = command === 'control' ? (positional[1] || 'help') : null;

  if (seenLongFlags.includes('target-session') && scheduleAction && !['create', 'update'].includes(scheduleAction)) {
    removedFlagErrors.push(`Unknown option for schedule ${scheduleAction}: --target-session (used by: schedule create, schedule update)`);
  }
  if (scheduleAction === 'update') {
    for (const [flag, key] of SCHEDULE_UPDATE_VALUE_FLAGS) {
      if (seenLongFlags.includes(flag) && options[key] === undefined) removedFlagErrors.push(`Missing value for --${flag}.`);
    }
  }

  if (options.lan && options.host === undefined) {
    options.host = '0.0.0.0';
  }

  if (command !== 'tunnel' && options.hostname !== undefined && options.host === undefined) {
    options.host = options.hostname;
  }

  return {
    command,
    subcommand,
    tunnelAction,
    startupAction,
    scheduleAction,
    sessionAction,
    controlAction,
    options,
    removedFlagErrors,
    helpRequested,
    versionRequested,
  };
}
