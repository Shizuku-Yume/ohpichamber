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

export const createSystemShutdownTracker = ({ onCommitted, platform = process.platform, now = Date.now }) => {
  const attached = new WeakSet();
  let committed = false;
  let pendingUntil = 0;
  const pending = () => { pendingUntil = now() + 60_000; };
  const commit = () => {
    if (committed) return;
    committed = true;
    onCommitted();
  };
  const watch = (window) => {
    if (window.isDestroyed() || attached.has(window)) return;
    attached.add(window);
    window.on('query-session-end', pending);
    window.on('session-end', commit);
  };
  return {
    commit,
    isActive: () => committed || now() < pendingUntil,
    isCommitted: () => committed,
    attach({ app, BrowserWindow, powerMonitor }) {
      if (platform === 'win32') {
        app.on('browser-window-created', (_event, window) => watch(window));
        for (const window of BrowserWindow.getAllWindows()) watch(window);
      } else if (platform === 'darwin' || platform === 'linux') {
        powerMonitor.on('shutdown', platform === 'darwin' ? pending : commit);
      }
    },
  };
};

export const canInstallOnQuit = ({ candidate, current, relaunch, shutdown, enabled }) =>
  !relaunch && !shutdown.isActive() && candidate?.downloaded === true && candidate === current && enabled();
