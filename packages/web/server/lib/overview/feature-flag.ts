import { isString } from '../shared/guards.js';

const TRUTHY = new Set(['1', 'true', 'yes', 'on']);


export const isOverviewFeatureAvailable = () => {
  const raw = process.env.OHPICHAMBER_OVERVIEW_ENABLED;
  return isString(raw) && TRUTHY.has(raw.trim().toLowerCase());
};
