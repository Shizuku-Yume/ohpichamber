import { z } from 'zod';
import { getRuntimeUrlResolver } from './runtime-url';
import { notifyGitStatusInvalidated } from './gitStatusInvalidation';
import { completeGitStatusMutation } from './gitResponseContract';

export const API_BASE = '/api/git';

export function buildUrl(
  path: string,
  directory: string | null | undefined,
  params?: Record<string, string | number | boolean | undefined>
): string {
  const query: Record<string, string | number | boolean | undefined> = { ...params };
  if (directory) query.directory = directory;

  return getRuntimeUrlResolver().api(path, query);
}

export const invalidateGitStatusCache = (directory: string): void => {
  notifyGitStatusInvalidated(directory);
};

export const completeStatusMutation = <Output>(
  directory: string,
  response: Response,
  schema: z.ZodType<Output>,
): Promise<Output> => completeGitStatusMutation(directory, response, schema, invalidateGitStatusCache);
