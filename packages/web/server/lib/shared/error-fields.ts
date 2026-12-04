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
