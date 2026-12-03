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
