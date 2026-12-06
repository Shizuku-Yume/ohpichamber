import { afterEach, describe, expect, test } from 'bun:test';

import { getRuntimeKey } from '@/lib/runtime-switch';

import { mergeHostDescriptor } from './providers/descriptor.fixture';
import { readSourceControlProvider, writeSourceControlProviderLookup } from './providerLookup';
import { describeDiffCommentOrigin } from '../diffCommentOriginDescription';

const store = new Map<string, string>();
const fakeStorage = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
};
const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');

const connectTo = (name: string): string => {
    fakeWindow.__OHPICHAMBER_API_BASE_URL__ = `https://${name}.example`;
    return getRuntimeKey();
};

type FakeWindow = { localStorage: typeof fakeStorage; __OHPICHAMBER_API_BASE_URL__?: string };
const fakeWindow: FakeWindow = { localStorage: fakeStorage };

const installWindow = () => {
    Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true });
};

afterEach(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow);
    else Reflect.deleteProperty(globalThis, 'window');
});

describe('source-control provider lookup', () => {
    test('a mirrored list answers descriptor reads without the registry module', () => {
        installWindow();
        writeSourceControlProviderLookup(connectTo('runtime-a'), [mergeHostDescriptor()]);
        const descriptor = readSourceControlProvider('mergehost');
        expect(descriptor.label).toBe('Merge Host');
        expect(descriptor.terminology.promptNoun).toBe('merge request');
    });

    test('an id the lookup does not hold reads as the generic fallback', () => {
        installWindow();
        writeSourceControlProviderLookup(connectTo('runtime-a'), []);
        const descriptor = readSourceControlProvider('acme');
        expect(descriptor.id).toBe('acme');
        expect(descriptor.features.revisions).toBe(false);
        expect(readSourceControlProvider(null).id).toBe('');
    });

    test('a list mirrored for another runtime does not leak into this one', () => {
        installWindow();
        writeSourceControlProviderLookup('another-runtime', [mergeHostDescriptor()]);
        connectTo('runtime-b');
        expect(readSourceControlProvider('mergehost').label).toBe('mergehost');
    });

    test('origin prose names the provider the lookup holds, and falls back without one', () => {
        installWindow();
        writeSourceControlProviderLookup(connectTo('runtime-a'), [mergeHostDescriptor()]);
        expect(describeDiffCommentOrigin({ kind: 'change-request', provider: 'mergehost', number: 7 }))
            .toBe('in Merge Host merge request !7');
        writeSourceControlProviderLookup(getRuntimeKey(), []);
        expect(describeDiffCommentOrigin({ kind: 'change-request', provider: 'mergehost', number: 7 }))
            .toBe('in mergehost pull request #7');
    });
});
