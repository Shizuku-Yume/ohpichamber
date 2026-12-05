import { z } from 'zod';
import { isString } from '../shared/guards.js';
import type { JsonObject } from '@ohpichamber/agent-contract';
import { problem, problemCodeForStatus } from '../shared/http-problem.js';
import { redactSensitiveText } from './url-redaction.js';
import type { Response } from '../shared/http-contracts.js';

const optionalText = z.union([z.string(), z.undefined()]).catch(undefined);
const optionalJsonValue = z.union([z.json(), z.undefined()]).catch(undefined);
const optionalInt = z.union([z.number().int(), z.undefined()]).catch(undefined);
const responseStatusSchema = z.union([z.number().int().min(400).max(599), z.undefined()]).catch(undefined);
const optionalUpstreamStatus = z.union([z.number().int().min(100).max(599), z.undefined()]).catch(undefined);
const optionalBoolean = z.union([z.boolean(), z.undefined()]).catch(undefined);

const upstreamResponseSchema = z.looseObject({
  status: optionalUpstreamStatus,
});
const sourceControlResponseSchema = z.looseObject({
  status: optionalUpstreamStatus,
  body: z.unknown(),
});
const sourceControlIdentitySchema = z.looseObject({
  provider: optionalText,
  instance: z.unknown(),
  accountId: z.unknown(),
});
const operationErrorSchema = z.looseObject({
  code: optionalText,
  message: optionalText,
  kind: optionalText,
  status: responseStatusSchema,
  statusCode: optionalInt,
  current: optionalJsonValue,
  reason: optionalJsonValue,
  alias: optionalJsonValue,
  response: z.union([upstreamResponseSchema, z.undefined()]).catch(undefined),
  sourceControlResponse: z.union([sourceControlResponseSchema, z.undefined()]).catch(undefined),
  sourceControlIdentity: z.union([sourceControlIdentitySchema, z.undefined()]).catch(undefined),
  sourceControlAccountUnavailable: optionalBoolean,
  sourceControlAuthUnknown: optionalBoolean,
  sourceControlPersistedAccount: optionalBoolean,
  sourceControlServiceLogin: optionalBoolean,
}).catch({});

export interface OperationError {
  code?: string | undefined;
  message?: string | undefined;
  kind?: string | undefined;
  status?: number | undefined;
  statusCode?: number | undefined;
  current?: JsonObject[string] | undefined;
  reason?: JsonObject[string] | undefined;
  alias?: JsonObject[string] | undefined;
  response?: { status?: number | undefined } | undefined;
  sourceControlResponse?: { status?: number | undefined; body?: unknown } | undefined;
  sourceControlIdentity?: { provider?: string | undefined; instance?: unknown; accountId?: unknown } | undefined;
  sourceControlAccountUnavailable?: boolean | undefined;
  sourceControlAuthUnknown?: boolean | undefined;
  sourceControlPersistedAccount?: boolean | undefined;
  sourceControlServiceLogin?: boolean | undefined;
}

export const operationError = (cause: unknown): OperationError | undefined => {
  if (cause === null || cause === undefined) return undefined;
  const parsed = operationErrorSchema.parse(cause);
  const fields: OperationError = {};
  if (parsed.code !== undefined) fields.code = parsed.code;
  if (parsed.message !== undefined) fields.message = parsed.message;
  if (parsed.kind !== undefined) fields.kind = parsed.kind;
  if (parsed.status !== undefined) fields.status = parsed.status;
  if (parsed.statusCode !== undefined) fields.statusCode = parsed.statusCode;
  if (parsed.current !== undefined) fields.current = parsed.current;
  if (parsed.reason !== undefined) fields.reason = parsed.reason;
  if (parsed.alias !== undefined) fields.alias = parsed.alias;
  if (parsed.response !== undefined) fields.response = parsed.response;
  if (parsed.sourceControlResponse !== undefined) fields.sourceControlResponse = parsed.sourceControlResponse;
  if (parsed.sourceControlIdentity !== undefined) fields.sourceControlIdentity = parsed.sourceControlIdentity;
  if (parsed.sourceControlAccountUnavailable !== undefined) fields.sourceControlAccountUnavailable = parsed.sourceControlAccountUnavailable;
  if (parsed.sourceControlAuthUnknown !== undefined) fields.sourceControlAuthUnknown = parsed.sourceControlAuthUnknown;
  if (parsed.sourceControlPersistedAccount !== undefined) fields.sourceControlPersistedAccount = parsed.sourceControlPersistedAccount;
  if (parsed.sourceControlServiceLogin !== undefined) fields.sourceControlServiceLogin = parsed.sourceControlServiceLogin;
  return fields;
};

export const hasCodePrefix = (error: OperationError | undefined, prefix: string): boolean => error?.code?.startsWith(prefix) === true;

export const problemTitle = (status: number): 'Host operation failed' | 'Host request failed' => (
  status >= 500 ? 'Host operation failed' : 'Host request failed'
);

export const errorDetail = (message: string | undefined, fallback = '', status?: number): string => {
  if (status !== undefined && status >= 500) return fallback || 'Source control request failed';
  return message || fallback || 'Source control request failed';
};

const causeLogText = (cause: unknown): string => {
  try {
    if (cause instanceof Error) return `${cause.name}: ${cause.message}`;
    const fields = operationError(cause);
    if (fields?.message) return fields.message;
    return String(cause);
  } catch {
    return '(unprintable error)';
  }
};

