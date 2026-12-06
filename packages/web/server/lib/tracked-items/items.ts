import { sourceControlProviderDescriptors as descriptors } from '../source-control/provider-descriptors.js';
import { isPlainObject } from '../shared/guards.js';
import { isProviderId } from '../source-control/provider-id.js';
import { allowsTopLevelProjects, joinProjectPath } from '../source-control/project-path.js';
import type { ProviderDescriptor } from '../source-control/provider-contract.js';
import type { CachedTrackedState, TrackedItem, TrackedItemInput, TrackedThread } from './contracts.js';

const isText = (value: unknown): value is { trim(): string } => Object.prototype.toString.call(value) === '[object String]';
export const isTrackedItemInput = (value: unknown): value is TrackedItemInput => isPlainObject(value);
export const isCachedTrackedState = (value: unknown): value is CachedTrackedState => isPlainObject(value);

const threadKindOf = (kind: string, descriptor: ProviderDescriptor) => (
  kind === 'pull' || kind === 'issue' || (kind === 'discussion' && descriptor.capabilities.discussions === true) ? kind : null
);
const SEGMENT = /^[^\s/]+$/;
const NAMESPACE = /^[^\s/]+(?:\/[^\s/]+)*$/;

const isSafeInteger = (value: unknown): value is number => Number.isSafeInteger(value);
const isPositiveNumber = (value: unknown): value is number => isSafeInteger(value) && value > 0;

const parseThread = (value: TrackedItemInput, descriptor: ProviderDescriptor): TrackedThread | null => {
  const kind = threadKindOf(isText(value.kind) ? value.kind.trim() : '', descriptor);
  const owner = isText(value.owner) ? value.owner.trim() : '';
  const repo = isText(value.repo) ? value.repo.trim() : '';
  const number = isPositiveNumber(value.number) ? value.number : null;
  if (!kind || !SEGMENT.test(repo) || number === null) return null;
  const topLevel = owner === '' && allowsTopLevelProjects(descriptor);
  if (!topLevel && !(descriptor.trackedItems.nestedOwners ? NAMESPACE : SEGMENT).test(owner)) return null;
  const accountId = isText(value.accountId) ? value.accountId.trim() : '';
  const account = accountId ? { accountId } : {};
  if (descriptor.instance.form === 'origin') {
    const rawInstance = value.instance;
    try {
      const url = new URL(isText(rawInstance) ? rawInstance.trim() : '');
      const instance = url.protocol === 'https:' || url.protocol === 'http:' ? url.origin.toLowerCase() : '';
      return instance ? { provider: descriptor.id, instance, kind, owner, repo, number, ...account } : null;
    } catch {
      return null;
    }
  }
  const instance = (isText(value.instance) ? value.instance.trim() : '').toLowerCase();
  if (!instance && !descriptor.trackedItems.defaultInstance) return null;
  return { provider: descriptor.id, instance: instance || undefined, kind, owner, repo, number, ...account };
};

export function parseTrackedItem(value: TrackedItemInput & { kind: 'pull' | 'issue' | 'discussion' }): TrackedThread | null;
export function parseTrackedItem(value: TrackedItemInput): TrackedItem | null;
export function parseTrackedItem(value: TrackedItemInput): TrackedItem | null {
  if (!isPlainObject(value)) return null;
  const provider = isText(value.provider) ? value.provider.trim() : '';
  if (!isProviderId(provider)) return null;
  const descriptor = descriptors.get(provider);
  return descriptor ? parseThread(value, descriptor) : null;
}

export const threadInstance = (item: TrackedThread) => (
  item.instance ?? descriptors.get(item.provider)?.trackedItems.defaultInstance ?? ''
);

export function trackedItemKey(item: TrackedItem) {
  const thread = `${item.kind}|${joinProjectPath(item.owner, item.repo)}#${item.number}`.toLowerCase();
  const instance = threadInstance(item).toLowerCase();
  const account = item.accountId ? `@${item.accountId}` : '';
  return `${item.provider}|${instance}|${thread}${account}`;
}

export function parseTrackedItems(value: unknown[] | null | undefined, limit: number) {
  if (!Array.isArray(value) || value.length > limit) return null;
  const items = new Map<string, TrackedItem>();
  for (const raw of value) {
    const item = isTrackedItemInput(raw) ? parseTrackedItem(raw) : null;
    if (item) items.set(trackedItemKey(item), item);
  }
  return items;
}
