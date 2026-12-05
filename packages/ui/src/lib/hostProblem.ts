import { z } from 'zod';
import { HostProblemDetailsSchema, type HostProblemDetails } from '@ohpichamber/agent-contract';
import { formatMessage, useI18nStore } from '@/lib/i18n/store';

const t = (key: Parameters<typeof formatMessage>[1], params?: Parameters<typeof formatMessage>[2]) =>
  formatMessage(useI18nStore.getState().dictionary, key, params);

export type HostProblem = HostProblemDetails;

const detailStringSchema = z.string().min(1);

const genericMessage = (): string => t('hostRequestError.generic');

export class HostRequestError extends Error {
  readonly status: number;
  readonly code: HostProblem['code'];
  readonly problem: HostProblem;

  constructor(problem: HostProblem) {
    super(problem.detail);
    this.name = 'HostRequestError';
    this.problem = problem;
    this.status = problem.status;
    this.code = problem.code;
  }

  get path(): string | undefined {
    const parsed = detailStringSchema.safeParse(this.problem.details?.path);
    return parsed.success ? parsed.data : undefined;
  }

  get reason(): string | undefined {
    const parsed = detailStringSchema.safeParse(this.problem.details?.reason);
    return parsed.success ? parsed.data : undefined;
  }
}

export const readHostProblem = async (response: Response): Promise<HostProblem | undefined> => {
  const parsed = HostProblemDetailsSchema.safeParse(await response.json().catch(() => null));
  return parsed.success ? parsed.data : undefined;
};

export const parseHostProblemText = (text: string): HostProblem | undefined => {
  try {
    const parsed = HostProblemDetailsSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
};

const detailNumberSchema = z.number().finite();

export const hostProblemDetailNumber = (problem: HostProblem | undefined, key: string): number | undefined => {
  const parsed = detailNumberSchema.safeParse(problem?.details?.[key]);
  return parsed.success ? parsed.data : undefined;
};

export const hostProblemDetailString = (problem: HostProblem | undefined, key: string): string | undefined => {
  const parsed = detailStringSchema.safeParse(problem?.details?.[key]);
  return parsed.success ? parsed.data : undefined;
};

export const hostProblemDetailBoolean = (problem: HostProblem | undefined, key: string): boolean | undefined => {
  const value = problem?.details?.[key];
  return value === true ? true : value === false ? false : undefined;
};

export const hostProblemMessage = async (response: Response): Promise<string> => {
  const problem = await readHostProblem(response);
  return problem?.detail ?? genericMessage();
};

const fallbackProblem = (response: Response): HostProblem => {
  const status = response.status >= 400 && response.status <= 599 ? response.status : 500;
  return HostProblemDetailsSchema.parse({
    type: 'urn:ohpichamber:problem:OPERATION_FAILED',
    title: 'Host operation failed',
    status,
    detail: genericMessage(),
    code: 'OPERATION_FAILED',
    retryable: status >= 500,
  });
};

export const readHostError = async (response: Response): Promise<HostRequestError> => {
  const problem = await readHostProblem(response);
  return new HostRequestError(problem ?? fallbackProblem(response));
};

export const throwHostError = async (response: Response): Promise<never> => {
  throw await readHostError(response);
};

export const hostErrorMessage = (cause: unknown): string => {
  if (cause instanceof HostRequestError) return cause.problem.detail;
  if (cause instanceof Error && cause.message.trim()) return cause.message;
  return genericMessage();
};
