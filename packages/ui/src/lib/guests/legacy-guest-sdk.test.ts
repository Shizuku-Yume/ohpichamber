import { describe, expect, test } from 'bun:test';

import { OHPICHAMBER_SDK_API_VERSION, OHPICHAMBER_SDK_CHANNEL } from 'ohpichamber-sdk';

import { isLegacyGuestSdkMessage } from './legacy-guest-sdk.ts';

describe('legacy guest SDK detection', () => {
  test('recognizes only the old unconditional hello envelope', () => {
    expect(isLegacyGuestSdkMessage({ channel: OHPICHAMBER_SDK_CHANNEL, v: 1, type: 'hello' })).toBe(true);
    expect(isLegacyGuestSdkMessage({ channel: OHPICHAMBER_SDK_CHANNEL, v: 1, type: 'list-projects', id: 'legacy-1' })).toBe(false);
    expect(isLegacyGuestSdkMessage({ channel: OHPICHAMBER_SDK_CHANNEL, v: 1, type: 'request' })).toBe(false);
  });

  test('does not treat the current port envelope or junk as legacy', () => {
    expect(isLegacyGuestSdkMessage({ channel: OHPICHAMBER_SDK_CHANNEL, v: OHPICHAMBER_SDK_API_VERSION, type: 'hello' })).toBe(false);
    expect(isLegacyGuestSdkMessage({ channel: 'other', v: 1, type: 'hello' })).toBe(false);
    expect(isLegacyGuestSdkMessage({ channel: OHPICHAMBER_SDK_CHANNEL, v: 1 })).toBe(false);
    expect(isLegacyGuestSdkMessage({ channel: OHPICHAMBER_SDK_CHANNEL, v: 1, type: 1 })).toBe(false);
    expect(isLegacyGuestSdkMessage(null)).toBe(false);
    expect(isLegacyGuestSdkMessage('ohpichamber.sdk')).toBe(false);
    expect(isLegacyGuestSdkMessage([])).toBe(false);
  });
});