export const logFailureCause = (cause: unknown): void => {
  console.error('Source control request failed:', redactSensitiveText(causeLogText(cause)));
};

export const reasonDetails = (reason: string | undefined, extras?: JsonObject): JsonObject => {
  const details: JsonObject = { ...(extras ?? {}) };
  if (reason) details.reason = reason;
  return details;
};

export interface FailureExtras {
  current?: JsonObject[string] | undefined;
  alias?: JsonObject[string] | undefined;
  provider?: JsonObject[string] | undefined;
  status?: JsonObject[string] | undefined;
  cause?: JsonObject[string] | undefined;
  committed?: boolean | undefined;
}

export const failureExtras = (extras: FailureExtras): JsonObject => {
  const details: JsonObject = {};
  if (extras.current !== undefined) details.current = extras.current;
  if (extras.alias !== undefined) details.alias = extras.alias;
  if (extras.provider !== undefined) details.provider = extras.provider;
  if (extras.status !== undefined) details.status = extras.status;
  if (extras.cause !== undefined) details.cause = extras.cause;
  if (extras.committed !== undefined) details.committed = extras.committed;
  return details;
};

export const sendFailureProblem = (res: Response, cause: unknown, status: number, fallbackDetail: string, extras?: FailureExtras): Response => {
  const error = operationError(cause);
  const detail = errorDetail(error?.message, fallbackDetail, status);
  if (status >= 500) logFailureCause(cause);
  return problem(res, status, problemCodeForStatus(status), detail, {
    title: problemTitle(status),
    details: reasonDetails(error?.code, failureExtras(extras ?? {})),
  });
};

export const sendLockProblem = (res: Response, error: OperationError | undefined): Response => {
  const status = error?.status ?? 500;
  if (status >= 500) logFailureCause(error);
  return problem(res, status, problemCodeForStatus(status), errorDetail(error?.message, '', status), {
    title: problemTitle(status),
    details: reasonDetails(error?.code),
  });
};


const providerResponseBodySchema = z.looseObject({
  error: optionalText,
  code: optionalText,
  provider: optionalJsonValue,
  status: optionalJsonValue,
}).catch({});

export interface ProviderResponseBody {
  error?: string | undefined;
  code?: string | undefined;
  provider?: JsonObject[string] | undefined;
  status?: JsonObject[string] | undefined;
}

export const providerResponseBody = (body: unknown): ProviderResponseBody | null => {
  if (body === null || body === undefined) return null;
  const parsed = providerResponseBodySchema.parse(body);
  const fields: ProviderResponseBody = {};
  if (parsed.error !== undefined) fields.error = parsed.error;
  if (parsed.code !== undefined) fields.code = parsed.code;
  if (parsed.provider !== undefined) fields.provider = parsed.provider;
  if (parsed.status !== undefined) fields.status = parsed.status;
  return fields;
};

const presentedErrorBodySchema = z.looseObject({
  error: optionalText,
  code: optionalText,
  current: optionalJsonValue,
}).catch({});

export interface PresentedErrorBody {
  error?: string | undefined;
  code?: string | undefined;
  current?: JsonObject[string] | undefined;
}


export const presentedErrorBody = (body: unknown): PresentedErrorBody | null => {
  if (body === null || body === undefined) return null;
  const parsed = presentedErrorBodySchema.parse(body);
  const fields: PresentedErrorBody = {};
  if (parsed.error !== undefined) fields.error = parsed.error;
  if (parsed.code !== undefined) fields.code = parsed.code;
  if (parsed.current !== undefined) fields.current = parsed.current;
  return fields;
};

export const failureKindText = (kind: unknown): string | null => (isString(kind) && kind ? kind : null);

export const sendProviderResponse = (res: Response, cause: unknown): Response | null => {
  const response = operationError(cause)?.sourceControlResponse;
  if (!response) return null;
  const status = response.status !== undefined && response.status >= 400 && response.status <= 599 ? response.status : 500;
  const body = providerResponseBody(response.body) ?? {};
  if (status >= 500 && body.error) logFailureCause(cause);
  return problem(res, status, problemCodeForStatus(status), errorDetail(body.error, '', status), {
    title: problemTitle(status),
    details: reasonDetails(body.code, failureExtras({ provider: body.provider, status: body.status })),
  });
};

export const sendAuthStorageError = (res: Response, cause: unknown): Response | null => {
  const answered = sendProviderResponse(res, cause);
  if (answered) return answered;
  const error = operationError(cause);
  if (hasCodePrefix(error, 'SOURCE_CONTROL_LOCK_')) {
    return sendLockProblem(res, error);
  }
  if (error?.code === 'INVALID_SOURCE_CONTROL_AUTH') {
    if (error.message) logFailureCause(cause);
    return problem(res, 500, 'OPERATION_FAILED', errorDetail(error.message, '', 500), {
      title: 'Host operation failed',
      details: reasonDetails(error.code),
    });
  }
  return null;
};

export const sendSourceControlFailure = (res: Response, cause: unknown, fallbackStatus: number, fallbackDetail = ''): Response => {
  const error = operationError(cause);
  const status = error?.status ?? fallbackStatus;
  if (status >= 500 && error?.message) logFailureCause(cause);
  return problem(res, status, problemCodeForStatus(status), errorDetail(error?.message, fallbackDetail, status), {
    title: problemTitle(status),
    details: reasonDetails(error?.code, failureExtras({ current: error?.current })),
  });
};
