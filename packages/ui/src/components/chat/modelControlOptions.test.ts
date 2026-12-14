import { describe, expect, test } from 'bun:test';
import { modelDetails, modelRowBadges } from './modelControlMetadata';
import { resolveComposerEffort, resolveModelRoute, stepEffort } from './modelControlOptions';

describe('composer model choices', () => {
    const levels = ['off', 'low', 'high'];
    const context = {
        levels, sessionId: 'session', saved: 'low', persisted: 'high',
        configured: 'off', modelDefault: 'high', settingsDefault: 'low',
    };

    test('pinned selection and drafts do not inherit main session choices', () => {
        const pinned = { model: null, agent: 'agent', variant: null };
        expect(resolveComposerEffort({ ...context, selection: pinned })).toBe('high');
        expect(resolveComposerEffort({ ...context, selection: { ...pinned, reasoningEffort: 'off' } })).toBe('off');
        expect(resolveComposerEffort({ ...context, sessionId: null })).toBe('off');
        expect(resolveComposerEffort({ ...context, sessionId: null, configured: undefined })).toBe('high');
    });

    test('session memory precedes the native level, then the model and settings defaults', () => {
        expect(resolveComposerEffort(context)).toBe('low');
        const session = { ...context, saved: undefined };
        expect(resolveComposerEffort(session)).toBe('high');
        expect(resolveComposerEffort({ ...session, persisted: 'auto' })).toBe('auto');
        expect(resolveComposerEffort({ ...session, persisted: 'removed' })).toBe('high');
        const fallback = { ...session, persisted: null, modelDefault: undefined };
        expect(resolveComposerEffort(fallback)).toBe('low');
        expect(resolveComposerEffort({ ...fallback, settingsDefault: 'auto' })).toBe('auto');
        expect(resolveComposerEffort({ ...fallback, settingsDefault: 'removed' })).toBe('off');
    });

    test('Persistent never becomes the default and unavailable selections stay distinct from Off', () => {
        const model = { ...context, levels: [...levels, 'persistent'], saved: undefined, persisted: null,
            modelDefault: 'persistent', settingsDefault: 'persistent' };
        expect(resolveComposerEffort(model)).toBe('off');
        expect(resolveComposerEffort({ ...model, saved: 'persistent' })).toBe('persistent');
        expect(resolveComposerEffort({ ...context, saved: 'persistent' })).toBeNull();
        expect(resolveComposerEffort({ ...context, saved: undefined, persisted: 'persistent' })).toBeNull();
        expect(resolveComposerEffort({ ...context, saved: 'off', persisted: 'persistent' })).toBe('off');
        expect(resolveComposerEffort({ ...context, selection: {
            model: null, agent: undefined, variant: null, reasoningEffort: 'persistent',
        } })).toBeNull();
    });

    test('explicit Default, no override and unavailable routes stay distinct', () => {
        const routes = ['fast', 'accurate'];
        expect(resolveModelRoute(routes, null, 'fast')).toBeNull();
        expect(resolveModelRoute(routes, undefined, 'fast')).toBe('fast');
        expect(resolveModelRoute(routes, 'accurate', 'fast')).toBe('accurate');
        expect(resolveModelRoute(routes, 'retired', 'retired')).toBeUndefined();
        expect(resolveModelRoute([], null, 'fast')).toBeUndefined();
    });

    test('a model with no alternate levels does not consume the arrow keys', () => {
        expect(stepEffort([], 'off', 'ArrowLeft')).toBeUndefined();
        expect(stepEffort(['off'], 'off', 'ArrowRight')).toBeUndefined();
        expect(stepEffort(levels, 'retired', 'ArrowRight')).toBe('low');
        expect(stepEffort(levels, 'retired', 'ArrowLeft')).toBe('high');
    });
});

describe('model control metadata', () => {
    const translate = (key: string) => key;
    const metadata = {
        id: 'one', providerId: 'provider', tool_call: true, reasoning: true,
        modalities: { input: ['TEXT', ' text ', 'Image', 'unsupported'], output: ['image', 'audio'] },
        cost: { input: 0, output: 0.12345, cache_read: Infinity },
        knowledge: '2024-02', release_date: 'not a date',
    };

    test('row badges merge input and output without duplicate or unknown modalities', () => {
        expect(modelRowBadges(metadata, translate).map(({ key }) => key))
            .toEqual(['tool_call', 'reasoning', 'text', 'image', 'audio']);
        const details = modelDetails(metadata, undefined, translate, 'en-US');
        expect(details.inputs.map(({ key }) => key)).toEqual(['text', 'image']);
        expect(details.outputs.map(({ key }) => key)).toEqual(['image', 'audio']);
    });

    test('zero, absent, invalid and fractional costs remain distinguishable', () => {
        const details = modelDetails(metadata, undefined, translate, 'en-US');
        expect(details.costRows.map(({ value }) => value)).toEqual(['$0.00', '$0.1235', '—', '—']);
        expect(details.limitRows.map(({ value }) => value)).toEqual(['—', '—']);
        expect(details.knowledge).toBe('Feb 2024');
        expect(details.release).toBe('not a date');
    });
});
