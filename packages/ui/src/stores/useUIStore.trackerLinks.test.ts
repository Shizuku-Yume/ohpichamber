import { afterEach, describe, expect, test } from 'bun:test';
import { useUIStore } from './useUIStore';

const originalOptions = useUIStore.persist.getOptions();
const originalState = useUIStore.getState();

afterEach(() => {
  useUIStore.persist.setOptions(originalOptions);
  useUIStore.setState(originalState, true);
});

describe('openTrackerLinksOnBoard preference', () => {
  test('defaults to opening tracker links on the board', () => {
    expect(useUIStore.getInitialState().openTrackerLinksOnBoard).toBe(true);
  });

  for (const enabled of [true, false]) {
    test(`round-trips ${enabled} through the persisted store`, async () => {
      let saved: Parameters<NonNullable<typeof originalOptions.storage>['setItem']>[1] = {
        state: useUIStore.getInitialState(), version: originalOptions.version,
      };
      useUIStore.persist.setOptions({
        storage: {
          getItem: () => saved,
          setItem: (_name, value) => { saved = value; },
          removeItem: () => undefined,
        }
      });
      useUIStore.getState().setOpenTrackerLinksOnBoard(enabled);
      useUIStore.persist.setOptions({
        storage: {
          getItem: () => saved,
          setItem: () => undefined,
          removeItem: () => undefined,
        }
      });
      useUIStore.getState().setOpenTrackerLinksOnBoard(!enabled);
      await useUIStore.persist.rehydrate();
      expect(useUIStore.getState().openTrackerLinksOnBoard).toBe(enabled);
    });
  }

  test('a persisted false survives rehydration rather than resetting to the default', async () => {
    useUIStore.persist.setOptions({
      storage: {
        getItem: () => ({ version: originalOptions.version, state: { openTrackerLinksOnBoard: false } }),
        setItem: () => undefined,
        removeItem: () => undefined,
      }
    });
    useUIStore.setState(useUIStore.getInitialState(), true);
    await useUIStore.persist.rehydrate();
    expect(useUIStore.getState().openTrackerLinksOnBoard).toBe(false);
  });
});
