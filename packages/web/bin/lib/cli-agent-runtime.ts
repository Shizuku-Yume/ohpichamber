import fs from 'fs';
import path from 'path';
import { installAgentRuntime, installedAgentRuntimeRoot, type AgentRuntimeInstallProgress } from '../../scripts/agent-runtime-install.mjs';
import { createProgress, shouldRenderHumanOutput, type OutputOptions } from '../cli-output.js';

const PROGRESS_STEPS = 100;
const megabytes = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(0)} MB`;

interface AgentRuntimeInstallDependencies {
  packageRoot: string;
  setCancelCleanup: (handler: (() => Promise<void>) | null) => void;
}

// npm installs carry only an index of per-platform runtimes; the first server
// start downloads this version's runtime into the data directory.
export async function installAgentRuntimeForCli(
  options: OutputOptions,
  { packageRoot, setCancelCleanup }: AgentRuntimeInstallDependencies,
): Promise<void> {
  const target = installedAgentRuntimeRoot(packageRoot);
  if (!target || fs.existsSync(path.join(target, 'manifest.json'))) return;
  const human = shouldRenderHumanOutput(options);
  const bar = await createProgress(options, { max: PROGRESS_STEPS, style: 'heavy' });
  let shownSteps = 0;
  let started = false;
  const onProgress = (progress: AgentRuntimeInstallProgress) => {
    if (progress.phase === 'extract') {
      bar?.message('Unpacking the Agent runtime');
      return;
    }
    if (!started) {
      started = true;
      const line = `Downloading the Agent runtime (${megabytes(progress.total)}) from ${progress.source}`;
      if (bar) bar.start(line);
      else if (human) console.log(line);
      return;
    }
    if (!bar) return;
    const steps = Math.floor((progress.received / progress.total) * PROGRESS_STEPS);
    if (steps > shownSteps) {
      bar.advance(steps - shownSteps, `Downloading the Agent runtime (${megabytes(progress.received)} of ${megabytes(progress.total)})`);
      shownSteps = steps;
    }
  };

  const controller = new AbortController();
  const install = installAgentRuntime({ packageRoot, signal: controller.signal, onProgress });
  setCancelCleanup(async () => {
    controller.abort();
    await install.catch(() => undefined);
  });
  try {
    const result = await install;
    // Another start installed it while this one downloaded.
    if (result.status !== 'installed') {
      bar?.stop('Agent runtime ready');
      return;
    }
    const line = `Agent runtime installed in ${result.root}`;
    if (bar) bar.stop(line);
    else if (human) console.log(line);
  } catch (error) {
    // Ctrl+C: the SIGINT handler awaits this install's cleanup and exits 130.
    if (controller.signal.aborted) await new Promise(() => undefined);
    bar?.error('Agent runtime download failed');
    throw error;
  } finally {
    setCancelCleanup(null);
  }
}
