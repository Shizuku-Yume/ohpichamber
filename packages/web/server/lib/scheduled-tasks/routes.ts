import { z } from 'zod';
import { asNonEmptyString } from '../shared/guards.js';
import { randomUUID } from 'node:crypto';
import { controlErrorFields, type ControlErrorFields } from '../ohpichamber-control/error.js';
import { problem, problemCodeForStatus } from '../shared/http-problem.js';
import type { JsonValue } from '../shared/json-values.js';
import { JsonValueSchema, type JsonObject as ContractJsonObject } from '@ohpichamber/agent-contract';
import type { Application, Request, Response } from '../shared/http-contracts.js';
import type { createScheduledTasksRuntime } from './runtime.js';
import type { createProjectConfigRuntime } from '../projects/project-config.js';
import type { ScheduledTaskServiceDependencies } from './service.js';
import type { createNotificationEmitterRuntime } from '../notifications/emitter-runtime.js';

export interface ScheduledTaskEventClient extends Response {
  ohpichamberBrowserCapable?: boolean;
  ohpichamberConnectionId?: string;
}

export interface ScheduledTaskRouteDependencies extends ScheduledTaskServiceDependencies {
  projectConfigRuntime: ReturnType<typeof createProjectConfigRuntime>;
  scheduledTasksRuntime: ReturnType<typeof createScheduledTasksRuntime>;
  getOhPiChamberEventClients: () => Set<ScheduledTaskEventClient>;
  writeSseEvent: ReturnType<typeof createNotificationEmitterRuntime>['writeSseEvent'];
  scheduledTaskService?: ReturnType<typeof createScheduledTaskService>;
}

interface TaskRequestBody {
  task?: unknown;
  candidates?: unknown;
  enabled?: JsonValue;
}

const isStatusCode = (value: unknown): value is number => Number.isInteger(value);
const isTaskBody = (value: unknown): value is TaskRequestBody => Boolean(value) && typeof value === 'object';
const parseProjectID = (req: Request) => asNonEmptyString(req?.params?.projectId);
const parseTaskID = (req: Request) => asNonEmptyString(req?.params?.taskId);

const controlErrorDetails = (fields: ControlErrorFields): ContractJsonObject | undefined => {
  const details: ContractJsonObject = {};
  const busy = fields.busy === 'running' || fields.busy === 'queued' ? fields.busy : undefined;
  if (busy) details.busy = busy;
  const task = JsonValueSchema.safeParse(fields.task);
  if (task.success && task.data !== undefined) details.task = task.data;
  return Object.keys(details).length > 0 ? details : undefined;
};

const respondControlError = (res: Response, fields: ControlErrorFields): Response => {
  // SAFETY: callers only invoke this after isStatusCode(fields.statusCode) confirms an integer status code.
  const status = fields.statusCode as number;
  const parsedMessage = z.string().trim().min(1).safeParse(fields.message);
  const message = parsedMessage.success ? parsedMessage.data : 'The scheduled task request was refused';
  return problem(res, status, problemCodeForStatus(status), message, { details: controlErrorDetails(fields) });
};

const failOperation = (res: Response, detail: string): Response =>
  problem(res, 500, 'OPERATION_FAILED', detail, { title: 'Host operation failed' });

