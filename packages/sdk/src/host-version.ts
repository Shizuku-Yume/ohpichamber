const CORE_VERSION = /^(\d+)\.(\d+)\.(\d+)$/;
/** `3.0.0` or `>=3.0.0`. Ranges beyond a floor are not accepted. */
export const OHPICHAMBER_ENGINE_PATTERN = /^(>=)?\d+\.\d+\.\d+$/;

type OhPiChamberVersionParts = {
  major: number;
  minor: number;
  patch: number;
};

export const parseOhPiChamberVersion = (value: string): OhPiChamberVersionParts | null => {
  const core = String(value || '').trim().replace(/^v/i, '').split(/[-+]/)[0] ?? '';
  const match = CORE_VERSION.exec(core);
  if (!match) {
    return null;
  }
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
};

export const compareOhPiChamberVersions = (left: string, right: string): number => {
  const a = parseOhPiChamberVersion(left);
  const b = parseOhPiChamberVersion(right);
  if (!a || !b) {
    return 0;
  }
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  return a.patch - b.patch;
};

/** Normalize `>=3.0.0` / `3.0.0` to the floor version string. */
export const ohPiChamberEngineMinimum = (engine: string): string | null => {
  const trimmed = engine.trim();
  if (!OHPICHAMBER_ENGINE_PATTERN.test(trimmed)) {
    return null;
  }
  const floor = trimmed.startsWith('>=') ? trimmed.slice(2) : trimmed;
  return parseOhPiChamberVersion(floor) ? floor : null;
};

/**
 * True when this OhPiChamber build is new enough for the guest's `engines.ohpichamber`.
 * Unknown host versions fail closed when an engine is declared.
 */
export const hostMeetsOhPiChamberEngine = (
  hostVersion: string,
  engine: string,
): boolean => {
  const minimum = ohPiChamberEngineMinimum(engine);
  if (!minimum) {
    return false;
  }
  if (!parseOhPiChamberVersion(hostVersion)) {
    return false;
  }
  return compareOhPiChamberVersions(hostVersion, minimum) >= 0;
};
