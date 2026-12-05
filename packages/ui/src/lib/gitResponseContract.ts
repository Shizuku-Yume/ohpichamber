import { z } from 'zod';

export class GitHostResponseContractError extends Error {
  constructor(cause: z.ZodError) {
    super('The host git response did not match the expected contract.', { cause });
    this.name = 'GitHostResponseContractError';
  }
}

export const completeGitStatusMutation = async <Output>(
  directory: string,
  response: Response,
  schema: z.ZodType<Output>,
  invalidateStatus: (directory: string) => void,
): Promise<Output> => {
  const payload = await response.json();
  invalidateStatus(directory);
  try {
    return schema.parse(payload);
  } catch (error) {
    throw error instanceof z.ZodError ? new GitHostResponseContractError(error) : error;
  }
};
