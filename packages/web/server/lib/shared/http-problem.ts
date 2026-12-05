import { z } from 'zod';
import { HostProblemDetailsSchema, type HostProblemCode, type HostProblemDetails } from '@ohpichamber/agent-contract';
import type { Request, Response } from './http-contracts.js';

export type HostProblemTitle = 'Host request failed' | 'Host operation failed';

export interface HostProblemOptions {
  title?: HostProblemTitle;
  details?: HostProblemDetails['details'];
}

export const problem = (res: Response, status: number, code: HostProblemCode, detail: string, options?: HostProblemOptions): Response => {
  res.header('Cache-Control', 'no-store');
  const input: HostProblemDetails = {
    type: `urn:ohpichamber:problem:${code}`,
    title: options?.title ?? 'Host request failed',
    status,
    detail,
    code,
    retryable: status >= 500,
  };
  if (options?.details !== undefined) input.details = options.details;
  const body = HostProblemDetailsSchema.parse(input);
  return res.status(status).type('application/problem+json').json(body);
};

export const operationFailedProblem = (res: Response, detail: string): Response => (
  problem(res, 500, 'OPERATION_FAILED', detail, { title: 'Host operation failed' })
);

export const reasonProblem = (res: Response, status: number, detail: string, reason: string): Response => (
  problem(res, status, problemCodeForStatus(status), detail, { details: { reason } })
);

export const operationReasonProblem = (res: Response, status: number, detail: string, reason: string): Response => (
  problem(res, status, problemCodeForStatus(status), detail, { title: 'Host operation failed', details: { reason } })
);
export const problemCodeForStatus = (status: number): HostProblemCode => {
  if (status === 400) return 'INVALID_REQUEST';
  if (status === 401) return 'UNAUTHORIZED';
  if (status === 403) return 'FORBIDDEN';
  if (status === 404) return 'NOT_FOUND';
  if (status === 409) return 'CONFLICT';
  if (status === 413) return 'PAYLOAD_TOO_LARGE';
  if (status === 415) return 'UNSUPPORTED_MEDIA_TYPE';
  if (status === 422) return 'UNPROCESSABLE_CONTENT';
  if (status === 503) return 'SERVICE_UNAVAILABLE';
  if (status >= 500) return 'OPERATION_FAILED';
  return 'INVALID_REQUEST';
};
const controlFieldsSchema = z.object({
  statusCode: z.unknown().optional(),
  status: z.unknown().optional(),
  message: z.unknown().optional(),
}).loose();
const controlProblemStatusSchema = z.number().int().min(400).max(599);
const nonEmptyMessageSchema = z.string().min(1);

export interface ControlProblemOptions {
  typeErrorStatus?: number;
}

export const controlErrorProblem = (res: Response, cause: unknown, fallback: string, options?: ControlProblemOptions): Response => {
  const parsed = controlFieldsSchema.safeParse(cause);
  const fields = parsed.success ? parsed.data : {};
  const ranged = controlProblemStatusSchema.safeParse(fields.statusCode ?? fields.status).data;
  const typeErrorStatus = cause instanceof TypeError && options?.typeErrorStatus !== undefined ? options.typeErrorStatus : undefined;
  const status = typeErrorStatus ?? ranged ?? 500;
  const message = nonEmptyMessageSchema.safeParse(fields.message).data;
  return problem(res, status, problemCodeForStatus(status), message ?? fallback, status >= 500 ? { title: 'Host operation failed' } : undefined);
};

const pathSegmentSchema = z.union([z.string(), z.number().int()]);

const invalidInputProblem = (res: Response, error: z.ZodError): Response => {
  const issue = error.issues[0];
  const segments: string[] = [];
  if (issue) {
    for (const segment of issue.path) {
      const parsed = pathSegmentSchema.safeParse(segment);
      if (parsed.success) segments.push(String(parsed.data));
    }
  }
  if (segments.length === 0) return problem(res, 400, 'INVALID_REQUEST', issue?.message ?? 'The request input is invalid');
  return problem(res, 400, 'INVALID_REQUEST', issue?.message ?? 'The request input is invalid', {
    details: { path: segments.join('.') },
  });
};

export const parseBody = <T>(schema: z.ZodType<T>, req: Request, res: Response): T | undefined => {
  const parsed = schema.safeParse(req.body);
  if (parsed.success) return parsed.data;
  invalidInputProblem(res, parsed.error);
  return undefined;
};

export const parseQuery = <T>(schema: z.ZodType<T>, req: Request, res: Response): T | undefined => {
  const parsed = schema.safeParse(req.query);
  if (parsed.success) return parsed.data;
  invalidInputProblem(res, parsed.error);
  return undefined;
};
