const autoUpdatePreferenceCommands = new Set([
  'desktop_get_auto_update',
  'desktop_set_auto_update',
]);

export const readAutoUpdateEnabled = (readSettingsRoot) => (
  readSettingsRoot?.()?.desktopAutoUpdateEnabled !== false
);

export const handleDesktopUpdatePreferenceCommand = async ({
  command,
  args,
  readAutoUpdateEnabled: isEnabled,
  isSupported,
  mutateSettingsRoot,
  onAutoUpdateEnabled,
}) => {
  if (!autoUpdatePreferenceCommands.has(command)) return undefined;
  if (command === 'desktop_get_auto_update') {
    return { enabled: isEnabled(), supported: isSupported() };
  }
  const enabled = args?.enabled;
  if (enabled !== true && enabled !== false) throw new Error('Invalid auto-update flag');
  await mutateSettingsRoot((root) => { root.desktopAutoUpdateEnabled = enabled; });
  if (enabled) onAutoUpdateEnabled?.();
  return { enabled, supported: isSupported() };
};
