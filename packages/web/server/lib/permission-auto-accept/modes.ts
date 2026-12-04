export const PERMISSION_MODES: ['ask', 'auto'] = ['ask', 'auto'];

export type PermissionMode = (typeof PERMISSION_MODES)[number];

export const isPermissionMode = (value: unknown): value is PermissionMode => PERMISSION_MODES.some((mode) => mode === value);

export const migratePermissionMode = (value: string | boolean | null | undefined): PermissionMode | null => {
  if (isPermissionMode(value)) return value;
  if (value === 'safety') return 'ask';
  return null;
};

export const toPermissionMode = (value: PermissionMode | string | boolean | null | undefined, legacyEnabledMode: PermissionMode = 'auto') => {
  if (isPermissionMode(value) || value === 'safety') return migratePermissionMode(value);
  if (value === true) return legacyEnabledMode;
  if (value === false) return 'ask';
  return null;
};

export const isAutoAnsweringMode = (mode: PermissionMode | null | undefined) => mode === 'auto';
