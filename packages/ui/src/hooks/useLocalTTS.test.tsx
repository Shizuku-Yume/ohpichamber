import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { installFakeRuntimeFetch, resetFakeRuntimeFetch } from '@/lib/test-runtime-fetch';

import { useLocalTTS, type UseLocalTTSReturn } from './useLocalTTS';

let root: Root;
let tts: UseLocalTTSReturn;
let fetchChunk: (init?: RequestInit) => Promise<Response>;
let requests: number;
let starts: number;
let signal: AbortSignal | null | undefined;

installFakeRuntimeFetch((_url, init) => fetchChunk(init));

class FakeAudioContext {
    state = 'running';
    destination = {};
    async decodeAudioData() { return {}; }
    createBufferSource() {
        return {
            buffer: null,
            connect() { },
            start() {
                starts += 1;
                queueMicrotask(() => this.onended?.());
            },
            stop() { },
            onended: null as (() => void) | null,
        };
    }
}

const Probe = () => {
    tts = useLocalTTS();
    return null;
};

const text = [
    'The first sentence is long enough to become a separate synthesis chunk.',
    'The second sentence is also long enough to become a separate synthesis chunk.',
].join(' ');

beforeEach(async () => {
    requests = 0;
    starts = 0;
    signal = undefined;
    const dom = new Window({ url: 'http://localhost' });
    Object.defineProperty(globalThis, 'window', { configurable: true, value: dom });
    Object.defineProperty(globalThis, 'document', { configurable: true, value: dom.document });
    Object.defineProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT', { configurable: true, value: true });
    Object.defineProperty(window, 'AudioContext', { configurable: true, value: FakeAudioContext });
    fetchChunk = async (init) => {
        requests += 1;
        if (requests === 1) return new Response(new Uint8Array([1]));
        signal = init?.signal;
        return new Promise<Response>((_resolve, reject) => {
            signal?.addEventListener('abort', () => reject(new DOMException('Cancelled', 'AbortError')), { once: true });
        });
    };
    resetFakeRuntimeFetch();
    installFakeRuntimeFetch((_url, init) => fetchChunk(init));
    root = createRoot(document.createElement('div'));
    await act(async () => root.render(<Probe />));
});

afterEach(() => {
    act(() => root.unmount());
    Reflect.deleteProperty(globalThis, 'window');
    Reflect.deleteProperty(globalThis, 'document');
    Reflect.deleteProperty(globalThis, 'IS_REACT_ACT_ENVIRONMENT');
});

describe('useLocalTTS cancellation', () => {
    test('still reports a prefetched synthesis failure when playback continues', async () => {
        fetchChunk = async () => {
            requests += 1;
            if (requests === 1) return new Response(new Uint8Array([1]));
            throw new Error('Synthesis failed');
        };
        const errors: string[] = [];
        await act(async () => {
            await tts.speak(text, { onError: (error) => { errors.push(error); } });
        });
        expect(requests).toBe(2);
        expect(starts).toBe(1);
        expect(tts.error).toBe('Synthesis failed');
        expect(tts.isPlaying).toBe(false);
        expect(errors).toEqual(['Synthesis failed']);
    });

    test('keeps the readiness sentence for a 503 model-readiness refusal', async () => {
        fetchChunk = async () => {
            requests += 1;
            return Response.json(
                { type: 'urn:ohpichamber:problem:SERVICE_UNAVAILABLE', title: 'Host request failed', status: 503, detail: 'The speech model is still downloading', code: 'SERVICE_UNAVAILABLE', retryable: true, details: { reason: 'model_download_in_progress' } },
                { status: 503 },
            );
        };
        const errors: string[] = [];
        await act(async () => {
            await tts.speak(text, { onError: (error) => { errors.push(error); } });
        });
        expect(tts.error).toBe('The speech model is still downloading');
        expect(errors).toEqual(['The speech model is still downloading']);
    });

    test('reads the problem detail sentence for a plain host failure', async () => {
        fetchChunk = async () => {
            requests += 1;
            return Response.json(
                { type: 'urn:ohpichamber:problem:OPERATION_FAILED', title: 'Host operation failed', status: 500, detail: 'Failed to synthesize speech', code: 'OPERATION_FAILED', retryable: true },
                { status: 500 },
            );
        };
        const errors: string[] = [];
        await act(async () => {
            await tts.speak(text, { onError: (error) => { errors.push(error); } });
        });
        expect(tts.error).toBe('Failed to synthesize speech');
        expect(errors).toEqual(['Failed to synthesize speech']);
    });

    for (const throws of [true, false]) {
        test(`handles the prefetched rejection when beforePlayback stops${throws ? ' and throws' : ''}`, async () => {
            const errors: string[] = [];
            let ends = 0;
            await act(async () => {
                await tts.speak(text, {
                    beforePlayback: async () => {
                        // The transport resolves headers asynchronously before the
                        // prefetch reaches the fake, so yield until the second
                        // chunk's request is actually in flight before stopping.
                        for (let round = 0; round < 50 && requests < 2; round += 1) {
                            await Promise.resolve();
                        }
                        expect(requests).toBe(2);
                        tts.stop();
                        if (throws) throw new DOMException('Backgrounded', 'AbortError');
                    },
                    onError: (error) => { errors.push(error); },
                    onEnd: () => { ends += 1; },
                });
                // Let the runtime report any unhandled rejection from the abandoned fetch.
                await new Promise<void>((resolve) => setImmediate(resolve));
            });
            expect(signal?.aborted).toBe(true);
            expect(starts).toBe(0);
            expect(tts.isPlaying).toBe(false);
            expect(tts.error).toBeNull();
            expect(errors).toEqual([]);
            expect(ends).toBe(0);
        });
    }
});
