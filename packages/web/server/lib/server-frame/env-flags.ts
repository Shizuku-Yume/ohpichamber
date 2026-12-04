import { isString } from '../shared/object-guards.js';

export type EnvFlagValue = string | boolean | number | undefined;

export const isEnvFlagEnabled = (value: EnvFlagValue): boolean => {
  if (value === true || value === 1) return true;
  if (!isString(value)) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === '1' || normalized === 'true';
};

export const isEnvFlagDisabled = (value: EnvFlagValue): boolean => {
  if (value === false || value === 0) return true;
  if (!isString(value)) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === '0' || normalized === 'false';
};

interface ProcessEnvSource {
  env: {
    OHPICHAMBER_SKIP_API_COMPRESSION?: string | undefined;
    OHPICHAMBER_COMPRESS_API?: string | undefined;
    OHPICHAMBER_RUNTIME?: string | undefined;
  };
}

export const shouldSkipApiCompression = (processLike: ProcessEnvSource): boolean => {
  if (isEnvFlagEnabled(processLike.env.OHPICHAMBER_SKIP_API_COMPRESSION)) return true;
  if (isEnvFlagEnabled(processLike.env.OHPICHAMBER_COMPRESS_API)) return false;
  if (isEnvFlagDisabled(processLike.env.OHPICHAMBER_COMPRESS_API)) return true;
  return processLike.env.OHPICHAMBER_RUNTIME === 'desktop';
};

interface DesktopNotifyEnvSource {
  env: {
    OHPICHAMBER_DESKTOP_NOTIFY?: string | undefined;
    OHPICHAMBER_RUNTIME?: string | undefined;
  };
  argv?: (string | undefined)[] | undefined;
}

export const detectDesktopNotify = (processLike: DesktopNotifyEnvSource): boolean => {
  if (processLike.env.OHPICHAMBER_DESKTOP_NOTIFY === 'true') {
    return true;
  }

  if (processLike.env.OHPICHAMBER_RUNTIME === 'desktop') {
    return true;
  }

  const argv0 = isString(processLike.argv?.[0]) ? processLike.argv[0] : '';
  const argv1 = isString(processLike.argv?.[1]) ? processLike.argv[1] : '';
  return /ohpichamber-server/i.test(argv0) || /ohpichamber-server/i.test(argv1);
};

export const detectPlanModeExperiment = (processLike: {
  env: {
    OPENCODE_EXPERIMENTAL_PLAN_MODE?: string | undefined;
    OPENCODE_EXPERIMENTAL?: string | undefined;
  };
}): boolean => isEnvFlagEnabled(processLike.env.OPENCODE_EXPERIMENTAL_PLAN_MODE)
  || isEnvFlagEnabled(processLike.env.OPENCODE_EXPERIMENTAL);
