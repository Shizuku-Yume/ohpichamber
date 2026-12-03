import { describe, expect, it } from 'vitest';
import { clearSuggestionPatch, openByJevPatch, readWork, offerReviewPatch, suggestDonePatch, userStatePatch } from './state.js';

const withWork = (work) => ({ ohpichamber: { goal: { id: 'g' }, work } });

describe('session work state', () => {
  it('tracks and closes with user stamps, keeps repeated requests idempotent and never tracks a pin', () => {
    expect(userStatePatch({}, { state: 'open', now: 5, pinnedInWork: false })).toMatchObject({ ohpichamber: { work: { state: 'open', openedBy: 'user', openedAt: 5 } } });
    expect(userStatePatch({}, { state: 'done', now: 6, pinnedInWork: false })).toMatchObject({ ohpichamber: { work: { state: 'done', doneAt: 6 } } });
    expect(userStatePatch(withWork({ state: 'open' }), { state: 'open', now: 5, pinnedInWork: false })).toBeNull();
    expect(userStatePatch(withWork({ state: 'done' }), { state: 'done', now: 5, pinnedInWork: false })).toBeNull();
    for (const metadata of [{ isPinned: true }, { ohpichamber: { pinned: { at: 1 } } }]) {
      expect(userStatePatch(metadata, { state: 'open', now: 5, pinnedInWork: false })).toBeNull();
      expect(userStatePatch(metadata, { state: 'done', now: 5, pinnedInWork: false })).not.toBeNull();
    }
  });

  it('treats a pinned session as any other while pinned ones may be in work', () => {
    for (const metadata of [{ isPinned: true }, { ohpichamber: { pinned: { at: 1 } } }]) {
      expect(openByJevPatch(metadata, { requestAt: 5, now: 10, pinnedInWork: true })).toMatchObject({ ohpichamber: { work: { state: 'open', openedBy: 'jev' } } });
      expect(userStatePatch(metadata, { state: 'open', now: 10, pinnedInWork: true })).toMatchObject({ ohpichamber: { work: { state: 'open', openedBy: 'user' } } });
    }
  });

  it('never opens a pinned session while pinned ones stay out of work', () => {
    expect(openByJevPatch({ isPinned: true }, { requestAt: 5, now: 10, pinnedInWork: false })).toBeNull();
    expect(openByJevPatch({ ohpichamber: { pinned: { at: 1 } } }, { requestAt: 5, now: 10, pinnedInWork: false })).toBeNull();
  });
  it('reads a work record, and a missing or malformed one as none', () => {
    expect(readWork(withWork({ state: 'open', openedAt: 1 }))).toMatchObject({ state: 'open' });
    expect(readWork({})).toBeNull();
    expect(readWork(withWork({ state: 'maybe' }))).toBeNull();
  });

  it('opens a session that is not in work and records that Jev did it', () => {
    expect(openByJevPatch({}, { requestAt: 5, now: 10, pinnedInWork: false })).toEqual({
      ohpichamber: { work: { state: 'open', openedAt: 10, openedBy: 'jev', doneAt: null, suggestDoneAt: null } },
    });
    expect(openByJevPatch(withWork({ state: 'open', openedAt: 1 }), { requestAt: 5, now: 10, pinnedInWork: false })).toBeNull();
  });

  it('reopens a closed session only for a request sent after the user closed it', () => {
    const closedAt7 = withWork({ state: 'done', doneAt: 7 });
    expect(openByJevPatch(closedAt7, { requestAt: 5, now: 10, pinnedInWork: false })).toBeNull();
    expect(openByJevPatch(closedAt7, { requestAt: 7, now: 10, pinnedInWork: false })).toBeNull();
    expect(openByJevPatch(closedAt7, { requestAt: 8, now: 10, pinnedInWork: false })).toMatchObject({ ohpichamber: { work: { state: 'open' } } });
  });

  it('hints done only on a session in work, and retires the hint once', () => {
    expect(suggestDonePatch(withWork({ state: 'open' }), { now: 3 })).toEqual({ ohpichamber: { work: { suggestDoneAt: 3 } } });
    expect(suggestDonePatch(withWork({ state: 'done' }), { now: 3 })).toBeNull();
    expect(suggestDonePatch({}, { now: 3 })).toBeNull();
    expect(clearSuggestionPatch(withWork({ state: 'open', suggestDoneAt: 3 }))).toEqual({ ohpichamber: { work: { suggestDoneAt: null } } });
    expect(clearSuggestionPatch(withWork({ state: 'open' }))).toBeNull();
  });

  it('offers a review on any session, and a new turn retires both hints', () => {
    expect(offerReviewPatch({}, { now: 3 })).toEqual({ ohpichamber: { reviewOffer: { at: 3 } } });
    expect(clearSuggestionPatch({ ohpichamber: { reviewOffer: { at: 3 } } })).toEqual({ ohpichamber: { reviewOffer: null } });
    expect(clearSuggestionPatch({ ohpichamber: { work: { state: 'open', suggestDoneAt: 3 }, reviewOffer: { at: 3 } } }))
      .toEqual({ ohpichamber: { work: { suggestDoneAt: null }, reviewOffer: null } });
  });
});
