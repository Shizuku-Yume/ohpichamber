import { z } from 'zod';

export const WAIT_SUMMARY_MAX = 2_000;
const WAIT_ARG_STRING_MAX = 2_000;

export type WaitParam = {
  type: 'string' | 'number' | 'boolean';
  description?: string;
  required?: true;
};

type WaitArgSchema = z.ZodType<string | number | boolean | undefined>;

const waitArgSchema = (name: string, param: WaitParam): WaitArgSchema => {
  const required = `Argument "${name}" is required`;
  const mistyped = `Argument "${name}" must be a ${param.type}`;
  const error: z.core.$ZodErrorMap = (issue) => (issue.input === undefined ? required : mistyped);
  const schema = param.type === 'string'
    ? z.string({ error }).max(WAIT_ARG_STRING_MAX, { error: `Argument "${name}" is longer than ${WAIT_ARG_STRING_MAX} characters` })
    : param.type === 'number' ? z.number({ error }) : z.boolean({ error });
  return param.required ? schema : schema.optional();
};

export const waitArgsSchema = (params: Readonly<Record<string, WaitParam>> = {}) => {
  const names = Object.keys(params);
  const argumentSchemas: Record<string, WaitArgSchema> = {};
  for (const [name, param] of Object.entries(params)) argumentSchemas[name] = waitArgSchema(name, param);
  return z.strictObject(argumentSchemas, {
    error: (issue) => (issue.code === 'unrecognized_keys'
      ? `Unknown argument "${issue.keys[0]}"; this wait takes ${names.length > 0 ? names.join(', ') : 'none'}`
      : 'args must be an object'),
  });
};
