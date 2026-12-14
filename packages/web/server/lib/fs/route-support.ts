import { z } from 'zod';

import { redactGitText } from '../git/redaction.js';
import type { Response } from '../shared/http-contracts.js';
import { problem } from '../shared/http-problem.js';

export const nonEmptyString = z.string().min(1).refine((value) => value.trim().length > 0, { message: 'Must not be empty' });

const hasErrorFields = (value: unknown): value is {
  message?: unknown; code?: unknown; status?: unknown; uploadTooLarge?: unknown;
} => value !== null && value !== undefined;

export const errorFields = (cause: unknown) => hasErrorFields(cause) ? cause : undefined;

export const isErrorObject = (value: unknown): value is { code?: unknown; uploadTooLarge?: unknown } =>
  Boolean(value && typeof value === 'object');

export const isOsPermissionError = (error: unknown): error is { code: 'EACCES' | 'EPERM' } => Boolean(
  error
  && typeof error === 'object'
  && (errorFields(error)?.code === 'EACCES' || errorFields(error)?.code === 'EPERM')
);

export const sendOsPermissionDenied = (res: Response, message: string) => (
  problem(res, 403, 'FORBIDDEN', message, { details: { reason: 'os-permission' } })
);

export const logUnexpected = <Cause>(context: string, cause: Cause) => {
  console.error(context, redactGitText(cause));
};
