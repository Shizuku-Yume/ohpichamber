import { app, BrowserWindow, dialog, globalShortcut, session } from 'electron';
import log from 'electron-log/main.js';
import { FLUSH_WINDOW_STATE } from './window-lifecycle.mjs';
import { showWindow } from './window-hide.mjs';
import { shellEnvironmentAbort, startShellEnvironmentProbe } from './early-startup.mjs';
import { canInstallOnQuit, createSystemShutdownTracker } from './auto-update.mjs';
import { readLinuxPackageType } from './updater-capability.mjs';
import { relaunchAfterExit } from './linux-relaunch.mjs';
import { setDesktopKeepAwakeActive } from './keep-awake.mjs';
import { keepSessionCookies } from './browser-panel-cookies.mjs';

/**
 * @param {object} deps
 * @param {import('./electron-types.d.ts').ElectronAppState} deps.state
 * @param {import('./ssh-manager.mjs').ElectronSshManager} deps.sshManager
 * @param {ReturnType<typeof import('./window-geometry-state.mjs').createWindowGeometryState>} deps.windowGeometryState
 * @param {(window: import('electron').BrowserWindow, immediate?: boolean) => void} deps.debounceWindowStatePersist
 * @param {string} deps.BROWSER_PANEL_PARTITION
 * @param {ReturnType<typeof import('./local-server.mjs').createLocalServer>['killSidecar']} deps.killSidecar
 * @param {ReturnType<typeof import('./context-window-controller.mjs').createContextWindowController>} deps.contextWindowController
 * @param {() => Promise<void>} deps.closeDownloads
 * @param {() => unknown} deps.stopIdleUpdate
 * @param {() => boolean} deps.automaticDesktopUpdatesEnabled
 * @param {(options: {automatic: boolean, relaunch: boolean}) => Promise<unknown>} deps.installDownloadedUpdate
 */
