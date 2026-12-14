import { injectedEnvKeys } from '../../server/lib/injected-env.js';

export const DEFAULT_PORT = 3000;
const DEFAULT_TAIL_LINES = 200;

export interface CliOptions {
  port: number;
  host: string | undefined;
  uiPassword: string | undefined;
  json: boolean;
  all: boolean;
  follow: boolean;
  lines: number;
  limit: number | undefined;
  provider: string | undefined;
  mode: string | undefined;
  profile: string | undefined;
  name: string | undefined;
  title: string | undefined;
  configPath: string | null | undefined;
  token: string | undefined;
  tokenFile: string | undefined;
  tokenStdin: boolean;
  hostname: string | undefined;
  server: string | undefined;
  connectTtl: string | undefined;
  sessionTtl: string | undefined;
  httpsPort: number | undefined;
  qr: boolean;
  explicitQr: boolean;
  force: boolean;
  showSecrets: boolean;
  dryRun: boolean;
  plain: boolean;
  quiet: boolean;
  explicitPort: boolean;
  explicitUiPassword: boolean;
  envSnapshot: boolean;
  foreground: boolean;
  lan: boolean;
  apiOnly: boolean;
  project: string | undefined;
  task: string | undefined;
  targetSession: string | undefined;
  session: string | undefined;
  message: string | undefined;
  prompt: string | undefined;
  model: string | undefined;
  daily: string | undefined;
  weekly: string | undefined;
  once: string | undefined;
  time: string | undefined;
  cron: string | undefined;
  timezone: string | undefined;
  agent: string | undefined;
  variant: string | undefined;
  disabled: boolean;
  goal: boolean;
  goalTokenBudget: string | undefined;
  directory: string | undefined;
  role: string | undefined;
  last: boolean;
  wait: boolean;
  timeout: string | undefined;
  lastAssistant: boolean;
  withStatus: boolean;
  worktree?: string | undefined;
  branch?: string | undefined;
  startRef?: string | undefined;
  setUpstream?: boolean;
  relay?: boolean;
}

export const createCliOptions = (): CliOptions => ({
  port: DEFAULT_PORT,
  host: undefined,
  uiPassword: injectedEnvKeys(process.env).has('OHPICHAMBER_UI_PASSWORD')
    ? undefined
    : process.env.OHPICHAMBER_UI_PASSWORD || undefined,
  json: false,
  all: false,
  follow: true,
  lines: DEFAULT_TAIL_LINES,
  limit: undefined,
  provider: undefined,
  mode: undefined,
  profile: undefined,
  name: undefined,
  title: undefined,
  configPath: undefined,
  token: undefined,
  tokenFile: undefined,
  tokenStdin: false,
  hostname: undefined,
  server: undefined,
  connectTtl: undefined,
  sessionTtl: undefined,
  httpsPort: undefined,
  qr: false,
  explicitQr: false,
  force: false,
  showSecrets: false,
  dryRun: false,
  plain: false,
  quiet: false,
  explicitPort: false,
  explicitUiPassword: false,
  envSnapshot: true,
  foreground: false,
  lan: false,
  apiOnly: false,
  project: undefined,
  task: undefined,
  targetSession: undefined,
  session: undefined,
  message: undefined,
  prompt: undefined,
  model: undefined,
  daily: undefined,
  weekly: undefined,
  once: undefined,
  time: undefined,
  cron: undefined,
  timezone: undefined,
  agent: undefined,
  variant: undefined,
  disabled: false,
  goal: false,
  goalTokenBudget: undefined,
  directory: undefined,
  role: undefined,
  last: false,
  wait: false,
  timeout: undefined,
  lastAssistant: false,
  withStatus: false,
});
