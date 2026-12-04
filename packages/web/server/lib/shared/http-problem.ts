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
