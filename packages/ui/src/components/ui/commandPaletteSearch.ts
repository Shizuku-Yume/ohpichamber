import type { MatchRange } from '@/lib/search/matchSegments';

export const NO_RANGES: MatchRange[] = [];

const WORD_SEPARATOR = /[^\p{L}\p{N}]+/u;
export const matchesWordStarts = (text: string, query: string): boolean => {
  const words = text.toLowerCase().split(WORD_SEPARATOR).filter(Boolean);
  const tokens = query.toLowerCase().split(WORD_SEPARATOR).filter(Boolean);
  return tokens.length > 0 && tokens.every((token) => words.some((word) => word.startsWith(token)));
};

export const normalizePath = (value: string): string => {
  if (!value) return '';
  const raw = value.replace(/\\/g, '/');
  const hadUncPrefix = raw.startsWith('//');
  let normalized = raw.replace(/\/+/g, '/');
  if (hadUncPrefix && !normalized.startsWith('//')) normalized = `/${normalized}`;
  const isUnixRoot = normalized === '/';
  const isWindowsDriveRoot = /^[A-Za-z]:\/$/.test(normalized);
  if (!isUnixRoot && !isWindowsDriveRoot) normalized = normalized.replace(/\/+$/, '');
  return normalized;
};
