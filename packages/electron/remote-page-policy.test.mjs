import { describe, expect, test } from 'bun:test';
import { isRemoteSafeCommand, parseTrayLocale, isSplashColor, redactHostsConfigForRemote } from './remote-page-policy.mjs';


describe('isRemoteSafeCommand', () => {
  test('does not expose privileged probes to remote renderers', () => {
    expect(isRemoteSafeCommand('desktop_hosts_get')).toBe(true);
    expect(isRemoteSafeCommand('desktop_host_probe')).toBe(false);
  });
});
describe('isSplashColor', () => {
  test('accepts the colour forms themes produce', () => {
    for (const value of ['#151313', '#fff', '#FFFCF0cc', 'rgb(21, 19, 19)', 'rgba(21 19 19 / 0.5)', 'hsl(20 5% 8%)', 'oklch(0.2 0.01 30)']) {
      expect(isSplashColor(value)).toBe(true);
    }
  });

  test('refuses anything that could leave the CSS declaration', () => {
    for (const value of [
      'red;}</style><script>alert(1)</script>',
      '#fff;background:url(https://example.test/x)',
      'url(https://example.test/x)',
      'rgb(1,2,3)}',
      'var(--x)',
      '',
      null,
    ]) {
      expect(isSplashColor(value)).toBe(false);
    }
  });
});

describe('redactHostsConfigForRemote', () => {
  test('keeps the host list but drops every credential', () => {
    const config = {
      hosts: [
        { id: 'a', label: 'Work', url: 'https://work.test', clientToken: 'secret-a', requestHeaders: { 'CF-Access-Client-Secret': 's' } },
        { id: 'b', label: 'Relay', url: 'relay://b', relay: { serverId: 'b' }, clientToken: 'secret-b' },
      ],
      defaultHostId: 'a',
      initialHostChoiceCompleted: true,
      localOrigin: 'http://127.0.0.1:3000',
    };

    expect(redactHostsConfigForRemote(config)).toEqual({
      hosts: [
        { id: 'a', label: 'Work', url: 'https://work.test' },
        { id: 'b', label: 'Relay', url: 'relay://b', relay: { serverId: 'b' } },
      ],
      defaultHostId: 'a',
      initialHostChoiceCompleted: true,
      localOrigin: 'http://127.0.0.1:3000',
    });
  });
});

describe('remote tray commands', () => {
  test('lets a remote page move the tray to its language but not the native menus', () => {
    expect(isRemoteSafeCommand('desktop_set_tray_locale')).toBe(true);
    expect(isRemoteSafeCommand('desktop_set_locale')).toBe(false);
  });

  test('exposes only the read-only context window commands to remote pages', () => {
    expect(isRemoteSafeCommand('desktop_open_context_window')).toBe(true);
    expect(isRemoteSafeCommand('desktop_reveal_context_window')).toBe(true);
    expect(isRemoteSafeCommand('desktop_take_context_window_restore')).toBe(true);
    expect(isRemoteSafeCommand('desktop_save_context_window_restore')).toBe(false);
  });

  test('keeps update install and preference commands local-only', () => {
    expect(isRemoteSafeCommand('desktop_queue_idle_update')).toBe(false);
    expect(isRemoteSafeCommand('desktop_cancel_idle_update')).toBe(false);
    expect(isRemoteSafeCommand('desktop_get_idle_update')).toBe(false);
    expect(isRemoteSafeCommand('desktop_get_auto_update')).toBe(false);
    expect(isRemoteSafeCommand('desktop_set_auto_update')).toBe(false);
    expect(isRemoteSafeCommand('desktop_open_in_app_over_ssh')).toBe(false);
  });
});

describe('parseTrayLocale', () => {
  test('accepts the UI locale codes the tray has labels for', () => {
    for (const value of ['en', 'de', 'uk', 'pt-BR', 'zh-TW']) {
      expect(parseTrayLocale(value)).toBe(value);
    }
  });

  test('refuses anything else a remote page could send', () => {
    for (const value of ['xx', 'pt-br', '__proto__', 'toString', '', null, undefined, 42, ['de'], { locale: 'de' }]) {
      expect(parseTrayLocale(value)).toBeNull();
    }
  });
});
