import { expect, test } from 'bun:test';

import { errorRemedy, remedyHintKey } from './sshInstance';

test('only offers installation help for a missing supported package manager', () => {
  const runtime = errorRemedy('Remote host has neither bun nor npm available');
  expect(runtime).toBe('noRuntime');
  expect(remedyHintKey(runtime)).toBe('settings.remoteInstances.page.error.hint.noRuntime');
  expect(errorRemedy('OpenCode CLI is not installed')).toBeNull();
  expect(remedyHintKey(null)).toBeNull();
});

test('distinguishes UI authentication, local address conflicts and missing external ports', () => {
  expect(errorRemedy('Exposing the remote server to its network requires a UI password')).toBe('uiPassword');
  expect(errorRemedy('Remote OhPiChamber requires UI authentication')).toBe('uiPassword');
  expect(errorRemedy('listen EADDRINUSE')).toBe('localPort');
  expect(errorRemedy('External mode requires a preferred remote OhPiChamber port')).toBe('externalPort');
  expect(remedyHintKey('uiPassword')).toBeNull();
  expect(errorRemedy()).toBeNull();
});
