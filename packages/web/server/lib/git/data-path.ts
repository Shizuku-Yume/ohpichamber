import os from 'os';
import path from 'path';

export const getOhPiChamberDataPath = () => (
  process.env.OHPICHAMBER_DATA_DIR
    ? path.resolve(process.env.OHPICHAMBER_DATA_DIR)
    : path.join(os.homedir(), '.config', 'ohpichamber')
);