export const createDesktopShutdown = ({
  state, sshManager, windowGeometryState, debounceWindowStatePersist, BROWSER_PANEL_PARTITION,
  killSidecar, contextWindowController, closeDownloads, stopIdleUpdate, automaticDesktopUpdatesEnabled,
  installDownloadedUpdate,
}) => {
  const quitRisk = {
    hasActiveTunnel: false,
    hasRunningScheduledTasks: false,
    hasEnabledScheduledTasks: false,
    runningScheduledTasksCount: 0,
    enabledScheduledTasksCount: 0,
  };

  const shouldRequireQuitConfirmation = () =>
    quitRisk.hasActiveTunnel
    || quitRisk.hasRunningScheduledTasks
    || quitRisk.hasEnabledScheduledTasks;

  const quitConfirmationMessage = () => {
    const reasons = [];
    if (quitRisk.hasActiveTunnel) {
      reasons.push('an active tunnel');
    }
    if (quitRisk.runningScheduledTasksCount > 0) {
      reasons.push(`${quitRisk.runningScheduledTasksCount} running scheduled task${quitRisk.runningScheduledTasksCount === 1 ? '' : 's'}`);
    }
    if (quitRisk.enabledScheduledTasksCount > 0) {
      reasons.push(`${quitRisk.enabledScheduledTasksCount} enabled scheduled task${quitRisk.enabledScheduledTasksCount === 1 ? '' : 's'}`);
    }
    if (reasons.length === 0) {
      return 'Background processes (sidecar, SSH sessions) will be stopped.';
    }
    return `OhPiChamber detected ${reasons.join(', ')}. Quitting now will stop sidecar/background processes and may interrupt pending work.`;
  };

  const shutdownBackgroundServices = () => {
    if (!state.backgroundShutdownPromise) {
      setDesktopKeepAwakeActive(state, false);
      shellEnvironmentAbort.abort();
      state.backgroundShutdownPromise = Promise.all([
        startShellEnvironmentProbe().catch(() => { }),
        closeDownloads(),
        killSidecar(),
        shutdownSshSessions(),
      ]).finally(() => {
        state.backgroundShutdownComplete = true;
      });
    }
    return state.backgroundShutdownPromise;
  };

  const shutdownSshSessions = async () => {
    if (state.sshShutdownPromise) {
      await state.sshShutdownPromise;
      return;
    }

    state.sshShutdownPromise = sshManager.shutdownAll().catch((error) => {
      log.warn('[electron] failed to stop SSH sessions:', error);
    }).finally(() => {
      state.sshShutdownPromise = null;
    });

    await state.sshShutdownPromise;
  };

  const RENDERER_STORAGE_FLUSH_TIMEOUT_MS = 500;

  /**
   * Quitting ends in app.exit(), which skips Chromium's normal shutdown and the
   * pages' unload handlers. Pages hold throttled cache writes in memory, and
   * Chromium holds localStorage writes it has not committed yet; both would be
   * lost, and the next launch would paint from an older session cache. Ask each
   * page to write what it holds, then commit storage to disk.
   */
  const flushRendererStorage = async () => {
    const pages = BrowserWindow.getAllWindows()
      .filter((window) => !window.isDestroyed())
      .map((window) => window.webContents
        .executeJavaScript(FLUSH_WINDOW_STATE)
        .catch(() => undefined));
    // The browser panel's logins: session cookies get an expiry so they outlive
    // the quit (browser-panel-cookies.mjs), and Chromium writes cookies to disk
    // on a timer, so a sign-in shortly before quitting would be lost with the rest.
    const panelSession = session.fromPartition(BROWSER_PANEL_PARTITION);
    const panelCookies = keepSessionCookies(panelSession.cookies, {
      onError: (error) => log.warn('[electron] could not keep a browser panel session cookie:', error instanceof Error ? error.message : error),
    })
      .then(() => panelSession.cookies.flushStore())
      .catch((error) => {
        log.warn('[electron] browser panel cookie flush before quit failed:', error);
      });
    await Promise.race([
      Promise.all([...pages, panelCookies]),
      new Promise((resolve) => setTimeout(resolve, RENDERER_STORAGE_FLUSH_TIMEOUT_MS)),
    ]);
    for (const storageSession of [session.defaultSession, panelSession]) {
      try {
        storageSession.flushStorageData();
      } catch (error) {
        log.warn('[electron] storage flush before quit failed:', error);
      }
    }
  };

  const prepareForQuit = () => {
    void stopIdleUpdate();
    state.quitRequested = true;
    state.quitConfirmed = true;
    state.installingUpdate = false;
    state.quitConfirmationPending = false;

    if (state.trayController) {
      try {
        state.trayController.destroy();
      } catch {
        void 0;
      }
      state.trayController = null;
    }
    if (state.trayFocusListener) {
      app.removeListener('browser-window-focus', state.trayFocusListener);
      state.trayFocusListener = null;
    }
    try {
      globalShortcut.unregisterAll();
    } catch {
      void 0;
    }
    if (state.miniChatFocusListener) {
      app.removeListener('browser-window-focus', state.miniChatFocusListener);
      state.miniChatFocusListener = null;
    }

    if (state.mainWindow && !state.mainWindow.isDestroyed()) {
      try {
        debounceWindowStatePersist(state.mainWindow, true);
      } catch {
        void 0;
      }
    }

    setDesktopKeepAwakeActive(state, false);

    return Promise.all([flushRendererStorage(), shutdownBackgroundServices(), windowGeometryState.settled(), contextWindowController.flushGeometry()]);
  };

  // An installed .deb or .rpm updates through pkexec, which app.relaunch()'s
  // no_new_privs process can no longer run; see linux-relaunch.mjs.
  const isLinuxPackageInstall = () => process.platform === 'linux'
    && app.isPackaged
    && ['deb', 'rpm'].includes(readLinuxPackageType());

  // `electron:dev` owns the HMR server and tears it down when Electron exits, and
  // app.relaunch() would rerun the relative `./entry.mjs` from the home directory
  // this process chdirs to. Under that script a relaunch exits with the code it
  // passes in, and the script starts Electron again.
  const devRelaunchExitCode = Number(process.env.OHPICHAMBER_ELECTRON_DEV_RELAUNCH_EXIT_CODE) || null;

  /** Arranges the next launch and returns the exit code to quit with. */
  const relaunchApp = () => {
    if (devRelaunchExitCode) return devRelaunchExitCode;
    if (isLinuxPackageInstall()) relaunchAfterExit();
    else app.relaunch();
    return 0;
  };

  const systemShutdown = createSystemShutdownTracker({ onCommitted: () => { state.quitRequested = true; } });
  const installAllowedOnQuit = (candidate, relaunch) => canInstallOnQuit({
    candidate, current: state.pendingUpdate, relaunch, shutdown: systemShutdown, enabled: automaticDesktopUpdatesEnabled,
  });

  const performConfirmedQuit = async ({ relaunch = false, applyAutomaticUpdate = true } = {}) => {
    if (state.updateInstallPending) {
      log.info('[electron] quit suppressed: update install owns the exit');
      return;
    }
    if (state.quitInProgress) return;
    if (applyAutomaticUpdate && installAllowedOnQuit(state.pendingUpdate, relaunch)) {
      await installDownloadedUpdate({ automatic: true, relaunch }).catch(() => { });
      return;
    }
    state.quitInProgress = true;

    try {
      await prepareForQuit();
    } catch (error) {
      log.warn('[electron] background shutdown failed:', error);
    } finally {
      app.exit(relaunch ? relaunchApp() : 0);
    }
  };

  // Hard-stop signals (`Ctrl+C` on `electron:dev`, an external `kill`/SIGTERM,
  // terminal close) bypass the normal app-quit flow — which would orphan the
  // in-process web server and its supervised Agent Service child. Run the same background
  // teardown the quit path uses (which kills the sidecar), then exit. The startup
  // reaper remains the backstop for an unhandled hard crash (SIGKILL).
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => {
      systemShutdown.commit();
      void performConfirmedQuit({ applyAutomaticUpdate: false });
    });
  }

  const requestQuitWithConfirmation = async () => {
    await refreshQuitRiskFlags();

    if (!shouldRequireQuitConfirmation()) {
      performConfirmedQuit();
      return;
    }

    if (state.quitConfirmationPending) {
      return;
    }
    state.quitConfirmationPending = true;

    const windows = BrowserWindow.getAllWindows().filter((window) => !window.isDestroyed());
    const visible = windows.find((window) => window.isVisible());
    if (!visible) {
      const hidden = windows.find((window) => !window.isVisible());
      if (hidden) {
        showWindow(hidden);
        hidden.focus();
      }
    }

    try {
      const result = await dialog.showMessageBox({
        type: 'warning',
        title: 'Quit OhPiChamber?',
        message: 'Quit OhPiChamber?',
        detail: quitConfirmationMessage(),
        buttons: ['Quit', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
      });
      state.quitConfirmationPending = false;
      if (result.response === 0) {
        performConfirmedQuit();
      }
    } catch (error) {
      state.quitConfirmationPending = false;
      log.warn('[electron] quit confirmation dialog failed:', error);
    } finally {
      if (!state.quitConfirmed && !state.updateInstallPending && !state.installingUpdate && !systemShutdown.isCommitted()) state.quitRequested = false;
    }
  };

  const refreshQuitRiskFlags = async () => {
    if (state.serverHandle && typeof state.serverHandle.getQuitRiskStatus === 'function') {
      try {
        const status = /** @type {import('ohpichamber/server/index.js').QuitRiskStatus | null | undefined} */ (await state.serverHandle.getQuitRiskStatus());
        const scheduled = status?.scheduledTasks;
        if (scheduled && typeof scheduled === 'object') {
          const enabledCount = Number(scheduled.enabledScheduledTasksCount ?? 0);
          const runningCount = Number(scheduled.runningScheduledTasksCount ?? 0);
          quitRisk.enabledScheduledTasksCount = Number.isFinite(enabledCount) ? enabledCount : 0;
          quitRisk.runningScheduledTasksCount = Number.isFinite(runningCount) ? runningCount : 0;
          quitRisk.hasEnabledScheduledTasks = Boolean(scheduled.hasEnabledScheduledTasks) || quitRisk.enabledScheduledTasksCount > 0;
          quitRisk.hasRunningScheduledTasks = Boolean(scheduled.hasRunningScheduledTasks) || quitRisk.runningScheduledTasksCount > 0;
        }
        quitRisk.hasActiveTunnel = Boolean(status?.tunnel?.active);
        return;
      } catch {
        void 0;
      }
    }

    const base = typeof state.sidecarUrl === 'string' ? state.sidecarUrl.trim().replace(/\/$/, '') : '';
    if (!base) return;

    const scheduledUrl = `${base}/api/ohpichamber/scheduled-tasks/status`;
    const tunnelUrl = `${base}/api/ohpichamber/tunnel/status`;

    const fetchJson = async (url) => {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(2_000) });
        if (!response.ok) return null;
        return await response.json();
      } catch {
        return null;
      }
    };

    const [scheduled, tunnel] = await Promise.all([fetchJson(scheduledUrl), fetchJson(tunnelUrl)]);

    if (scheduled && typeof scheduled === 'object') {
      const enabledCount = Number(scheduled.enabledScheduledTasksCount ?? 0);
      const runningCount = Number(scheduled.runningScheduledTasksCount ?? 0);
      quitRisk.enabledScheduledTasksCount = Number.isFinite(enabledCount) ? enabledCount : 0;
      quitRisk.runningScheduledTasksCount = Number.isFinite(runningCount) ? runningCount : 0;
      quitRisk.hasEnabledScheduledTasks = Boolean(scheduled.hasEnabledScheduledTasks) || quitRisk.enabledScheduledTasksCount > 0;
      quitRisk.hasRunningScheduledTasks = Boolean(scheduled.hasRunningScheduledTasks) || quitRisk.runningScheduledTasksCount > 0;
    }

    if (tunnel && typeof tunnel === 'object') {
      quitRisk.hasActiveTunnel = Boolean(tunnel.active);
    }
  };

  return {
    shutdownBackgroundServices, flushRendererStorage, isLinuxPackageInstall, systemShutdown,
    installAllowedOnQuit, performConfirmedQuit, requestQuitWithConfirmation,
  };
};
