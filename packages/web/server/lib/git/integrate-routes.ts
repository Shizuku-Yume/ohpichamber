import { z } from 'zod';
import { isPlainObject } from '../shared/guards.js';
import { parseBody, problem } from '../shared/http-problem.js';
import { runAsUserAction } from '../environment/refresh-scope.js';
import type { Application } from '../shared/http-contracts.js';
import type { GitRouteContext } from './route-support.js';

const integrateBodySchema = z.looseObject({});

export function registerGitIntegrateRoutes(app: Application, { lib, logRedacted }: GitRouteContext) {
  const handleIntegrateAction = <Result>(action: string, detail: string, loadHandler: () => Promise<(body: z.infer<typeof integrateBodySchema>) => Promise<Result>>) => {
    app.post(`/api/git/integrate/${action}`, async (req, res) => {
      const body = parseBody(integrateBodySchema, req, res);
      if (!body) return;
      try {
        const handler = await loadHandler();
        const result = await handler(body);
        res.json(result);
      } catch (error) {
        logRedacted(`Failed to run git integrate ${action}`, error);
        problem(res, 400, 'INVALID_REQUEST', detail);
      }
    });
  };

  handleIntegrateAction('plan', 'The integration plan could not be computed.', async () => {
    return (body) => lib.computeIntegratePlan(body);
  });

  handleIntegrateAction('conflict-details', 'The integration conflict details could not be read.', async () => {
    return (body) => lib.getIntegrateConflictDetails(body.tempWorktreePath);
  });

  handleIntegrateAction('conflicts', 'The integration conflicts could not be listed.', async () => {
    return (body) => lib.listIntegrateConflicts(body.directory);
  });
  handleIntegrateAction('cherry-pick-status', 'The integration status could not be read.', async () => {
    return (body) => lib.isIntegrateInProgress(body.tempWorktreePath);
  });

  handleIntegrateAction('run', 'The integration could not run.', async () => {
    return (body) => runAsUserAction(() => lib.integrateWorktreeCommits(isPlainObject(body.plan) ? body.plan : undefined));
  });

  handleIntegrateAction('abort', 'The integration could not be aborted.', async () => {
    return (body) => lib.abortIntegrate(isPlainObject(body.state) ? body.state : undefined);
  });

  handleIntegrateAction('continue', 'The integration could not continue.', async () => {
    return (body) => runAsUserAction(() => lib.continueIntegrate(isPlainObject(body.state) ? body.state : undefined));
  });
}
