import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

// macOS attributes Calendar/Reminders access by shell and agent commands to
// this app. Without the usage descriptions the system denies the access
// silently instead of prompting; without the entitlement a hardened-runtime
// build never gets the prompt either.
test('the packaged macOS app declares Calendar and Reminders usage descriptions', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(here, 'package.json'), 'utf8'));
  const info = pkg.build?.mac?.extendInfo ?? {};
  for (const key of [
    'NSCalendarsUsageDescription',
    'NSCalendarsFullAccessUsageDescription',
    'NSCalendarsWriteOnlyAccessUsageDescription',
    'NSRemindersUsageDescription',
    'NSRemindersFullAccessUsageDescription',
  ]) {
    assert.ok(String(info[key] ?? '').trim().length > 0 && Object.hasOwn(info, key), `${key} must be declared and non-empty`);
  }
});

test('the macOS entitlements include personal calendar access', () => {
  const plist = fs.readFileSync(path.join(here, 'resources', 'entitlements.mac.plist'), 'utf8');
  assert.match(plist, /<key>com\.apple\.security\.personal-information\.calendars<\/key>\s*<true\/>/);
});
