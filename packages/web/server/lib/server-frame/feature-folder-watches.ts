import pathModule from 'node:path';
import fsPromisesModule from 'node:fs/promises';
import { createFolderChangeWatch } from '../fs/folder-change-watch.js';
import { isNotifiableSettingsKey } from '../settings/settings-files.js';
import type { FolderWatchTimer, FolderWatchTimers } from '../fs/folder-change-watch.js';
import type { SettingsFileChange } from '../settings/settings-file-state.js';

const SETTINGS_WATCH_POLL_MS = 1_000;

export const createSettingsFolderWatch = ({
  settingsFilePath, preferencesFilePath,
  emitSettingsChanged, timers, reconcileExternalSettings, subscribeTakenInSettings,
  fsPromises = fsPromisesModule, path = pathModule,
}: {
  settingsFilePath: string;
  preferencesFilePath: string;
  emitSettingsChanged: (change: { source: string; changedKeys: string[] }) => void;
  timers?: FolderWatchTimers<FolderWatchTimer> | undefined;
  reconcileExternalSettings: (change: SettingsFileChange) => Promise<SettingsFileChange[]>;
  subscribeTakenInSettings: (listener: (changes: SettingsFileChange[]) => void) => () => void;
  fsPromises?: typeof fsPromisesModule;
  path?: typeof pathModule;
}) => {
  const watchedFiles = [settingsFilePath, preferencesFilePath];
  let syncing: Promise<void> | null = null;
  let pending = false;

  const announce = (changes: SettingsFileChange[]) => {
    for (const change of changes) {
      const changedKeys = change.changedKeys.filter((key) => isNotifiableSettingsKey(key));
      if (changedKeys.length === 0) continue;
      emitSettingsChanged({ source: change.source, changedKeys });
    }
  };

  const syncSettingsFileChange = async () => {
    if (syncing) {
      pending = true;
      return syncing;
    }
    syncing = (async () => {
      try {
        do {
          pending = false;
          announce(await reconcileExternalSettings({ source: 'settings', changedKeys: [] }));
        } while (pending);
      } catch (error) {
        console.warn('Failed to reconcile the edited settings files:', error);
      } finally {
        syncing = null;
      }
    })();
    return syncing;
  };

  const fingerprint = async () => JSON.stringify(await Promise.all(watchedFiles.map(async (watched) => {
    try {
      return await fsPromises.readFile(watched, 'utf8');
    } catch {
      return '<unreadable>';
    }
  })));

  const watch = createFolderChangeWatch({
    root: path.dirname(settingsFilePath),
    fingerprint,
    onChange: () => syncSettingsFileChange(),
    pollMs: SETTINGS_WATCH_POLL_MS,
    timers,
  });

  const unsubscribeTakenIn = subscribeTakenInSettings(announce);

  return {
    stop: () => {
      unsubscribeTakenIn();
      watch.stop();
    },
  };
};
