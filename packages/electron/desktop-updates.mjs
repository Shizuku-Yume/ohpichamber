import { app, BrowserWindow, systemPreferences } from 'electron';
import log from 'electron-log/main.js';
import { readSettingsRoot } from './early-startup.mjs';
import { handleDesktopUpdatePreferenceCommand, readAutoUpdateEnabled } from './auto-update.mjs';
import updaterPkg from 'electron-updater';
import { createDesktopIdleUpdate } from './idle-update-window.mjs';
import { assertUpdaterCapability, enableMacosDirectContentsUpdates, readLinuxPackageType } from './updater-capability.mjs';
import { installLinuxPackage } from './linux-package-install.mjs';
import {
  downloadPendingDesktopUpdate, markDesktopUpdateDownloaded, refreshPendingDesktopUpdate, stageAutomaticDesktopUpdate,
} from './updater-check.mjs';
import { resolveUpdaterChannel } from './updater-channel.mjs';
import {
  PRODUCTION_UPDATER_FEED,
  resolveUpdaterFeed,
} from './updater-feed.mjs';
import { fetchUpdateNotes } from 'ohpichamber/server/lib/changelog/update-notes.js';
import { compareVersions } from 'ohpichamber/server/lib/version-order.js';

const { autoUpdater } = updaterPkg;

const mapUpdaterProgressEvent = (payload) => ({
  event: payload.event,
  data: payload.data,
});

const setTaskbarProgress = (value) => {
  if (process.platform !== 'win32') return;
  for (const browserWindow of BrowserWindow.getAllWindows()) {
    if (!browserWindow.isDestroyed()) {
      browserWindow.setProgressBar(value);
    }
  }
};

const UPDATER_E2E_BUILD = typeof __OHPICHAMBER_UPDATER_E2E_BUILD__ !== 'undefined'
  && __OHPICHAMBER_UPDATER_E2E_BUILD__ === true;

/**
 * Coordinate background staging, manual installation and install-on-quit.
 *
 * @param {object} deps
 * @param {import('./electron-types.d.ts').ElectronAppState} deps.state
 * @param {string} deps.APP_VERSION
 * @param {() => boolean} deps.isLinuxPackageInstall
 * @param {(mutate: (settings: Record<string, unknown>) => void) => Promise<void>} deps.mutateSettingsRoot
 * @param {(event: string, detail?: unknown) => void} deps.emitToAllWindows
 * @param {ReturnType<typeof import('./auto-update.mjs').createSystemShutdownTracker>} deps.systemShutdown
 * @param {(options: { relaunch?: boolean, applyAutomaticUpdate?: boolean }) => Promise<void>} deps.performConfirmedQuit
 * @param {() => Promise<unknown>} deps.shutdownBackgroundServices
 * @param {() => Promise<unknown>} deps.flushRendererStorage
 * @param {(candidate: import('./electron-types.d.ts').PendingDesktopUpdate | null, relaunch: boolean) => boolean} deps.installAllowedOnQuit
 * @param {(url: string) => boolean} deps.isLocalRuntimeUrl
 * @param {() => string} deps.getMenuLocale
 * @param {(window: BrowserWindow, immediate: boolean) => void} deps.debounceWindowStatePersist
 */
