import type { DesktopSettings } from '@/lib/desktop';

type SettingsKey = keyof DesktopSettings;
type SettingsValue = DesktopSettings[SettingsKey];

const READ_FROM_LEGACY_VALUES = {
    activityRenderMode: true,
    chatRenderMode: true,
};

export const isReadFromLegacyValue = (key: SettingsKey): boolean => key in READ_FROM_LEGACY_VALUES;

export const isSameSettingValue = (left: SettingsValue | undefined, right: SettingsValue | undefined): boolean => {
    if (left === right) return true;
    if (left === undefined || right === undefined) return false;
    return JSON.stringify(left) === JSON.stringify(right);
};
