import { describe, expect, test } from 'bun:test';
import { Window } from 'happy-dom';
import { uploadProviderLogo, removeProviderLogo } from './customProviderLogos';

const browser = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, { FileReader: browser.FileReader, File: browser.File });

const events = new EventTarget();
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    location: { origin: 'http://localhost' },
    addEventListener: events.addEventListener.bind(events),
    removeEventListener: events.removeEventListener.bind(events),
    dispatchEvent: events.dispatchEvent.bind(events),
  },
});

const previousFetch = globalThis.fetch;

const problemResponse = (detail: string, status = 400) => Response.json({
  type: 'urn:ohpichamber:problem:INVALID_REQUEST',
  title: 'Host request failed',
  status,
  detail,
  code: 'INVALID_REQUEST',
  retryable: false,
}, { status });

const pngFile = () => new File([new Uint8Array([1, 2, 3])], 'logo.png', { type: 'image/png' });

const withFetch = async (response: Response, run: () => Promise<void>) => {
  // SAFETY: This fetch double implements the request arguments and always returns a Response.
  globalThis.fetch = (async () => response) as typeof fetch;
  try {
    await run();
  } finally {
    globalThis.fetch = previousFetch;
  }
};

describe('provider logo host failures', () => {
  test('the server MIME refusal reaches the user as the error message', async () => {
    await withFetch(problemResponse('Logo must be PNG, JPEG, WebP or SVG'), async () => {
      await expect(uploadProviderLogo('acme', pngFile())).rejects.toThrow('Logo must be PNG, JPEG, WebP or SVG');
    });
  });

  test('the server size refusal reaches the user as the error message', async () => {
    await withFetch(problemResponse('Logo exceeds size limit (1 MB)'), async () => {
      await expect(uploadProviderLogo('acme', pngFile())).rejects.toThrow('Logo exceeds size limit (1 MB)');
    });
  });

  test('removal surfaces the host problem detail', async () => {
    const failure = Response.json({
      type: 'urn:ohpichamber:problem:OPERATION_FAILED',
      title: 'Host operation failed',
      status: 500,
      detail: 'Failed to remove provider logo',
      code: 'OPERATION_FAILED',
      retryable: true,
    }, { status: 500 });
    await withFetch(failure, async () => {
      await expect(removeProviderLogo('acme')).rejects.toThrow('Failed to remove provider logo');
    });
  });
});
