import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { withoutInjectedEnv } from '../injected-env.js';
import { resolveWebAgentRuntime } from '../../../scripts/standalone-loader.mjs';
import type { OmpCommandContext } from './index.js';

const CODING_AGENT = '@oh-my-pi/pi-coding-agent';

const ManifestSchema = z.looseObject({
  bunVersion: z.string().optional(),
  packages: z.array(z.looseObject({
    name: z.string().optional(),
    version: z.string().optional(),
  })).optional(),
});

export const resolveBundledOmpCliEntry = (runtimeRoot: string): string =>
  path.join(runtimeRoot, 'cli', 'dist', 'cli.js');

export type HostAgentRuntime = NonNullable<ReturnType<typeof resolveWebAgentRuntime>>;

export type HostAgentRuntimeResolver = () => HostAgentRuntime | null;

export interface HostOmpCommandContextOptions {
  env?: NodeJS.ProcessEnv | undefined;
  homeDir?: string | undefined;
  platform?: NodeJS.Platform | undefined;
  appUpdateMessage?: string | undefined;
  resolveRuntime?: HostAgentRuntimeResolver | undefined;
  desktopRuntime?: boolean | undefined;
}

export const buildHostOmpCommandContext = (options: HostOmpCommandContextOptions = {}): OmpCommandContext | null => {
  const resolveRuntime = options.resolveRuntime ?? (() => resolveWebAgentRuntime());
  let runtime: HostAgentRuntime | null;
  try {
    runtime = resolveRuntime();
  } catch {
    return null;
  }
  if (!runtime) return null;
  const manifest = ManifestSchema.parse(runtime.manifest);
  const version = manifest.packages?.find((item) => item.name === CODING_AGENT)?.version?.trim();
  const bunVersion = manifest.bunVersion?.trim() || 'unknown';
  const rawEnv = options.env ?? process.env;
  const env = withoutInjectedEnv(rawEnv);
  const desktopRuntime = options.desktopRuntime ?? rawEnv.OHPICHAMBER_RUNTIME === 'desktop';
  const context: OmpCommandContext = {
    platform: options.platform ?? process.platform,
    env,
    homeDir: options.homeDir ?? os.homedir(),
    runtime: {
      bunPath: runtime.bunPath,
      cliEntry: resolveBundledOmpCliEntry(runtime.root),
      version: version && version.length > 0 ? version : 'unknown',
      id: `omp-${version && version.length > 0 ? version : 'unknown'}-bun${bunVersion}`,
      stable: !desktopRuntime,
    },
  };
  const appUpdateMessage = options.appUpdateMessage;
  if (appUpdateMessage !== undefined && appUpdateMessage.length > 0) {
    context.appUpdateMessage = appUpdateMessage;
  }
  return context;
};
