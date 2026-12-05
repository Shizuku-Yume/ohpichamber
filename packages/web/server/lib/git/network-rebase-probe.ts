import { resolveSequencerFailure } from './conflict-classification.js';

type ProbeRunResult = {
  code: number | null;
  cancelled: boolean;
  timedOut: boolean;
  stdout: string;
};

type ProbeRun = (options: {
  cwd: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  deadline: number;
}) => Promise<ProbeRunResult>;

const PROBE_TIMEOUT_MS = 5_000;

export const probePullRebaseConflict = async ({
  directory,
  error,
  integrationEnv,
  runGit,
}: {
  directory: string;
  error: unknown;
  integrationEnv: NodeJS.ProcessEnv;
  runGit: ProbeRun;
}): Promise<boolean> => {
  const env = {
    ...integrationEnv,
    GIT_TERMINAL_PROMPT: '0',
    GIT_ALLOW_PROTOCOL: '',
    GIT_NO_LAZY_FETCH: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
  };
  const deadline = Date.now() + PROBE_TIMEOUT_MS;
  const failures: string[] = [];
  const probe = {
    raw: async (args: string[]) => {
      const result = await runGit({ cwd: directory, args, env, deadline });
      if (result.code !== 0 || result.cancelled || result.timedOut) {
        const detail = `git ${args.join(' ')} exited ${result.code ?? 'without a code'} in ${directory}`;
        if (!failures.includes(detail)) failures.push(detail);
        throw new Error(`Git rebase state probe failed: ${detail}`);
      }
      return result.stdout;
    },
  };
  const resolution = await resolveSequencerFailure(probe, directory, 'rebase', error);
  if (failures.length > 0 && resolution.outcome === 'error') {
    console.warn('Git pull rebase state could not be probed; the result is classified by the rebase output alone:', failures[0]);
  }
  return resolution.outcome !== 'error';
};
