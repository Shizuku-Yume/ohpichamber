import React from 'react';
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { Window } from 'happy-dom';

const dom = new Window({ url: 'http://localhost/' });
Object.assign(globalThis, {
  window: dom,
  document: dom.document,
  HTMLElement: dom.HTMLElement,
  localStorage: dom.localStorage,
  IS_REACT_ACT_ENVIRONMENT: true,
});

const { useUIStore } = await import('@/stores/useUIStore');
const { resetUIStore } = await import('@/stores/test-support/uiStore');
const { I18nProvider } = await import('@/lib/i18n');

const state = {
  sessionRetentionOnlyArchived: false,
  sessionRetentionAction: 'archive' as 'archive' | 'delete',
  sessionWorkEnabled: true,
};

mock.module('@/hooks/useSessionAutoCleanup', () => ({
  useSessionAutoCleanup: () => ({
    candidates: [],
    isRunning: false,
    action: state.sessionRetentionOnlyArchived ? 'delete' : state.sessionRetentionAction,
    status: 'ready',
  }),
}));
mock.module('@/components/sections/shared/SettingsSection', () => ({
  SettingsSection: ({ children }: { children: React.ReactNode }) => <section>{children}</section>,
  SettingsFieldRow: ({ settingsItem, info }: { settingsItem?: string; info?: React.ReactNode }) => (
    settingsItem === 'sessions.retention-only-archived' ? <p>{info}</p> : null
  ),
  SettingsCheckboxRow: ({ settingsItem, disabled }: { settingsItem?: string; disabled?: boolean }) => (
    <i data-settings-item={settingsItem} aria-disabled={disabled} />
  ),
  SettingsChipGroup: () => null,
  SETTINGS_ICON_BUTTON_CLASS: '',
  SETTINGS_WIDTH_NUMBER_CLASS: '',
  SETTINGS_NUMBER_STEPPER_ROW_CLASS: '',
  SETTINGS_NUMBER_UNIT_CLASS: '',
  SETTINGS_SPACE_CHECKBOX_CLASS: '',
  SETTINGS_SPACE_ROW_CLASS: '',
}));

const { SessionRetentionSettings } = await import('./SessionRetentionSettings');

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  resetUIStore();
  state.sessionRetentionOnlyArchived = false;
  state.sessionRetentionAction = 'archive';
  state.sessionWorkEnabled = true;
  host = document.createElement('div');
  document.body.append(host);
  root = createRoot(host);
  await act(async () => {
    root.render(<I18nProvider><SessionRetentionSettings /></I18nProvider>);
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

const render = async (): Promise<string> => {
  await act(async () => {
    useUIStore.setState({
      sessionRetentionOnlyArchived: state.sessionRetentionOnlyArchived,
      sessionRetentionAction: state.sessionRetentionAction,
      sessionWorkEnabled: state.sessionWorkEnabled,
    });
    root.render(<I18nProvider><SessionRetentionSettings /></I18nProvider>);
  });
  return host.innerHTML;
};

describe('retention target hint', () => {
  test('explains the actual time basis and action across scope changes', async () => {
    state.sessionRetentionOnlyArchived = false;
    state.sessionRetentionAction = 'archive';
    expect(await render()).toContain("Counts the retention period from the session's last activity. Expired sessions are archived.");

    state.sessionRetentionAction = 'delete';
    expect(await render()).toContain("Counts the retention period from the session's last activity. Expired sessions are deleted.");

    state.sessionRetentionOnlyArchived = true;
    expect(await render()).toContain('Counts the retention period from archiving. Expired sessions are deleted.');

    state.sessionRetentionOnlyArchived = false;
    state.sessionRetentionAction = 'archive';
    expect(await render()).toContain("Counts the retention period from the session's last activity. Expired sessions are archived.");
  });
});

describe('include In work checkbox', () => {
  test('shows only while sessions in work are on', async () => {
    state.sessionWorkEnabled = true;
    expect(await render()).toContain('data-settings-item="sessions.retention-include-in-work"');
    state.sessionWorkEnabled = false;
    expect(await render()).not.toContain('data-settings-item="sessions.retention-include-in-work"');
    state.sessionWorkEnabled = true;
  });

  test('stays visible but disabled with the archived target', async () => {
    const checkbox = '<i data-settings-item="sessions.retention-include-in-work" aria-disabled="true">';
    state.sessionRetentionOnlyArchived = true;
    expect(await render()).toContain(checkbox);
    state.sessionRetentionOnlyArchived = false;
    expect(await render()).not.toContain(checkbox);
    expect(await render()).toContain('data-settings-item="sessions.retention-include-in-work"');
  });
});
