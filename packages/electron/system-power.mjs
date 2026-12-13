/**
 * @param {Pick<typeof import('electron').powerMonitor, 'on'>} monitor
 * @param {Pick<ReturnType<typeof import('./idle-update.mjs').createIdleUpdateQueue>, 'noteSuspend' | 'noteResume'>} idleUpdate
 * @param {(event: string, detail: { timestamp: number }) => void} emitToAllWindows
 */
export const bindSystemPowerEvents = (monitor, idleUpdate, emitToAllWindows) => {
  monitor.on('suspend', () => {
    void idleUpdate.noteSuspend();
  });
  monitor.on('resume', () => {
    emitToAllWindows('ohpichamber:system-resume', { timestamp: Date.now() });
    void idleUpdate.noteResume();
  });
};
