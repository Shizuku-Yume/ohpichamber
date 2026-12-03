import { z } from 'zod';

import { isString } from '../shared/object-guards.js';
import type { JsonValue } from '../shared/json-values.js';

export interface ValidationDescriptor {
      kind: string;
      name?: string;
      values?: readonly string[];
      min?: number;
      max?: number;
      trim?: boolean;
}

const GENERIC_KINDS = new Set([
      'boolean', 'trimmedString', 'nonEmptyString', 'nonEmptyTrimmedString',
      'stringMax', 'stringCapped', 'trimmedStringMax', 'enum', 'clampedInteger', 'integerInRange', 'integerAtLeast',
      'positiveInteger', 'stringSet', 'stringRecordOfStringLists',
]);

export const isGenericValidationKind = (kind: string): boolean => GENERIC_KINDS.has(kind);

export type ValidatedSettingsValue = boolean | string | number | string[] | Record<string, string[]>;

const boundedText = (max: number | undefined, transform: (value: string) => string, rejectOverMax: boolean) => {
      if (max === undefined) return null;
      if (rejectOverMax) {
            return z.string().max(max).transform(transform);
      }
      return z.string().transform((value) => transform(value).slice(0, max));
};

const schemaForStringKind = (descriptor: ValidationDescriptor) => {
      switch (descriptor.kind) {
            case 'trimmedString':
                  return z.string().transform((value) => value.trim());
            case 'nonEmptyString':
                  return z.string().min(1);
            case 'nonEmptyTrimmedString':
                  return z.string().transform((value) => value.trim()).pipe(z.string().min(1));
            case 'stringMax':
                  return z.string().transform((value) => descriptor.max === undefined ? value : value.slice(0, descriptor.max));
            case 'stringCapped':
                  return boundedText(descriptor.max, (value) => value, true);
            case 'trimmedStringMax':
                  return z.string().transform((value) => value.trim()).pipe(
                        descriptor.max === undefined ? z.string() : z.string().max(descriptor.max),
                  );
            default:
                  return null;
      }
};

const schemaForNumberKind = (descriptor: ValidationDescriptor) => {
      switch (descriptor.kind) {
            case 'clampedInteger': {
                  if (descriptor.min === undefined || descriptor.max === undefined) return null;
                  const min = descriptor.min;
                  const max = descriptor.max;
                  return z.number().finite().transform((value) => Math.max(min, Math.min(max, Math.round(value))));
            }
            case 'integerInRange': {
                  if (descriptor.min === undefined || descriptor.max === undefined) return null;
                  return z.number().int().min(descriptor.min).max(descriptor.max);
            }
            case 'integerAtLeast': {
                  if (descriptor.min === undefined) return null;
                  const min = descriptor.min;
                  return z.number().finite().transform((value) => Math.max(min, Math.round(value)));
            }
            case 'positiveInteger':
                  return z.number().finite().positive().transform((value) => Math.floor(value));
            default:
                  return null;
      }
};

const schemaForEnum = (descriptor: ValidationDescriptor) => {
      const values = descriptor.values;
      if (!Array.isArray(values) || values.length === 0) return null;
      const allowed = new Set(values);
      const source = descriptor.trim === true
            ? z.string().transform((value) => value.trim())
            : z.string();
      return source.refine((value) => allowed.has(value));
};

const stringSetSchema = z.array(z.unknown()).transform((entries) => [
      ...new Set(entries.filter((entry): entry is string => isString(entry) && entry.length > 0)),
]);

const stringRecordEntriesSchema = z.record(z.string(), z.unknown())
      .or(z.array(z.unknown()).transform((entries) => Object.assign({}, entries)))
      .transform((record) => {
            const result: Record<string, string[]> = {};
            for (const [key, entries] of Object.entries(record)) {
                  if (!Array.isArray(entries)) continue;
                  const valid = entries.filter((entry): entry is string => isString(entry) && entry.length > 0);
                  if (valid.length > 0) result[key] = valid;
            }
            return result;
      })
      .refine((record) => Object.keys(record).length > 0);

const schemaForDescriptor = (descriptor: ValidationDescriptor): z.ZodType<ValidatedSettingsValue> | null => {
      if (descriptor.kind === 'boolean') return z.boolean();
      if (descriptor.kind === 'enum') return schemaForEnum(descriptor);
      if (descriptor.kind === 'stringSet') return stringSetSchema;
      if (descriptor.kind === 'stringRecordOfStringLists') return stringRecordEntriesSchema;
      const stringSchema = schemaForStringKind(descriptor);
      if (stringSchema) return stringSchema;
      return schemaForNumberKind(descriptor);
};

export const validateSettingsValue = (descriptor: ValidationDescriptor, value: JsonValue | undefined): ValidatedSettingsValue | undefined => {
      const schema = schemaForDescriptor(descriptor);
      if (!schema) return undefined;
      const parsed = schema.safeParse(value);
      return parsed.success ? parsed.data : undefined;
};
