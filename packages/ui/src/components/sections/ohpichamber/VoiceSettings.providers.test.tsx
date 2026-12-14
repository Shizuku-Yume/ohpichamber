import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { I18nProvider } from '@/lib/i18n';
import { dict } from '@/lib/i18n/messages/en';
import { installFakeRuntimeFetch, resetFakeRuntimeFetch } from '@/lib/test-runtime-fetch';
import { browserVoiceService } from '@/lib/voice/browserVoiceService';
import { useConfigStore } from '@/stores/useConfigStore';
import { VoiceSettings } from './VoiceSettings';

const initial = useConfigStore.getState();
const globals = new Map<string, PropertyDescriptor | undefined>();
let dom: Window;
let root: Root;
let host: HTMLDivElement;
const render = () => act(async () => root.render(<I18nProvider><VoiceSettings /></I18nProvider>));

beforeEach(() => {
    dom = new Window();
    const bindings = {
        window: dom,
        document: dom.document,
        HTMLElement: dom.HTMLElement,
        Element: dom.Element,
        Node: dom.Node,
        ResizeObserver: dom.ResizeObserver,
        localStorage: dom.localStorage,
        sessionStorage: dom.sessionStorage,
        requestAnimationFrame: dom.requestAnimationFrame.bind(dom),
        cancelAnimationFrame: dom.cancelAnimationFrame.bind(dom),
        IS_REACT_ACT_ENVIRONMENT: true,
    };
    for (const name of Object.keys(bindings)) globals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
    Object.assign(globalThis, bindings);
    installFakeRuntimeFetch(async () => Response.json({ available: false, stt: false }));
    useConfigStore.setState({
        dictationEnabled: false,
        showMessageTTSButtons: true,
        autoReadAloudEnabled: false,
        voiceProvider: 'browser',
        speechRate: 1.2,
        speechPitch: 0.8,
        speechVolume: 0.6,
    });
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
});

afterEach(async () => {
    await act(async () => root.unmount());
    useConfigStore.setState(initial);
    resetFakeRuntimeFetch();
    dom.close();
    for (const [name, descriptor] of globals) {
        if (descriptor) Object.defineProperty(globalThis, name, descriptor);
        else Reflect.deleteProperty(globalThis, name);
    }
});

function preview() {
    const button = host.querySelector<HTMLButtonElement>(`button[aria-label="${dict['settings.voice.page.actions.preview']}"]`);
    if (!button) throw new Error('Expected a voice preview');
    return button;
}

test('a browser preview uses the current settings and releases speech when its provider unmounts', async () => {
    const synthesis = { getVoices: () => [{ name: 'Lin', lang: 'zh-CN' }], onvoiceschanged: null };
    Object.defineProperty(dom, 'speechSynthesis', { value: synthesis });
    const speak = spyOn(browserVoiceService, 'speakText').mockResolvedValue(undefined);
    const stop = spyOn(browserVoiceService, 'cancelSpeech').mockImplementation(() => {});
    try {
        useConfigStore.setState({ browserVoice: 'Lin' });
        await render();
        expect(Array.from(host.querySelectorAll<HTMLInputElement>('input[type="range"]'), (input) => input.value))
            .toEqual(['1.2', '0.8', '0.6']);
        await act(async () => preview().click());
        expect(speak.mock.calls[0]?.[1]).toBe('zh-CN');
        expect(speak.mock.calls[0]?.[3]).toMatchObject({ rate: 1.2, pitch: 0.8, volume: 0.6, voiceName: 'Lin' });
        expect(preview().getAttribute('aria-pressed')).toBe('true');

        await act(async () => useConfigStore.setState({ voiceProvider: 'local' }));
        expect(stop).toHaveBeenCalledTimes(1);
        expect(synthesis.onvoiceschanged).toBeNull();
        expect(preview().getAttribute('aria-pressed')).toBe('false');
    } finally {
        speak.mockRestore();
        stop.mockRestore();
    }
});

test('system and OpenAI previews keep their distinct voices, rate units and endpoints', async () => {
    const requests: string[] = [];
    installFakeRuntimeFetch(async (url, init) => {
        if (init?.method === 'POST' && url.includes('/api/tts/')) {
            const body = JSON.parse(String(init.body));
            requests.push([url, body.voice, body.speed ?? body.rate].join(' '));
            return new Response('', { status: 503 });
        }
        return Response.json({ available: true, voices: [{ name: 'Lin' }], stt: false });
    });
    useConfigStore.setState({ voiceProvider: 'say', sayVoice: 'Lin', openaiVoice: 'nova' });
    await render();
    await act(async () => preview().click());
    await act(async () => useConfigStore.setState({ voiceProvider: 'openai' }));
    await act(async () => preview().click());
    expect(requests).toEqual(['/api/tts/say/speak Lin 240', '/api/tts/speak nova 1.2']);
    expect(preview().getAttribute('aria-pressed')).toBe('false');
});

test('local model actions refresh the selected multilingual voice without changing transcription', async () => {
    const id = 'kokoro-multi-lang-v1_1';
    let installed = false;
    const requests: string[] = [];
    installFakeRuntimeFetch(async (url, init) => {
        if (url.includes('/api/dictation/models/')) {
            requests.push(`${init?.method} ${url}`);
            installed = init?.method === 'POST';
        }
        return Response.json({
            stt: false,
            activeModel: 'whisper-tiny-int8',
            models: [{ id: 'whisper-tiny-int8', installed: true, downloading: false }],
            ttsModels: [{ id, description: 'Multilingual', installed, downloading: false }],
        });
    });
    useConfigStore.setState({
        dictationEnabled: true, sttProvider: 'local', sttLocalModel: '',
        voiceProvider: 'local', localTtsModelId: id, localTtsVoiceId: 58,
    });
    await render();
    const playback = host.querySelector('[data-settings-item="voice.playback"]');
    const selected = host.querySelector('[role="radio"][aria-checked="true"]');
    expect(selected?.getAttribute('aria-label')).toBe(dict['settings.voice.page.stt.model.whisperTiny']);
    const disclosure = Array.from(playback?.querySelectorAll('button') ?? []).find((button) =>
        button.textContent?.includes(dict['settings.voice.page.localTts.availableToDownload']),
    );
    await act(async () => disclosure?.click());
    const action = (label: string) => playback?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
    await act(async () => action(dict['settings.voice.page.stt.modelDownload'])?.click());
    expect(requests).toEqual([`POST /api/dictation/models/${id}/download`]);
    expect(playback?.querySelector('[role="combobox"]')?.textContent).toContain('Yunxi');
    await act(async () => action(dict['settings.voice.page.stt.modelDelete'])?.click());
    expect(requests).toEqual([`POST /api/dictation/models/${id}/download`, `DELETE /api/dictation/models/${id}`]);
    expect(playback?.textContent).not.toContain('Yunxi');
    expect(selected?.getAttribute('aria-checked')).toBe('true');
});

test('mobile volume steps in percentages without changing rate or pitch', async () => {
    window.__OHPICHAMBER_SURFACE__ = 'mobile';
    await render();
    const playback = host.querySelector('[data-settings-item="voice.playback"]');
    expect(playback?.querySelector('input[type="range"]')).toBeNull();
    const increase = playback?.querySelectorAll<HTMLButtonElement>(`button[aria-label="${dict['numberInput.actions.increaseAria']}"]`);
    expect(increase).toHaveLength(3);
    await act(async () => increase?.[2]?.click());
    expect(useConfigStore.getState()).toMatchObject({ speechVolume: 0.7, speechPitch: 0.8, speechRate: 1.2 });
});
