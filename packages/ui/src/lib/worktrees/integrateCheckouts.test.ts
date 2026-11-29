import { afterEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: browser, document: browser.document, navigator: browser.navigator,
  Node: browser.Node, Element: browser.Element, HTMLElement: browser.HTMLElement,
  Event: browser.Event, CustomEvent: browser.CustomEvent, localStorage: browser.localStorage,
});

const { switchRuntimeEndpoint } = await import('@/lib/runtime-switch');
const { getSafeStorage } = await import('@/stores/utils/safeStorage');
const {
  clearIntegrateCheckouts,
  findIntegrateCheckout,
  listIntegrateCheckouts,
  publishIntegrateCheckouts,
} = await import('./integrateCheckouts');

const repo = '/repo';
const project = '/repo';
const checkout = '/tmp/oc-integrate-one';
const storageKey = 'oc.integrateCheckouts.v1';

const useRuntime = (runtimeKey: string) => {
  switchRuntimeEndpoint({ apiBaseUrl: `http://localhost/${runtimeKey}`, runtimeKey });
};

afterEach(() => {
  clearIntegrateCheckouts();
  getSafeStorage().removeItem(storageKey);
  useRuntime('default');
});

describe('publishIntegrateCheckouts', () => {
  test('lists published checkouts with their project and repository', () => {
    useRuntime('default');
    publishIntegrateCheckouts(project, repo, [checkout]);
    expect(listIntegrateCheckouts()).toEqual([{ path: checkout, projectPaths: [project] }]);
  });

  test('an empty publish removes the project and returns a change flag', () => {
    useRuntime('default');
    publishIntegrateCheckouts(project, repo, [checkout]);
    expect(publishIntegrateCheckouts(project, repo, [])).toBe(true);
    expect(listIntegrateCheckouts()).toEqual([]);
    expect(publishIntegrateCheckouts(project, repo, [])).toBe(false);
  });

  test('a republish of the same paths is not a change', () => {
    useRuntime('default');
    publishIntegrateCheckouts(project, repo, [checkout]);
    expect(publishIntegrateCheckouts(project, repo, [checkout])).toBe(false);
  });

  test('other projects of the same repository drop checkouts no longer published', () => {
    useRuntime('default');
    publishIntegrateCheckouts(project, repo, [checkout]);
    publishIntegrateCheckouts('/repo/packages', repo, [checkout]);
    publishIntegrateCheckouts(project, repo, []);
    expect(listIntegrateCheckouts()).toEqual([]);
  });

  test('projects of another repository keep their own checkouts', () => {
    useRuntime('default');
    publishIntegrateCheckouts(project, repo, [checkout]);
    publishIntegrateCheckouts('/elsewhere', '/elsewhere', ['/tmp/oc-integrate-two']);
    publishIntegrateCheckouts(project, repo, []);
    expect(listIntegrateCheckouts()).toEqual([{ path: '/tmp/oc-integrate-two', projectPaths: ['/elsewhere'] }]);
  });
});

describe('findIntegrateCheckout', () => {
  test('matches a directory inside the checkout but not a sibling', () => {
    useRuntime('default');
    publishIntegrateCheckouts(project, repo, [checkout]);
    expect(findIntegrateCheckout(`${checkout}/src/lib`)?.path).toBe(checkout);
    expect(findIntegrateCheckout(`${checkout}-mine`)).toBeNull();
    expect(findIntegrateCheckout(undefined)).toBeNull();
  });
});

describe('runtime-keyed persistence', () => {
  test('persists every publish into the runtime-keyed storage record', () => {
    useRuntime('default');
    publishIntegrateCheckouts(project, repo, [checkout]);
    expect(getSafeStorage().getItem(storageKey)).toContain(checkout);
    expect(JSON.parse(getSafeStorage().getItem(storageKey) ?? '{}')).toEqual({ default: { [project]: { repositoryRoot: repo, paths: [checkout] } } });
  });

  test('checkouts of one runtime do not leak into another', () => {
    useRuntime('default');
    publishIntegrateCheckouts(project, repo, [checkout]);
    useRuntime('other-host');
    expect(listIntegrateCheckouts()).toEqual([]);
    publishIntegrateCheckouts(project, repo, ['/tmp/oc-integrate-other']);
    useRuntime('default');
    expect(listIntegrateCheckouts()).toEqual([{ path: checkout, projectPaths: [project] }]);
    useRuntime('other-host');
    expect(listIntegrateCheckouts()).toEqual([{ path: '/tmp/oc-integrate-other', projectPaths: [project] }]);
  });

  test('malformed stored data is dropped instead of crashing reads', () => {
    useRuntime('broken-storage');
    getSafeStorage().setItem(storageKey, '{not json');
    expect(listIntegrateCheckouts()).toEqual([]);
    getSafeStorage().setItem(storageKey, JSON.stringify({ 'broken-storage': { [project]: { repositoryRoot: '', paths: 'broken' } } }));
    expect(listIntegrateCheckouts()).toEqual([]);
  });
});
