import { z } from 'zod';

const optionalText = z.union([z.string().min(1), z.undefined()]).catch(undefined);

const optionalFlag = z.union([z.boolean(), z.undefined()]).catch(undefined);

const askOptionSchema = z.object({
  label: z.string().min(1),
  displayLabel: optionalText,
  disabled: optionalFlag,
}).loose();

const askControlSchema = z.object({
  id: z.string().min(1),
  question: optionalText,
  header: optionalText,
  context: optionalText,
  options: z.array(z.unknown()).catch([]),
  multi: optionalFlag,
  required: optionalFlag,
  allowCustom: optionalFlag,
}).loose();

const ompAskSchema = z.object({
  type: z.literal('omp.ask'),
  questions: z.array(z.unknown()),
}).loose();

export interface OmpAskControlOption {
  label: string;
  displayLabel?: string | undefined;
  disabled?: boolean | undefined;
}

export interface OmpAskControl {
  id: string;
  question?: string | undefined;
  header?: string | undefined;
  context?: string | undefined;
  options: OmpAskControlOption[];
  multi?: boolean | undefined;
  required?: boolean | undefined;
  allowCustom?: boolean | undefined;
}

export const parseOmpAskControl = (value: unknown): OmpAskControl | null => {
  const parsed = askControlSchema.safeParse(value);
  if (!parsed.success) return null;
  const options: OmpAskControlOption[] = [];
  for (const entry of parsed.data.options) {
    const option = askOptionSchema.safeParse(entry);
    if (option.success) options.push(option.data);
  }
  const control: OmpAskControl = {
    id: parsed.data.id,
    question: parsed.data.question,
    header: parsed.data.header,
    context: parsed.data.context,
    options,
    multi: parsed.data.multi,
    required: parsed.data.required,
    allowCustom: parsed.data.allowCustom,
  };
  return control;
};

export const parseOmpAskSchema = (schema: unknown): { questions: unknown[] } | null => {
  const parsed = ompAskSchema.safeParse(schema);
  return parsed.success ? parsed.data : null;
};
