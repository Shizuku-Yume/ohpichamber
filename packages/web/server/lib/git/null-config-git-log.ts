import { isString } from '../shared/guards.js';
import { redactGitText } from './redaction.js';

const NULL_DEVICE_PATTERN = /^(?:\/dev\/null|nul)$/i;

const CONFIG_CONTEXT_NAMES = [
  'GIT_CONFIG_GLOBAL',
  'GIT_CONFIG_NOSYSTEM',
  'GIT_CONFIG_SYSTEM',
  'HOME',
  'USERPROFILE',
  'XDG_CONFIG_HOME',
  'HOMEDRIVE',
  'HOMEPATH',
] as const;

export const usesNullConfigEnvironment = (env: NodeJS.ProcessEnv): boolean => {
  for (const [name, value] of Object.entries(env)) {
    if (!['GIT_CONFIG_GLOBAL', 'HOME', 'USERPROFILE', 'XDG_CONFIG_HOME'].includes(name.toUpperCase())) continue;
    if (isString(value) && NULL_DEVICE_PATTERN.test(value)) return true;
  }
  return false;
};

export const nullConfigEnvironmentContext = (env: NodeJS.ProcessEnv): string => {
  const entries: string[] = [];
  for (const name of CONFIG_CONTEXT_NAMES) {
    const value = env[name];
    if (isString(value)) entries.push(`${name}=${value}`);
  }
  return entries.join(' ');
};

export const logNullConfigGitFailure = ({
  binary = 'git',
  cwd,
  args,
  env,
  result,
  secrets = [],
}: {
  binary?: string;
  cwd: string | undefined;
  args: readonly string[];
  env: NodeJS.ProcessEnv;
  result: { code: number | null; signal: NodeJS.Signals | null; stdout?: unknown; stderr?: unknown };
  secrets?: (string | undefined)[];
}) => {
  if (!usesNullConfigEnvironment(env)) return;
  const redaction = { secrets: secrets.filter((value): value is string => Boolean(value)) };
  const command = redactGitText([binary, ...args].join(' '), redaction);
  const context = redactGitText(nullConfigEnvironmentContext(env), redaction);
  const location = redactGitText(cwd ?? '', redaction);
  const output = redactGitText(`${String(result.stderr ?? '')}\n${String(result.stdout ?? '')}`.trim(), redaction);
  console.warn(
    `Git command failed with a null-configured environment (exit ${result.code ?? result.signal ?? 'unknown'}): ${command}`
    + ` (cwd: ${location}; env: ${context})${output ? ` — ${output}` : ''}`,
  );
};
