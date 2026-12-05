import fs from 'fs';

const fsp = fs.promises;

export const checkPathExists = async (targetPath: string) => {
  try {
    await fsp.stat(targetPath);
    return true;
  } catch {
    return false;
  }
};
