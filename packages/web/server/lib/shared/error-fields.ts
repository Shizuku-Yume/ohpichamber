import { z } from 'zod';

const optionalText = z.union([z.string(), z.undefined()]).catch(undefined);

const errorFieldsSchema = z.object({
  code: optionalText,
  message: optionalText,
}).loose();

export interface ErrorFields {
  code?: string | undefined;
  message?: string | undefined;
}

const parseErrorFields = (cause: unknown): ErrorFields | null => {
  const parsed = errorFieldsSchema.safeParse(cause);
  if (!parsed.success) return null;
  const fields: ErrorFields = {};
  if (parsed.data.code !== undefined) fields.code = parsed.data.code;
  if (parsed.data.message !== undefined) fields.message = parsed.data.message;
  return fields;
};

export const errorFieldsOf = (cause: unknown): ErrorFields => parseErrorFields(cause) ?? {};

export const errorTextOf = (cause: unknown): string => {
  if (cause === null || cause === undefined) return '';
  if (cause instanceof Error) {
    const output: Error & { stderr?: unknown; stdout?: unknown } = cause;
    const parts: string[] = [];
    for (const key of ['message', 'stderr', 'stdout'] as const) {
      try {
        const part = z.union([z.string(), z.undefined()]).catch(undefined).parse(output[key]);
        if (part !== undefined && part.length > 0) parts.push(part);
      } catch {
        continue;
      }
    }
    return parts.join('\n');
  }
  try {
    return String(cause);
  } catch {
    return '';
  }
};

export const errorCodeOf = (cause: unknown): string | null => {
  if (cause === null || cause === undefined) return null;
  try {
    const parsed = errorFieldsSchema.safeParse(cause);
    return parsed.success ? parsed.data.code ?? null : null;
  } catch {
    return null;
  }
};