export const createDesktopUpdates = ({
  state, APP_VERSION, isLinuxPackageInstall, mutateSettingsRoot, emitToAllWindows,
  systemShutdown, performConfirmedQuit, shutdownBackgroundServices, flushRendererStorage,
  installAllowedOnQuit, isLocalRuntimeUrl, getMenuLocale, debounceWindowStatePersist,
}) => {
  /**
   * Points the updater at the fork's GitHub Releases feed. Called before every
   * check, and again when a build carrying the compile-time E2E marker swaps in
   * the loopback feed. Re-setting the same feed would replace the provider that
   * a download in flight reads from, so it happens once per feed.
   */
  const applyUpdaterFeed = () => {
    const feed = /** @type {import('./electron-types.d.ts').UpdaterFeed} */ (resolveUpdaterFeed({ testBuild: UPDATER_E2E_BUILD }));
    const feedKey = feed.provider === 'github' ? `${feed.owner}/${feed.repo}` : feed.url;
    const currentKey = state.updaterFeed
      ? (state.updaterFeed.provider === 'github' ? `${state.updaterFeed.owner}/${state.updaterFeed.repo}` : state.updaterFeed.url)
      : null;
    if (currentKey !== null && currentKey === feedKey) return;
    // The published feed carries the Windows ARM64 manifest; the E2E fixture does not.
    const manifestChannel = feed === PRODUCTION_UPDATER_FEED
      ? resolveUpdaterChannel({ platform: process.platform, architecture: process.arch })
      : null;
    if (manifestChannel) {
      autoUpdater.channel = manifestChannel;
    }
    autoUpdater.setFeedURL(feed);
    state.updaterFeed = feed;
    log.info('[electron] updater feed configured', {
      provider: feed.provider,
      target: feedKey,
      manifest: manifestChannel || 'latest',
    });
  };

  const supportsAutomaticDesktopUpdates = () => {
    if (!app.isPackaged || isLinuxPackageInstall()) return false;
    if (process.platform === 'darwin' && !app.isInApplicationsFolder()) return false;
    try {
      assertUpdaterCapability({ packaged: true });
      return true;
    } catch {
      return false;
    }
  };

  const automaticDesktopUpdatesEnabled = () => readSettingsRoot().desktopAutoUpdateEnabled !== false
    && supportsAutomaticDesktopUpdates();

  const refreshDesktopUpdate = () => {
    applyUpdaterFeed();
    return refreshPendingDesktopUpdate({ autoUpdater, currentVersion: APP_VERSION, state });
  };

  const checkForAutomaticDesktopUpdate = () => stageAutomaticDesktopUpdate({
    enabled: () => !state.quitRequested && !state.updateInstallPending && !state.installingUpdate
      && automaticDesktopUpdatesEnabled(),
    check: refreshDesktopUpdate,
    download: () => downloadPendingDesktopUpdate({ autoUpdater, state }),
  }).catch((error) => log.warn('[electron] automatic desktop update failed:', error.message));

  /**
   * @param {string} label
   * @returns {import('electron').MenuItemConstructorOptions}
   */
  const automaticDesktopUpdateMenuItem = (label) => ({
    type: 'checkbox',
    label,
    checked: readSettingsRoot().desktopAutoUpdateEnabled !== false,
    visible: supportsAutomaticDesktopUpdates(),
    click: async (item) => {
      try {
        await mutateSettingsRoot((root) => {
          root.desktopAutoUpdateEnabled = item.checked;
        });
        if (item.checked) void checkForAutomaticDesktopUpdate();
      } catch (error) {
        item.checked = readSettingsRoot().desktopAutoUpdateEnabled !== false;
        log.warn('[electron] could not save automatic desktop update preference:', error instanceof Error ? error.message : String(error));
      }
    },
  });

  const setupAutoUpdater = () => {
    if (!app.isPackaged) return;
    enableMacosDirectContentsUpdates({ app, systemPreferences });
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.allowPrerelease = false;
    autoUpdater.fullChangelog = true;
    autoUpdater.disableWebInstaller = false;
    autoUpdater.logger = log;
    applyUpdaterFeed();

    autoUpdater.on('download-progress', (progress) => {
      const total = Number(progress.total || 0);
      const transferred = Number(progress.transferred || 0);
      setTaskbarProgress(total > 0 ? Math.max(0, Math.min(1, transferred / total)) : 0.01);
      emitToAllWindows('ohpichamber:update-progress', mapUpdaterProgressEvent({
        event: 'Progress',
        data: {
          chunkLength: Math.max(0, Math.round(progress.bytesPerSecond || 0)),
          downloaded: Math.round(progress.transferred || 0),
          total: Math.round(progress.total || 0),
        },
      }));
    });

    autoUpdater.on('update-downloaded', (info) => {
      log.info(`[electron] update-downloaded version=${info?.version || 'unknown'}`);
      setTaskbarProgress(-1);
      markDesktopUpdateDownloaded(state.pendingUpdate, info);
      if (state.pendingUpdate?.downloaded && state.pendingUpdate.version === info?.version) {
        const release = { version: state.pendingUpdate.version, channel: 'stable' };
        void idleUpdateController.noteRelease(release);
        emitToAllWindows('ohpichamber:update-downloaded', release);
      }
    });

    autoUpdater.on('error', (err) => {
      setTaskbarProgress(-1);
      log.error('[electron] autoUpdater error', err);
    });
    if (supportsAutomaticDesktopUpdates()) {
      setTimeout(checkForAutomaticDesktopUpdate, 15_000).unref();
      setInterval(checkForAutomaticDesktopUpdate, 60 * 60_000).unref();
    }
  };

  // quitAndInstall() reports failures (rejected code signature, a Squirrel
  // session already disabled by an earlier failure) asynchronously on the
  // 'error' event, long after the call returns. Give the install that long to
  // either take the app down or report why it did not.
  const UPDATE_INSTALL_GRACE_MS = 15_000;
  // On macOS the cached ZIP still needs to be unpacked and signature-checked
  // by Squirrel before it can take over the exit.
  const MAC_AUTOMATIC_UPDATE_INSTALL_GRACE_MS = 120_000;

  // Releasing terminals, the supervised Agent Service, and SSH sessions must not
  // hold the installer hostage: a stuck session would otherwise keep the app on
  // the old version forever. The backend's own stop() is already bounded; this
  // bounds everything the install path waits on, beyond the backend's 35s limit.
  const UPDATE_SHUTDOWN_TIMEOUT_MS = 40_000;

  /**
   * Hand the downloaded update to the platform installer and keep the IPC call
   * open until the app quits or the updater reports a failure, so a rejected
   * install reaches the renderer instead of dying in the log. Restores the
   * quit/install flags when the install never happens.
   */
  const installDownloadedUpdate = ({ automatic = false, relaunch = true } = {}) => new Promise((resolve, reject) => {
    let settled = false;
    let graceTimer;
    let backendStopped = false;
    const candidate = state.pendingUpdate;
    if (systemShutdown.isActive()) {
      reject(new Error('Update installation skipped during system shutdown'));
      return;
    }

    // Hold the process from here until the installer has control. Every quit
    // path checks this, so closing the last window during shutdown can no longer
    // end the app with the install still pending.
    state.updateInstallPending = true;

    const rollbackQuitState = () => {
      state.updateInstallPending = false;
      state.quitRequested = systemShutdown.isCommitted();
      state.installingUpdate = false;
    };

    const fail = (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(graceTimer);
      autoUpdater.off('error', fail);
      rollbackQuitState();
      log.error('[electron] update install failed', error);
      reject(error instanceof Error ? error : new Error(String(error)));
      // The backend is gone and does not restart in place, so a failure from
      // here on (a cancelled Linux password prompt is the common one) would
      // leave a window that reaches no server. Come back on the current version.
      if (backendStopped) {
        void performConfirmedQuit({ relaunch: relaunch && !systemShutdown.isActive(), applyAutomaticUpdate: false });
      }
    };

    autoUpdater.on('error', fail);

    // Defer so the renderer's invoke channel is idle before the app starts
    // shutting down.
    setImmediate(async () => {
      let shutdownTimer;
      try {
        // Stop the backend first, then declare the quit intent, then hand over.
        // The flags exist only to let the installer's own quit through the
        // hide-on-close and confirmation guards, so nothing sets them while the
        // app is still doing work that can fail.
        backendStopped = true;
        await Promise.race([
          Promise.all([shutdownBackgroundServices(), ...(automatic ? [flushRendererStorage()] : [])]),
          new Promise((resolveTimeout) => {
            shutdownTimer = setTimeout(() => {
              log.warn('[electron] background shutdown timed out before update install; continuing');
              resolveTimeout(null);
            }, UPDATE_SHUTDOWN_TIMEOUT_MS);
          }),
        ]);
        if (settled) return;
        if (systemShutdown.isActive() || (automatic && !installAllowedOnQuit(candidate, relaunch))) {
          settled = true;
          autoUpdater.off('error', fail);
          state.updateInstallPending = false;
          resolve(null);
          void performConfirmedQuit({ applyAutomaticUpdate: false });
          return;
        }
        if (isLinuxPackageInstall()) {
          // Our own async install: the window keeps drawing through the
          // password prompt, and a rejection lands in fail() like any other.
          log.info('[electron] installing the downloaded package');
          // The prompt can stay open for minutes, and a background update check
          // failing meanwhile must not relaunch the app under a running install.
          // This install reports its own failure through the await.
          autoUpdater.off('error', fail);
          await installLinuxPackage({
            packageType: readLinuxPackageType(),
            file: state.pendingUpdate?.downloadedFile,
          });
          settled = true;
          autoUpdater.off('error', fail);
          resolve(null);
          log.info('[electron] package installed; restarting into the new version');
          state.updateInstallPending = false;
          void performConfirmedQuit({ relaunch: true, applyAutomaticUpdate: false });
          return;
        }
        // Start the installer error window after terminal cleanup, which can
        // legitimately take longer than UPDATE_INSTALL_GRACE_MS.
        graceTimer = setTimeout(() => {
          if (settled) return;
          if (automatic) {
            fail(new Error('Automatic update installer did not take over the exit'));
            return;
          }
          settled = true;
          autoUpdater.off('error', fail);
          resolve(null);
        }, automatic && process.platform === 'darwin'
          ? MAC_AUTOMATIC_UPDATE_INSTALL_GRACE_MS
          : UPDATE_INSTALL_GRACE_MS);
        state.quitRequested = true;
        state.installingUpdate = true;
        state.quitConfirmationPending = false;
        log.info(`[electron] handing control to the platform installer (automatic=${automatic})`);
        if (automatic) {
          autoUpdater.autoRunAppAfterInstall = relaunch;
          autoUpdater.quitAndInstall(true, relaunch);
        } else {
          autoUpdater.quitAndInstall();
        }
        // The installer owns the exit from here; other quit paths may run again.
        state.updateInstallPending = false;
      } catch (error) {
        fail(error);
      } finally {
        clearTimeout(shutdownTimer);
      }
    });
  });

  const idleUpdateController = createDesktopIdleUpdate({
    state,
    emitToAllWindows,
    isLocalRuntimeUrl,
    install: () => installDownloadedUpdate(),
    locale: getMenuLocale,
  });

  const parseRelevantChangelogNotes = (fromVersion, toVersion) => fetchUpdateNotes(fromVersion, toVersion, compareVersions);

  const commands = {
    'desktop_check_for_updates': async () => {
      assertUpdaterCapability({ packaged: app.isPackaged });
      const currentVersion = APP_VERSION;
      const { available, updateInfo, nextVersion } = await refreshDesktopUpdate();
      const body =
        (typeof updateInfo?.releaseNotes === 'string' && updateInfo.releaseNotes.trim() ? updateInfo.releaseNotes : null) ||
        await parseRelevantChangelogNotes(currentVersion, nextVersion);
      void idleUpdateController.noteRelease(state.pendingUpdate?.downloaded ? {
        version: state.pendingUpdate.version,
        channel: 'stable',
      } : null);
      return {
        available,
        downloaded: state.pendingUpdate?.downloaded === true,
        currentVersion,
        version: available ? nextVersion : null,
        body: body || null,
        date:
          (typeof updateInfo?.releaseDate === 'string' && updateInfo.releaseDate) ||
          null,
      };
    },
    'desktop_download_and_install_update': async () => {
      assertUpdaterCapability({ packaged: app.isPackaged });
      if (!state.pendingUpdate) {
        throw new Error('No pending update');
      }
      state.pendingUpdate.manual = true;
      setTaskbarProgress(0.01);
      emitToAllWindows('ohpichamber:update-progress', mapUpdaterProgressEvent({
        event: 'Started',
        data: {
          contentLength: null,
        },
      }));
      try {
        await downloadPendingDesktopUpdate({ autoUpdater, state });
        emitToAllWindows('ohpichamber:update-progress', mapUpdaterProgressEvent({
          event: 'Finished',
          data: {},
        }));
        return null;
      } finally {
        setTaskbarProgress(-1);
      }
    },
    'desktop_get_auto_update': async (_browserWindow, args) => {
      return handleDesktopUpdatePreferenceCommand({
        command: 'desktop_get_auto_update',
        args,
        readAutoUpdateEnabled: () => readAutoUpdateEnabled(readSettingsRoot),
        isSupported: () => supportsAutomaticDesktopUpdates(),
        mutateSettingsRoot,
        onAutoUpdateEnabled: () => void checkForAutomaticDesktopUpdate(),
      });
    },
    'desktop_set_auto_update': async (_browserWindow, args) => {
      return handleDesktopUpdatePreferenceCommand({
        command: 'desktop_set_auto_update',
        args,
        readAutoUpdateEnabled: () => readAutoUpdateEnabled(readSettingsRoot),
        isSupported: () => supportsAutomaticDesktopUpdates(),
        mutateSettingsRoot,
        onAutoUpdateEnabled: () => void checkForAutomaticDesktopUpdate(),
      });
    },
    'desktop_get_idle_update': async () => idleUpdateController.snapshot(),
    'desktop_queue_idle_update': async () => {
      assertUpdaterCapability({ packaged: app.isPackaged });
      if (!state.pendingUpdate?.downloaded) throw new Error('No downloaded update');
      if (process.platform === 'darwin' && typeof app.isInApplicationsFolder === 'function' && !app.isInApplicationsFolder()) {
        throw new Error('Desktop update requires OhPiChamber.app to be installed in /Applications');
      }
      return await idleUpdateController.queue({ version: state.pendingUpdate.version, channel: 'stable' });
    },
    'desktop_cancel_idle_update': async () => await idleUpdateController.cancel(),
    'desktop_restart': async () => {
      const applyUpdate = Boolean(state.pendingUpdate?.downloaded && app.isPackaged
        && (state.pendingUpdate.manual || automaticDesktopUpdatesEnabled()));
      if (applyUpdate) assertUpdaterCapability({ packaged: app.isPackaged });
      log.info(`[electron] desktop_restart applyUpdate=${applyUpdate} packaged=${app.isPackaged}`);
      if (applyUpdate && process.platform === 'darwin' && typeof app.isInApplicationsFolder === 'function') {
        try {
          if (!app.isInApplicationsFolder()) {
            throw new Error('Desktop update requires OhPiChamber.app to be installed in /Applications');
          }
        } catch (error) {
          log.warn('[electron] desktop_restart blocked', error);
          throw error;
        }
      }
      if (applyUpdate) {
        // A previous restart click may still be installing: Squirrel accepts
        // one quitAndInstall() per app session, so a second call throws
        // SQRLUpdaterErrorInvalidState, and installDownloadedUpdate()'s
        // fail() path would roll the quit state back while the first install
        // is still in flight (#3670). updateInstallPending latches
        // synchronously when the install starts and covers the backend-shutdown
        // window; installingUpdate covers the tail after the installer has
        // taken over the exit. A duplicate click joins the same restart
        // instead of starting a second install.
        if (state.updateInstallPending || state.installingUpdate) {
          log.info('[electron] desktop_restart ignored, update install already in flight');
          return null;
        }
        // The quit/install flags belong to installDownloadedUpdate(), which
        // sets them once the backend is down and the installer is about to take
        // over. Setting them here left a window in which closing the last
        // window quit the app with the install still pending (#3027).
        if (state.mainWindow && !state.mainWindow.isDestroyed()) {
          try {
            debounceWindowStatePersist(state.mainWindow, true);
          } catch {
            void 0;
          }
        }
        return await idleUpdateController.beginInstall();
      }
      // Defer so the IPC reply flushes before the app starts shutting down.
      // Without this, relaunch can race with the renderer's pending invoke and
      // the restart appears to do nothing from the UI side.
      setImmediate(() => {
        void performConfirmedQuit({ relaunch: true });
      });
      return null;
    },
  };

  return {
    commands, idleUpdateController, automaticDesktopUpdatesEnabled, installDownloadedUpdate,
    automaticDesktopUpdateMenuItem, setupAutoUpdater,
  };
};
