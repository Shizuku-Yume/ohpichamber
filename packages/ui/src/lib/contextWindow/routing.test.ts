import { afterEach, describe, expect, test } from 'bun:test';
import type { UIStore } from '@/stores/ui/types';
import { useUIStore } from '@/stores/useUIStore';
import { withContextWindowRouting, setContextActionForwarder, ROUTED_CONTEXT_ACTIONS } from './routing';

afterEach(() => setContextActionForwarder(null));

const snapshotOpenState = () => JSON.stringify(useUIStore.getState().contextPanelByDirectory);

describe('withContextWindowRouting', () => {
  test('every routed action name exists on the composed store', () => {
    const state = useUIStore.getState();
    for (const action of ROUTED_CONTEXT_ACTIONS) {
      expect(state[action]).toBeInstanceOf(Function);
    }
  });

  test('without a forwarder a routed action applies locally', () => {
    const state: UIStore = useUIStore.getState();
    state.openContextSurface('/routing-test-dir', 'git');
    expect(useUIStore.getState().contextPanelByDirectory['/routing-test-dir']?.isOpen).toBe(true);
    state.closeContextPanel('/routing-test-dir');
  });

  test('with a forwarder a routed action forwards instead of applying locally', () => {
    const before = snapshotOpenState();
    const forwarded: Array<[string, readonly unknown[]]> = [];
    setContextActionForwarder((action, args) => {
      forwarded.push([action, args]);
      return true;
    });
    const state = useUIStore.getState();
    state.openContextSurface('/routing-test-dir', 'git');
    state.toggleContextPanel('/routing-test-dir');
    state.closeContextPanel('/routing-test-dir');
    expect(forwarded.map(([action]) => action)).toEqual(['openContextSurface', 'toggleContextPanel', 'closeContextPanel']);
    expect(forwarded[0]?.[1]).toEqual(['/routing-test-dir', 'git']);
    expect(snapshotOpenState()).toBe(before);
  });

  test('a forwarder declining an action lets it run locally', () => {
    setContextActionForwarder(() => false);
    const state = useUIStore.getState();
    state.openContextSurface('/routing-test-dir', 'git');
    expect(useUIStore.getState().contextPanelByDirectory['/routing-test-dir']?.isOpen).toBe(true);
    state.closeContextPanel('/routing-test-dir');
  });

  test('withContextWindowRouting keeps unrouted state and actions identical', () => {
    const state = useUIStore.getState();
    const wrapped = withContextWindowRouting(state);
    expect(wrapped.contextSurfaceZones).toBe(state.contextSurfaceZones);
    expect(wrapped.setTheme).toBe(state.setTheme);
    expect(wrapped.openContextSurface).not.toBe(state.openContextSurface);
  });
});

