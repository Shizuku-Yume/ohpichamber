import { z } from 'zod';

export const ErrorMessageSchema = z.object({
  message: z.string().optional(),
  statusCode: z.number().optional(),
  status: z.number().optional(),
});

export const safeErrorMessage = (cause: unknown, maxLength = 2_000): string => {
  const raw = cause instanceof Error
    ? (cause.message || String(cause))
    : String(cause ?? 'Unknown error');
  const trimmed = raw.trim();
  if (!trimmed) return 'Unknown error';
  return trimmed.length > maxLength ? trimmed.slice(0, maxLength) : trimmed;
};
