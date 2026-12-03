import { isBoolean, isString } from '../shared/object-guards.js';

const hasSettingsFields = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object');

export interface ValidationDescriptor {
      kind: string;
      name?: string;
      values?: readonly string[];
      min?: number;
      max?: number;
}

const GENERIC_KINDS = new Set([
      'boolean', 'string', 'trimmedString', 'nonEmptyString', 'nonEmptyTrimmedString',
      'stringMax', 'stringCapped', 'trimmedStringMax', 'enum', 'clampedInteger', 'integerInRange', 'integerAtLeast',
      'positiveInteger', 'positiveNumber', 'finiteNumber', 'nullableFiniteNumber',
      'stringSet', 'stringList', 'stringRecordOfStringLists',
]);

export const isGenericValidationKind = (kind: string): boolean => GENERIC_KINDS.has(kind);

export const validateSettingsValue = (descriptor: ValidationDescriptor, value: unknown): unknown => {
      switch (descriptor.kind) {
            case 'boolean':
                  return isBoolean(value) ? value : undefined;
            case 'string':
                  return isString(value) ? value : undefined;
            case 'trimmedString':
                  return isString(value) ? value.trim() : undefined;
            case 'nonEmptyString':
                  return isString(value) && value.length > 0 ? value : undefined;
            case 'nonEmptyTrimmedString': {
                  if (!isString(value)) return undefined;
                  const trimmed = value.trim();
                  return trimmed.length > 0 ? trimmed : undefined;
            }
            case 'stringMax': {
                  if (!isString(value) || typeof descriptor.max !== 'number') return undefined;
                  return value.slice(0, descriptor.max);
            }
            case 'stringCapped': {
                  if (!isString(value) || typeof descriptor.max !== 'number') return undefined;
                  return value.length <= descriptor.max ? value : undefined;
            }
            case 'trimmedStringMax': {
                  if (!isString(value) || typeof descriptor.max !== 'number') return undefined;
                  const trimmed = value.trim();
                  return trimmed.length <= descriptor.max ? trimmed : undefined;
            }
            case 'enum':
                  return Array.isArray(descriptor.values) && isString(value) && descriptor.values.includes(value.trim())
                        ? value.trim()
                        : undefined;
            case 'clampedInteger': {
                  if (typeof descriptor.min !== 'number' || typeof descriptor.max !== 'number') return undefined;
                  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
                  return Math.max(descriptor.min, Math.min(descriptor.max, Math.round(value)));
            }
            case 'integerInRange':
                  return Number.isInteger(value) && typeof descriptor.min === 'number' && typeof descriptor.max === 'number'
                        && (value as number) >= descriptor.min && (value as number) <= descriptor.max
                        ? value
                        : undefined;
            case 'integerAtLeast': {
                  if (typeof descriptor.min !== 'number') return undefined;
                  if (typeof value !== 'number' || !Number.isFinite(value)) return undefined;
                  return Math.max(descriptor.min, Math.round(value));
            }
            case 'positiveInteger': {
                  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return undefined;
                  return Math.floor(value);
            }
            case 'positiveNumber':
                  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
            case 'finiteNumber':
                  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
            case 'nullableFiniteNumber':
                  if (value === null) return null;
                  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
            case 'stringSet': {
                  if (!Array.isArray(value)) return undefined;
                  return [...new Set(value.filter((entry) => isString(entry) && entry.length > 0))];
            }
            case 'stringList': {
                  if (!Array.isArray(value)) return undefined;
                  return value.filter((entry) => isString(entry) && entry.length > 0);
            }
            case 'stringRecordOfStringLists': {
                  if (!hasSettingsFields(value)) return undefined;
                  const result: Record<string, string[]> = {};
                  for (const [recordKey, entries] of Object.entries(value)) {
                        if (!Array.isArray(entries)) continue;
                        const valid = entries.filter((entry) => isString(entry) && entry.length > 0);
                        if (valid.length > 0) result[recordKey] = valid;
                  }
                  return Object.keys(result).length > 0 ? result : undefined;
            }
            default:
                  return undefined;
      }
};
