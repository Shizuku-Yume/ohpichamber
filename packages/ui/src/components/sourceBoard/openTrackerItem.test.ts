import { describe, expect, test } from 'bun:test';
import { githubLikeDescriptor, mergeHostDescriptor, acmeDescriptor } from '@/lib/source-control/providers/descriptor.fixture';
import { createRepositoryUrlMatcher } from '@/lib/source-control/repositoryUrlMatcher';
import { isSameRepositoryItemLink, trackerItemLabel, trackerTargetOfUrl } from './openTrackerItem';

const urls = createRepositoryUrlMatcher([githubLikeDescriptor(), mergeHostDescriptor()], []);

describe('trackerTargetOfUrl', () => {
  test('names what a link opens as', () => {
    expect(trackerTargetOfUrl('https://github.com/openchamber/openchamber/pull/4500', urls)).toEqual({ source: 'repository', kind: 'pull' });
    expect(trackerTargetOfUrl('https://github.com/openchamber/openchamber/issues/4483', urls)).toEqual({ source: 'repository', kind: 'issue' });
    expect(trackerTargetOfUrl('https://merge.example.com/group/sub/app/-/merge_requests/7', urls)).toEqual({ source: 'repository', kind: 'pull' });
    expect(trackerTargetOfUrl('https://merge.example.com/group/sub/app/-/issues/3', urls)).toEqual({ source: 'repository', kind: 'issue' });
  });

  test('leaves anything else to the browser', () => {
    expect(trackerTargetOfUrl('#12', urls)).toBeNull();
    expect(trackerTargetOfUrl('https://example.com/tickets/12', urls)).toBeNull();
    expect(trackerTargetOfUrl('https://github.com/openchamber/openchamber', urls)).toBeNull();
    expect(trackerTargetOfUrl('https://linear.app/ohpichamber/issue/ope-282/some-title', urls)).toBeNull();
  });
});

describe('isSameRepositoryItemLink', () => {
  test('matches the item a link names, whatever page of it the link opens', () => {
    const pull = 'https://github.com/BendingSpoons/athena/pull/2553';
    expect(isSameRepositoryItemLink(pull, 'https://github.com/bendingspoons/athena/pull/2553/files', urls)).toBe(true);
    expect(isSameRepositoryItemLink(pull, 'https://github.com/BendingSpoons/athena/issues/2553', urls)).toBe(true);
    expect(isSameRepositoryItemLink(pull, 'https://github.com/BendingSpoons/athena/pull/2566', urls)).toBe(false);
    expect(isSameRepositoryItemLink(pull, 'https://github.com/other/athena/pull/2553', urls)).toBe(false);
  });

  test('tells merge-request issues and merge requests apart', () => {
    const request = 'https://merge.example.com/group/app/-/merge_requests/7';
    expect(isSameRepositoryItemLink(request, 'https://merge.example.com/group/app/-/merge_requests/7/diffs', urls)).toBe(true);
    expect(isSameRepositoryItemLink(request, 'https://merge.example.com/group/app/-/issues/7', urls)).toBe(false);
    expect(isSameRepositoryItemLink('#7', '#7', urls)).toBe(false);
  });
});

describe('trackerItemLabel', () => {
  test('names a tab the way its host numbers the item', () => {
    expect(trackerItemLabel('https://github.com/openchamber/openchamber/pull/4500/files', urls)).toBe('#4500');
    expect(trackerItemLabel('https://merge.example.com/group/app/-/merge_requests/7', urls)).toBe('!7');
    expect(trackerItemLabel('https://merge.example.com/group/app/-/issues/7', urls)).toBe('#7');
    expect(trackerItemLabel('https://linear.app/ohpichamber/issue/ope-282/some-title', urls)).toBeNull();
    expect(trackerItemLabel('https://example.com/tickets/12', urls)).toBeNull();
  });
});

describe('a provider the UI has no code for', () => {
  const acme = createRepositoryUrlMatcher([githubLikeDescriptor(), mergeHostDescriptor(), acmeDescriptor()], []);

  test('opens, labels and compares its links through its own patterns', () => {
    const link = 'https://forge.example.com/team/tool/pulls/9';
    expect(trackerTargetOfUrl(link, acme)).toEqual({ source: 'repository', kind: 'pull' });
    expect(trackerItemLabel(link, acme)).toBe('#9');
    expect(isSameRepositoryItemLink(link, 'https://forge.example.com/Team/Tool/pulls/9/files', acme)).toBe(true);
    // Without its descriptor the link is nobody's.
    expect(trackerTargetOfUrl(link, urls)).toBeNull();
  });
});
