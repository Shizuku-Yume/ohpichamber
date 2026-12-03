import { isRecord as isObjectRecord } from '../shared/guards.js';
import type { OhPiChamberMetadata, SessionMetadata, StoredPins } from './contracts.js';

export const isSessionMetadata = (value: unknown): value is SessionMetadata => isObjectRecord(value);

export const isOhPiChamberMetadata = (value: unknown): value is OhPiChamberMetadata => isObjectRecord(value);

export const isStoredPins = (value: unknown): value is StoredPins => isObjectRecord(value);

export const isNonEmptyString = (value: unknown): value is string => (
  typeof value === 'string' && value.trim().length > 0
);

export const hasMessage = (value: unknown): value is { message: unknown } => (
  value !== null && value !== undefined && 'message' in Object(value)
);
