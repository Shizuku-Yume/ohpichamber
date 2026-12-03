import { describe, expect, test } from 'bun:test';
import { resolveProviderModelSelection, resolveDefaultAgentModelSelection } from './selectionResolution';
import type { ProviderWithModelList } from './types';

// The retired Auto sentinel (provider `ohpichamber`, model `auto`) names no real
// provider and never will. These tests pin the single-owner rule: anywhere the
// sentinel survives — a manual/promoted current selection, a settings or project
// default, a remembered last-used model — it resolves as no selection, so the
// default/fallback resolution applies instead of routing to Auto.

const bigPickleProvider = {
    providerId: 'opencode',
    models: [{ modelId: 'big-pickle', variants: [] }],
} as unknown as ProviderWithModelList;

const realProvider = {
    providerId: 'anthropic',
    models: [{ modelId: 'claude-sonnet', variants: [] }],
} as unknown as ProviderWithModelList;

const providers = [bigPickleProvider, realProvider];
const fallbackPrefs = { hiddenModels: [], lastSelectedModel: undefined };

describe('resolveProviderModelSelection Auto sentinel', () => {
    test('a manual current selection that is the sentinel resolves to the fallback, never Auto', () => {
        const resolved = resolveProviderModelSelection({
            providers,
            currentProviderId: 'ohpichamber',
            currentModelId: 'auto',
            preserveCurrent: true,
            allowFallback: true,
            fallbackPrefs,
        });
        expect(resolved?.providerId).not.toBe('ohpichamber');
        expect(resolved?.modelId).not.toBe('auto');
        // Falls back to Big Pickle, the first visible fallback model.
        expect(resolved).toMatchObject({ providerId: 'opencode', modelId: 'big-pickle' });
    });

    test('a genuine current selection is preserved even when preserveCurrent is set', () => {
        const resolved = resolveProviderModelSelection({
            providers,
            currentProviderId: 'anthropic',
            currentModelId: 'claude-sonnet',
            preserveCurrent: true,
            allowFallback: true,
            fallbackPrefs,
        });
        expect(resolved).toMatchObject({ providerId: 'anthropic', modelId: 'claude-sonnet' });
    });

    test('a settings default that is the sentinel falls through to the fallback', () => {
        const resolved = resolveProviderModelSelection({
            providers,
            settingsDefaultModel: 'ohpichamber/auto',
            allowFallback: true,
            fallbackPrefs,
        });
        expect(resolved?.providerId).not.toBe('ohpichamber');
        expect(resolved).toMatchObject({ providerId: 'opencode', modelId: 'big-pickle' });
    });

    test('a genuine settings default is honoured verbatim', () => {
        const resolved = resolveProviderModelSelection({
            providers,
            settingsDefaultModel: 'anthropic/claude-sonnet',
            allowFallback: true,
            fallbackPrefs,
        });
        expect(resolved).toMatchObject({ providerId: 'anthropic', modelId: 'claude-sonnet' });
    });

    test('a remembered last-used model that is the sentinel resolves to the fallback', () => {
        const resolved = resolveProviderModelSelection({
            providers,
            allowFallback: true,
            fallbackPrefs: { hiddenModels: [], lastSelectedModel: 'ohpichamber/auto' },
        });
        expect(resolved?.providerId).not.toBe('ohpichamber');
        expect(resolved).toMatchObject({ providerId: 'opencode', modelId: 'big-pickle' });
    });

    test('a remembered genuine last-used model is honoured', () => {
        const resolved = resolveProviderModelSelection({
            providers,
            allowFallback: true,
            fallbackPrefs: { hiddenModels: [], lastSelectedModel: 'anthropic/claude-sonnet' },
        });
        expect(resolved).toMatchObject({ providerId: 'anthropic', modelId: 'claude-sonnet' });
    });
});

describe('resolveDefaultAgentModelSelection Auto sentinel', () => {
    test('a settings default that is the sentinel falls to the fallback', () => {
        const resolved = resolveDefaultAgentModelSelection({
            providers,
            settingsDefaultModel: 'ohpichamber/auto',
            allowFallback: true,
            fallbackPrefs,
        });
        expect(resolved.providerId).not.toBe('ohpichamber');
        expect(resolved).toMatchObject({ providerId: 'opencode', modelId: 'big-pickle' });
    });

    test('a project default that is the sentinel falls to the fallback', () => {
        const resolved = resolveDefaultAgentModelSelection({
            providers,
            projectDefaultModel: 'ohpichamber/auto',
            allowFallback: true,
            fallbackPrefs,
        });
        expect(resolved.providerId).not.toBe('ohpichamber');
        expect(resolved).toMatchObject({ providerId: 'opencode', modelId: 'big-pickle' });
    });

    test('a genuine project default is honoured verbatim', () => {
        const resolved = resolveDefaultAgentModelSelection({
            providers,
            projectDefaultModel: 'anthropic/claude-sonnet',
            allowFallback: true,
            fallbackPrefs,
        });
        expect(resolved).toMatchObject({ providerId: 'anthropic', modelId: 'claude-sonnet' });
    });
});
