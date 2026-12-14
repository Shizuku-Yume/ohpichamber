import { expect, mock, test } from 'bun:test';
import { getRegisteredRuntimeAPIs, registerRuntimeAPIs } from '@/contexts/runtimeAPIRegistry';
import type { NotificationPayload, NotificationsAPI, RuntimeAPIs } from '@/lib/api/types';
import { getRuntimeKey } from '@/lib/runtime-switch';
import { handleUiNotificationEvent } from './surface-notifications';

test('forwards PR and message targets into the registered notification sink without switching hosts', () => {
  const previous = getRegisteredRuntimeAPIs();
  const runtimeKey = getRuntimeKey();
  const notifyAgentCompletion = mock(async (_payload?: NotificationPayload) => true);
  const notifications: NotificationsAPI = { notifyAgentCompletion };
  // SAFETY: this handler only uses the notification capability, a memory sink.
  registerRuntimeAPIs({ notifications } as RuntimeAPIs);
  try {
    const itemUrl = 'https://github.com/acme/repo/pull/7';
    handleUiNotificationEvent({ title: 'Merge', kind: 'pull-request', itemUrl });
    expect(notifyAgentCompletion.mock.calls[0]?.[0]).toMatchObject({ itemUrl, runtimeKey });
    handleUiNotificationEvent({ title: 'Done', kind: 'ready', sessionId: 'a', messageId: 'm-3' });
    expect(notifyAgentCompletion.mock.calls[1]?.[0]).toMatchObject({ sessionId: 'a', messageId: 'm-3', runtimeKey });
    handleUiNotificationEvent({ title: 'Other', kind: 'plugin', messageId: 'm-3', itemUrl });
    expect(notifyAgentCompletion.mock.calls[2]?.[0]).not.toHaveProperty('messageId');
    expect(notifyAgentCompletion.mock.calls[2]?.[0]).not.toHaveProperty('itemUrl');
  } finally {
    registerRuntimeAPIs(previous);
  }
});