export const registerScheduledTaskRoutes = (app: Application, dependencies: ScheduledTaskRouteDependencies) => {
  const {
    scheduledTasksRuntime,
    getOhPiChamberEventClients,
    writeSseEvent,
    scheduledTaskService = createScheduledTaskService(dependencies),
  } = dependencies;

  app.get('/api/projects/:projectId/scheduled-tasks', async (req, res) => {
    const projectID = parseProjectID(req);
    if (!projectID) {
      return problem(res, 400, 'INVALID_REQUEST', 'projectId is required');
    }

    try {
      const tasks = await scheduledTaskService.list(projectID);
      return res.json({ tasks });
    } catch (error) {
      const fields = controlErrorFields(error);
      if (isStatusCode(fields?.statusCode)) return respondControlError(res, fields);
      console.error('[ScheduledTasks] failed to load tasks:', error);
      return failOperation(res, 'Failed to load scheduled tasks');
    }
  });

  app.put('/api/projects/:projectId/scheduled-tasks', async (req, res) => {
    const projectID = parseProjectID(req);
    if (!projectID) {
      return problem(res, 400, 'INVALID_REQUEST', 'projectId is required');
    }

    const taskInput = isTaskBody(req.body) ? req.body.task : null;
    if (!isTaskBody(taskInput)) {
      return problem(res, 400, 'INVALID_REQUEST', 'task payload is required');
    }

    try {
      return res.json(await scheduledTaskService.upsert(projectID, taskInput));
    } catch (error) {
      const fields = controlErrorFields(error);
      if (isStatusCode(fields?.statusCode)) return respondControlError(res, fields);
      const message = error instanceof Error ? error.message : '';
      if (message.toLowerCase().includes('required') || message.toLowerCase().includes('invalid')) {
        return problem(res, 400, 'INVALID_REQUEST', message);
      }
      console.error('[ScheduledTasks] failed to save task:', error);
      return failOperation(res, 'Failed to save scheduled task');
    }
  });

  app.post('/api/projects/:projectId/scheduled-tasks/targets/eligible', async (req, res) => {
    const projectID = parseProjectID(req);
    if (!projectID) {
      return problem(res, 400, 'INVALID_REQUEST', 'projectId is required');
    }
    const body: TaskRequestBody | undefined = req.body == null ? undefined : Object(req.body);
    const candidates = req.body && Array.isArray(body?.candidates) ? body.candidates : null;
    if (!candidates || candidates.length > 500) {
      return problem(res, 400, 'INVALID_REQUEST', 'candidates must be an array of at most 500 entries');
    }
    if (!scheduledTasksRuntime?.listEligibleTargets) {
      return problem(res, 503, 'SERVICE_UNAVAILABLE', 'Eligible target resolution is unavailable');
    }

    try {
      const eligible = await scheduledTasksRuntime.listEligibleTargets(projectID, candidates);
      return res.json({ eligible });
    } catch (error) {
      const fields = controlErrorFields(error);
      if (isStatusCode(fields?.statusCode)) return respondControlError(res, fields);
      console.error('[ScheduledTasks] failed to resolve eligible targets:', error);
      return failOperation(res, 'Failed to resolve eligible targets');
    }
  });

  app.delete('/api/projects/:projectId/scheduled-tasks/:taskId', async (req, res) => {
    const projectID = parseProjectID(req);
    const taskID = parseTaskID(req);
    if (!projectID) {
      return problem(res, 400, 'INVALID_REQUEST', 'projectId is required');
    }
    if (!taskID) {
      return problem(res, 400, 'INVALID_REQUEST', 'taskId is required');
    }

    try {
      return res.json({ tasks: await scheduledTaskService.remove(projectID, taskID) });
    } catch (error) {
      const fields = controlErrorFields(error);
      if (isStatusCode(fields?.statusCode)) return respondControlError(res, fields);
      console.error('[ScheduledTasks] failed to delete task:', error);
      return failOperation(res, 'Failed to delete scheduled task');
    }
  });

  app.patch('/api/projects/:projectId/scheduled-tasks/:taskId/loop-file', async (req, res) => {
    const projectID = parseProjectID(req);
    const taskID = parseTaskID(req);
    if (!projectID) return problem(res, 400, 'INVALID_REQUEST', 'projectId is required');
    if (!taskID) return problem(res, 400, 'INVALID_REQUEST', 'taskId is required');
    try {
      const body: TaskRequestBody | undefined = req.body == null ? undefined : Object(req.body);
      const task = await scheduledTaskService.setLoopEnabled(projectID, taskID, body?.enabled);
      return res.json({ task });
    } catch (error) {
      const fields = controlErrorFields(error);
      if (isStatusCode(fields?.statusCode)) return respondControlError(res, fields);
      console.error('[ScheduledTasks] failed to update loop file:', error);
      return failOperation(res, 'Failed to update loop file');
    }
  });

  app.delete('/api/projects/:projectId/scheduled-tasks/:taskId/loop-file', async (req, res) => {
    const projectID = parseProjectID(req);
    const taskID = parseTaskID(req);
    if (!projectID) return problem(res, 400, 'INVALID_REQUEST', 'projectId is required');
    if (!taskID) return problem(res, 400, 'INVALID_REQUEST', 'taskId is required');
    try {
      return res.json({ tasks: await scheduledTaskService.removeLoopFile(projectID, taskID) });
    } catch (error) {
      const fields = controlErrorFields(error);
      if (isStatusCode(fields?.statusCode)) return respondControlError(res, fields);
      console.error('[ScheduledTasks] failed to delete loop file:', error);
      return failOperation(res, 'Failed to delete loop file');
    }
  });

  app.post('/api/projects/:projectId/scheduled-tasks/:taskId/run', async (req, res) => {
    const projectID = parseProjectID(req);
    const taskID = parseTaskID(req);
    if (!projectID) {
      return problem(res, 400, 'INVALID_REQUEST', 'projectId is required');
    }
    if (!taskID) {
      return problem(res, 400, 'INVALID_REQUEST', 'taskId is required');
    }

    try {
      return res.json({ ok: true, ...await scheduledTaskService.run(projectID, taskID) });
    } catch (error) {
      const fields = controlErrorFields(error);
      if (isStatusCode(fields?.statusCode)) return respondControlError(res, fields);
      console.error('[ScheduledTasks] failed to run task:', error);
      return failOperation(res, 'Failed to run scheduled task');
    }
  });

  app.get('/api/ohpichamber/scheduled-tasks/status', async (_req, res) => {
    try {
      return res.json(await scheduledTaskService.status());
    } catch (error) {
      console.error('[ScheduledTasks] failed to resolve scheduled task status:', error);
      return failOperation(res, 'Failed to resolve scheduled task status');
    }
  });

  app.get('/api/ohpichamber/events', (req, res) => {
    const client: ScheduledTaskEventClient = res;
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    client.ohpichamberBrowserCapable = req.query?.browser === '1';
    client.ohpichamberConnectionId = randomUUID();

    const clients = getOhPiChamberEventClients();
    clients.add(res);

    try {
      writeSseEvent(res, {
        type: 'ohpichamber:event-stream-ready',
        properties: {
          connectedAt: Date.now(),
          connectionId: client.ohpichamberConnectionId,
        },
      });
    } catch {
      void 0;
    }

    const heartbeat = setInterval(() => {
      try {
        writeSseEvent(res, {
          type: 'ohpichamber:heartbeat',
          properties: {
            timestamp: Date.now(),
          },
        });
      } catch {
        clearInterval(heartbeat);
        clients.delete(res);
      }
    }, 25_000);

    req.on('close', () => {
      clearInterval(heartbeat);
      clients.delete(res);
    });
  });
};
import { createScheduledTaskService } from './service.js';
