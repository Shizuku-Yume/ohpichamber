import express from 'express';
import { OHPICHAMBER_PROJECT_ACTIONS_ACTIONS } from './actions.js';
import { asControlError } from './error.js';
import type { JsonObject as ContractJsonObject } from '@ohpichamber/agent-contract';
import type { JsonValue } from '../shared/json-values.js';
import { parseJsonObject } from '../shared/json-values.js';
import { isString } from '../shared/object-guards.js';
import type { Application } from '../shared/http-contracts.js';
import { problem, problemCodeForStatus } from '../shared/http-problem.js';
import type { ControlInput, ControlOptions } from './contracts.js';
import type { createLaterPages } from './later-pages.js';
import type { PageAnswerInput } from './render-page.js';
import type { SecretAnswerInput } from './secret-request.js';

export type ControlProblemDetails = ContractJsonObject;

export interface ControlRouteService {
  execute: (
    action: string,
    input: ControlInput,
    contextDirectory?: ControlInput['directory'],
    options?: ControlOptions,
  ) => Promise<JsonValue | object | undefined>;
  answerPage: (input: PageAnswerInput) => Promise<{ answered: boolean }>;
  secretFields: (input: Pick<SecretAnswerInput, 'sessionId' | 'callId'>) => {
    fields: string[];
    reused: string[];
  };
  answerSecret: (input: SecretAnswerInput) => Promise<{ status: string }>;
}
export interface OhPiChamberControlRoutesDependencies {
  controlService: ControlRouteService;
  laterPages?: Pick<ReturnType<typeof createLaterPages>, 'load' | 'snapshot'> | null;
}

const AGENT_TOOL_ONLY_ACTIONS = new Map<string, string>([
  ...OHPICHAMBER_PROJECT_ACTIONS_ACTIONS.map((action): [string, string] => [action, 'ohpichamber_actions']),
]);

export const registerOhPiChamberControlRoutes = (
  app: Application,
  { controlService, laterPages = null }: OhPiChamberControlRoutesDependencies,
): void => {
  app.post('/api/ohpichamber/control', express.json({ limit: '1mb' }), async (req, res) => {
    const controller = new AbortController();
    const abortOnDisconnect = () => {
      if (!res.writableEnded) controller.abort();
    };
    req.once('aborted', abortOnDisconnect);
    res.once('close', abortOnDisconnect);
    try {
      const body = parseJsonObject(req.body) ?? {};
      const action = isString(body.action) ? body.action : '';
      const agentTool = AGENT_TOOL_ONLY_ACTIONS.get(action);
      if (agentTool) {
        return problem(res, 403, 'FORBIDDEN', `${action} is available only to agents through the ${agentTool} tool`);
      }
      const input: ControlInput = parseJsonObject(body.input) ?? {};
      const data = await controlService.execute(action, input, body.contextDirectory, { signal: controller.signal });
      return res.json(data);
    } catch (error) {
      const controlError = asControlError(error, 'OhPiChamber control action failed');
      const details: ContractJsonObject = {};
      if (controlError.partial === true) {
        details.partial = true;
        if (controlError.partialAction !== undefined) details.partialAction = controlError.partialAction;
        if (controlError.sessionId !== undefined) details.sessionId = controlError.sessionId;
        if (controlError.directory !== undefined) details.directory = controlError.directory;
      }
      const status = Number(controlError.statusCode) || 500;
      const options: Parameters<typeof problem>[4] = {};
      if (status >= 500) options.title = 'Host operation failed';
      if (Object.keys(details).length > 0) options.details = details;
      return problem(res, status, problemCodeForStatus(status), controlError.message, options);
    } finally {
      req.off('aborted', abortOnDisconnect);
      res.off('close', abortOnDisconnect);
    }
  });

  app.post('/api/ohpichamber/render/answer', express.json({ limit: '64kb' }), async (req, res) => {
    try {
      return res.json(await controlService.answerPage(parseJsonObject(req.body ?? {}) ?? {}));
    } catch (error) {
      const controlError = asControlError(error, 'Could not deliver the answer');
      const status = Number(controlError.statusCode) || 500;
      return problem(res, status, problemCodeForStatus(status), controlError.message, status >= 500 ? { title: 'Host operation failed' } : undefined);
    }
  });

  app.get('/api/ohpichamber/render/later', async (_req, res) => {
    if (!laterPages) return problem(res, 503, problemCodeForStatus(503), 'This server cannot keep pages open for a later answer', { title: 'Host operation failed' });
    try {
      await laterPages.load();
      return res.json(laterPages.snapshot());
    } catch (error) {
      const controlError = asControlError(error, 'Could not read the pages');
      const status = Number(controlError.statusCode) || 500;
      return problem(res, status, problemCodeForStatus(status), controlError.message, status >= 500 ? { title: 'Host operation failed' } : undefined);
    }
  });

  app.get('/api/ohpichamber/secret/fields', (req, res) => {
    try {
      res.set('Cache-Control', 'no-store');
      return res.json(controlService.secretFields(parseJsonObject(req.query ?? {}) ?? {}));
    } catch (error) {
      const controlError = asControlError(error, 'Could not read the secret card');
      const status = Number(controlError.statusCode) || 500;
      return problem(res, status, problemCodeForStatus(status), controlError.message, status >= 500 ? { title: 'Host operation failed' } : undefined);
    }
  });

  const parseSecretAnswer = express.json({ limit: '512kb' });
  app.post('/api/ohpichamber/secret/answer', (req, res, next) => {
    parseSecretAnswer(req, res, (error) => {
      if (error) return problem(res, 400, 'INVALID_REQUEST', 'The secret answer must be valid JSON within 512kb');
      return next();
    });
  }, async (req, res) => {
    try {
      return res.json(await controlService.answerSecret(parseJsonObject(req.body ?? {}) ?? {}));
    } catch (error) {
      const controlError = asControlError(error, 'Could not save the secret');
      const status = Number(controlError.statusCode) || 500;
      return problem(res, status, problemCodeForStatus(status), controlError.message, status >= 500 ? { title: 'Host operation failed' } : undefined);
    }
  });
};
