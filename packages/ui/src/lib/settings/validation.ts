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
 | { kind: 'trimmedString' }
 | { kind: 'nonEmptyString' }
 | { kind: 'nonEmptyTrimmedString' }
 | { kind: 'stringMax'; max: number }
 | { kind: 'stringCapped'; max: number }
 | { kind: 'trimmedStringMax'; max: number }
 | { kind: 'enum'; values: readonly string[]; trim?: boolean }
 | { kind: 'clampedInteger'; min: number; max: number }
 | { kind: 'integerInRange'; min: number; max: number }
 | { kind: 'integerAtLeast'; min: number }
 | { kind: 'positiveInteger' }
 | { kind: 'stringSet' }
 | { kind: 'stringRecordOfStringLists' }
 | { kind: 'custom'; name: string };

const booleanValidation: SettingsValidation = { kind: 'boolean' };
const trimmedStringValidation: SettingsValidation = { kind: 'trimmedString' };
const nonEmptyStringValidation: SettingsValidation = { kind: 'nonEmptyString' };
const nonEmptyTrimmedStringValidation: SettingsValidation = { kind: 'nonEmptyTrimmedString' };
const stringSetValidation: SettingsValidation = { kind: 'stringSet' };
const stringRecordValidation: SettingsValidation = { kind: 'stringRecordOfStringLists' };
const positiveIntegerValidation: SettingsValidation = { kind: 'positiveInteger' };

export const validateBoolean = (): SettingsValidation => booleanValidation;
export const validateTrimmedString = (): SettingsValidation => trimmedStringValidation;
export const validateNonEmptyString = (): SettingsValidation => nonEmptyStringValidation;
export const validateNonEmptyTrimmedString = (): SettingsValidation => nonEmptyTrimmedStringValidation;
export const validateStringMax = (max: number): SettingsValidation => ({ kind: 'stringMax', max });
export const validateTrimmedStringMax = (max: number): SettingsValidation => ({ kind: 'trimmedStringMax', max });
export const validateStringCapped = (max: number): SettingsValidation => ({ kind: 'stringCapped', max });
export const validateEnum = (values: readonly string[]): SettingsValidation => ({ kind: 'enum', values });
export const validateTrimmedEnum = (values: readonly string[]): SettingsValidation => ({ kind: 'enum', values, trim: true });
export const validateClampedInteger = (min: number, max: number): SettingsValidation => ({ kind: 'clampedInteger', min, max });
export const validateIntegerInRange = (min: number, max: number): SettingsValidation => ({ kind: 'integerInRange', min, max });
export const validateIntegerAtLeast = (min: number): SettingsValidation => ({ kind: 'integerAtLeast', min });
export const validatePositiveInteger = (): SettingsValidation => positiveIntegerValidation;
export const validateStringSet = (): SettingsValidation => stringSetValidation;
export const validateStringRecordOfStringLists = (): SettingsValidation => stringRecordValidation;
export const validateCustom = (name: string): SettingsValidation => ({ kind: 'custom', name });
