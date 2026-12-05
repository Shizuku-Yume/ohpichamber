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
  inheritedEnv,
  runGit,
}: {
  directory: string;
  error: unknown;
  inheritedEnv: NodeJS.ProcessEnv;
  runGit: ProbeRun;
}): Promise<boolean> => {
  const env = {
    ...inheritedEnv,
    GIT_TERMINAL_PROMPT: '0',
    GIT_ALLOW_PROTOCOL: '',
    GIT_NO_LAZY_FETCH: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
  };
  const deadline = Date.now() + PROBE_TIMEOUT_MS;
  const probe = {
    raw: async (args: string[]) => {
      const result = await runGit({ cwd: directory, args, env, deadline });
      if (result.code !== 0 || result.cancelled || result.timedOut) {
        throw new Error('Git rebase state probe failed');
      }
      return result.stdout;
    },
  };
  const resolution = await resolveSequencerFailure(probe, directory, 'rebase', error);
  return resolution.outcome !== 'error';
};
