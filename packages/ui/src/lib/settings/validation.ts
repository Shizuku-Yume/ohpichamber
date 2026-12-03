/**
 * Serialisable validation descriptors for registry fields. The registry row
 * declares one per key; `registry-snapshot.ts` writes them into
 * `settings-registry.json` verbatim, and the server sanitizer re-validates
 * every write against them (see `packages/web/server/lib/settings/DOCUMENTATION.md`).
 * A kind the generic vocabulary cannot express is `custom:<name>`, dispatched
 * to a named handler table on the server.
 */
export type SettingsValidation =
 | { kind: 'boolean' }
 | { kind: 'string' }
 | { kind: 'trimmedString' }
 | { kind: 'nonEmptyString' }
 | { kind: 'nonEmptyTrimmedString' }
 | { kind: 'stringMax'; max: number }
 | { kind: 'stringCapped'; max: number }
 | { kind: 'trimmedStringMax'; max: number }
 | { kind: 'enum'; values: readonly string[] }
 | { kind: 'clampedInteger'; min: number; max: number }
 | { kind: 'integerInRange'; min: number; max: number }
 | { kind: 'integerAtLeast'; min: number }
 | { kind: 'positiveInteger' }
 | { kind: 'positiveNumber' }
 | { kind: 'finiteNumber' }
 | { kind: 'nullableFiniteNumber' }
 | { kind: 'stringSet' }
 | { kind: 'stringList' }
 | { kind: 'stringRecordOfStringLists' }
 | { kind: 'custom'; name: string };

const booleanValidation: SettingsValidation = { kind: 'boolean' };
const stringValidation: SettingsValidation = { kind: 'string' };
const trimmedStringValidation: SettingsValidation = { kind: 'trimmedString' };
const nonEmptyStringValidation: SettingsValidation = { kind: 'nonEmptyString' };
const nonEmptyTrimmedStringValidation: SettingsValidation = { kind: 'nonEmptyTrimmedString' };
const stringSetValidation: SettingsValidation = { kind: 'stringSet' };
const stringListValidation: SettingsValidation = { kind: 'stringList' };
const stringRecordValidation: SettingsValidation = { kind: 'stringRecordOfStringLists' };
const finiteNumberValidation: SettingsValidation = { kind: 'finiteNumber' };
const positiveIntegerValidation: SettingsValidation = { kind: 'positiveInteger' };

export const validateBoolean = (): SettingsValidation => booleanValidation;
export const validateString = (): SettingsValidation => stringValidation;
export const validateTrimmedString = (): SettingsValidation => trimmedStringValidation;
export const validateNonEmptyString = (): SettingsValidation => nonEmptyStringValidation;
export const validateNonEmptyTrimmedString = (): SettingsValidation => nonEmptyTrimmedStringValidation;
export const validateStringMax = (max: number): SettingsValidation => ({ kind: 'stringMax', max });
export const validateTrimmedStringMax = (max: number): SettingsValidation => ({ kind: 'trimmedStringMax', max });
export const validateStringCapped = (max: number): SettingsValidation => ({ kind: 'stringCapped', max });
export const validateEnum = (values: readonly string[]): SettingsValidation => ({ kind: 'enum', values });
export const validateClampedInteger = (min: number, max: number): SettingsValidation => ({ kind: 'clampedInteger', min, max });
export const validateIntegerInRange = (min: number, max: number): SettingsValidation => ({ kind: 'integerInRange', min, max });
export const validateIntegerAtLeast = (min: number): SettingsValidation => ({ kind: 'integerAtLeast', min });
export const validatePositiveInteger = (): SettingsValidation => positiveIntegerValidation;
export const validatePositiveNumber = (): SettingsValidation => ({ kind: 'positiveNumber' });
export const validateFiniteNumber = (): SettingsValidation => finiteNumberValidation;
export const validateNullableFiniteNumber = (): SettingsValidation => ({ kind: 'nullableFiniteNumber' });
export const validateStringSet = (): SettingsValidation => stringSetValidation;
export const validateStringList = (): SettingsValidation => stringListValidation;
export const validateStringRecordOfStringLists = (): SettingsValidation => stringRecordValidation;
export const validateCustom = (name: string): SettingsValidation => ({ kind: 'custom', name });
