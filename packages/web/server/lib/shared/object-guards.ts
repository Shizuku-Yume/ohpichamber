export function isPlainObject<Value extends object>(value: Value): boolean;
export function isPlainObject(value: unknown): value is Record<string, unknown>;
export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object'
    && value !== null
    && !Array.isArray(value)
    && Object.getPrototypeOf(value) === Object.prototype;
}

export function isPlainOrNullPrototypeObject<Value extends object>(value: Value): boolean;
export function isPlainOrNullPrototypeObject(value: unknown): value is Record<string, unknown>;
export function isPlainOrNullPrototypeObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object'
    && value !== null
    && !Array.isArray(value)
    && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

export const isString = (value: unknown): value is string => typeof value === 'string';

export const isStrictString = (value: unknown): value is string => String(value) === value;

export const asNonEmptyString = (value: unknown): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
};

export const isBoolean = (value: unknown): value is boolean => value === true || value === false;

export function isRecord<Value extends object>(value: Value): boolean;
export function isRecord(value: unknown): value is Record<string, unknown>;
export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

export function isNonNullObject<Value extends object>(value: Value): boolean;
export function isNonNullObject(value: unknown): value is Record<string, unknown>;
export function isNonNullObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

export const isPresent = <Value>(value: Value): value is NonNullable<Value> => Boolean(value);

export const hasProperties = <Value>(value: Value): value is Value & Readonly<Record<string, unknown>> => value != null;

export const isTagString = (value: unknown): value is string => Object.prototype.toString.call(value) === '[object String]';

export const isSafeInteger = (value: unknown): value is number => Number.isSafeInteger(value);

export const isFiniteNumber = (value: unknown): value is number => Number.isFinite(value);

export const hasErrorCode = (value: unknown): value is { code: unknown } => value !== null
  && (typeof value === 'object' || typeof value === 'function')
  && 'code' in value;

export const hasStringCode = (value: unknown): value is { code: string } =>
  hasErrorCode(value) && typeof value.code === 'string';

export const hasNumericCode = (value: unknown): value is { code: string | number } =>
  hasErrorCode(value) && (typeof value.code === 'string' || typeof value.code === 'number');

export const hasErrorMessage = (value: unknown): value is { message: unknown } => value !== null
  && (typeof value === 'object' || typeof value === 'function')
  && 'message' in value;

export const hasErrorName = (value: unknown): value is { name: unknown } => value !== null
  && (typeof value === 'object' || typeof value === 'function')
  && 'name' in value;

export const hasStatusCode = (value: unknown): value is { statusCode: unknown } => value !== null
  && (typeof value === 'object' || typeof value === 'function')
  && 'statusCode' in value;

export const isJsonObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

export const isJsonContainer = (value: unknown): value is Record<string, unknown> | unknown[] => Boolean(value) && typeof value === 'object';

export const errorFieldsOf = <Value>(value: Value): { code?: unknown; managedSshRecordCommitted?: unknown } | undefined =>
  // SAFETY: the unchecked widening is the point of this helper — callers probe
  // error-shaped fields off arbitrary caught values through optional chaining.
  value !== null && value !== undefined ? value as { code?: unknown; managedSshRecordCommitted?: unknown } : undefined;

export const hasErrorCodeIn = (value: unknown, codes: readonly string[]): value is { code: string } =>
  hasStringCode(value) && codes.some((candidate) => candidate === value.code);
