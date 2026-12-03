import os from 'node:os';
import path from 'node:path';
import { assignInjectedEnv } from 'ohpichamber/server/lib/injected-env.js';

export function configureDevDataDir(env, packaged, home = os.homedir()) {
  if (packaged || env.OHPICHAMBER_DATA_DIR?.trim()) return;
  assignInjectedEnv(env, {
    OHPICHAMBER_DATA_DIR: path.join(home, '.config', 'ohpichamber-dev'),
  });
}
