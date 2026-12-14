import { describe, expect, test } from 'bun:test';
import { shellCommandSpecs } from './ipc-commands-shell.mjs';
import { hostCommandSpecs } from './ipc-commands-host.mjs';

const specs = { ...shellCommandSpecs, ...hostCommandSpecs };

const miniChatRuntimeArgs = {
  apiBaseUrl: 'http://127.0.0.1:4096',
  clientToken: null,
  runtimeKey: 'local',
};

const traySnapshot = {
  sessions: [
    {
      id: 'session-1',
      title: 'Untitled session',
      status: 'busy',
      branch: '',
      unseen: 1,
      hasError: false,
      directory: '/home/user/project',
      subtitle: 'project',
    },
  ],
  approvals: [
    {
      kind: 'permission',
      canSave: true,
      id: 'approval-1',
      sessionId: 'session-1',
      sessionTitle: 'Untitled session',
      label: 'Run command',
      directory: '/home/user/project',
    },
  ],
  instanceName: 'OhPiChamber',
  usage: {
    mode: 'usage',
    groups: [
      {
        provider: 'anthropic',
        account: null,
        rows: [{ label: 'Tokens', value: '12k' }],
        status: null,
      },
    ],
  },
  dockBadgeCount: 2,
};

const sshInstance = {
  id: 'instance-1',
  nickname: 'dev box',
  sshCommand: 'ssh dev',
  connectionTimeoutSec: 15,
  remoteOhpichamber: {
    mode: 'managed',
    keepRunning: true,
    bindHost: '127.0.0.1',
    installMethod: 'auto',
    uploadBundleOverSsh: false,
  },
  localForward: {
    bindHost: '127.0.0.1',
  },
  auth: {},
  portForwards: [],
};

const hostEntry = {
  id: 'host-1',
  label: 'Workstation',
  url: 'http://192.168.1.10:4096',
  clientToken: 'token-value',
  requestHeaders: { 'x-test': 'yes' },
  sshForwarded: false,
};

const table = {
  desktop_set_close_tab_target: {
    accepts: [{ active: true }, { active: false }],
    rejects: [{ active: 'yes' }, {}],
  },
  desktop_pick_theme_file: {
    accepts: [{}],
  },
  desktop_start_window_drag: {
    accepts: [{}],
  },
  desktop_focus_window: {
    accepts: [{}],
  },
  desktop_is_window_fullscreen: {
    accepts: [{}],
  },
  desktop_set_window_title: {
    accepts: [{ title: 'OhPiChamber — session' }],
    rejects: [{ title: 42 }, {}],
  },
  desktop_get_app_version: {
    accepts: [{}],
  },
  desktop_get_launch_at_login: {
    accepts: [{}],
  },
  desktop_set_launch_at_login: {
    accepts: [{ enabled: true }, { enabled: false }],
    rejects: [{ enabled: 'yes' }, {}],
  },
  desktop_get_minimize_to_tray: {
    accepts: [{}],
  },
  desktop_set_minimize_to_tray: {
    accepts: [{ enabled: true }],
    rejects: [{ enabled: 1 }, {}],
  },
  desktop_get_keep_awake: {
    accepts: [{}],
  },
  desktop_set_keep_awake: {
    accepts: [{ enabled: false }],
    rejects: [{ enabled: 'true' }, {}],
  },
  desktop_get_mini_chat_global_shortcut: {
    accepts: [{}],
  },
  desktop_set_mini_chat_global_shortcut: {
    accepts: [{ combo: 'Ctrl+Shift+M' }, { combo: null }],
    rejects: [{ combo: 42 }, {}],
  },
  desktop_get_quake_mode: {
    accepts: [{}],
  },
  desktop_set_quake_mode_enabled: {
    accepts: [{ enabled: true }],
    rejects: [{ enabled: 'yes' }, {}],
  },
  desktop_set_quake_mode_shortcut: {
    accepts: [{ combo: 'Ctrl+`' }, { combo: null }],
    rejects: [{ combo: false }, {}],
  },
  desktop_set_quake_mode_height: {
    accepts: [{ heightFraction: 0.5 }],
    rejects: [{ heightFraction: 'half' }, { heightFraction: NaN }, {}],
  },
  desktop_dev_tunnel_open: {
    accepts: [
      {
        baseUrl: 'http://127.0.0.1:4096',
        port: 4096,
        relay: false,
        targetKey: 'local',
        clientToken: 'token',
        requestHeaders: { 'x-extra': 'yes' },
      },
      {
        baseUrl: 'http://127.0.0.1:4096',
        port: 4096,
        relay: true,
        targetKey: 'host:abc',
        clientToken: null,
        requestHeaders: {},
      },
    ],
    rejects: [
      { baseUrl: '', port: 4096, relay: false, targetKey: 'local' },
      { baseUrl: 'http://x', port: 0, relay: false, targetKey: 'local' },
      { baseUrl: 'http://x', port: 70000, relay: false, targetKey: 'local' },
    ],
  },
  desktop_relay_dev_tunnel_close_all: {
    accepts: [{}],
  },
  desktop_browser_drive: {
    accepts: [
      { webContentsId: 3, op: 'click', x: 10, y: 20, frameId: 'frame-1' },
      { webContentsId: 3, op: 'annotate', expression: 'void 0', sessionId: 1 },
      { webContentsId: 3, op: 'setFiles', frameId: 'frame-1', expression: 'void 0', files: ['/tmp/staged/file.txt'] },
    ],
    rejects: [
      { webContentsId: '3', op: 'click' },
      { webContentsId: 3 },
      { webContentsId: 3, op: '' },
      { op: 'click' },
    ],
  },
  desktop_browser_agent_action: {
    accepts: [
      { webContentsId: 3, active: true, sessionId: 'ses_1' },
      { webContentsId: 3, active: false, sessionId: null },
      { webContentsId: 3, active: false },
    ],
    rejects: [
      { webContentsId: '3', active: true },
      { webContentsId: 3, active: 'yes' },
      { webContentsId: 3, active: true, sessionId: '' },
    ],
  },
  desktop_browser_stage_upload: {
    accepts: [
      { files: [{ name: 'a.txt', base64: 'aGk=' }] },
      { files: [{ name: 'a.txt', base64: 'aGk=' }, { name: 'b.bin', base64: '' }] },
    ],
    rejects: [
      {},
      { files: [] },
      { files: [{ name: 'a.txt' }] },
      { files: [{ base64: 'aGk=' }] },
      { files: 'not-an-array' },
    ],
  },
  desktop_collect_local_diagnostics: {
    accepts: [{}],
  },
  desktop_browser_set_color_scheme: {
    accepts: [
      { webContentsId: 3, scheme: 'dark' },
      { webContentsId: 3, scheme: 'system' },
    ],
    rejects: [{ webContentsId: '3', scheme: 'dark' }, { webContentsId: 3, scheme: 'blue' }],
  },
  desktop_browser_keep_page_focused: {
    accepts: [{ webContentsId: 7 }],
    rejects: [{ webContentsId: '7' }, {}],
  },
  desktop_browser_fetch_favicon: {
    accepts: [{ url: 'https://example.com/favicon.ico', webContentsId: 4 }],
    rejects: [{ url: 5, webContentsId: 4 }, { url: 'https://x', webContentsId: '4' }],
  },
  desktop_browser_clear_data: {
    accepts: [
      { partition: 'persist:ohpichamber-browser-panel', cookies: true, cache: false },
      { partition: 'persist:ohpichamber-browser-panel', cookies: false, cache: true },
    ],
    rejects: [
      { partition: 'persist:ohpichamber-browser-panel', cookies: 'yes', cache: false },
      { partition: 'persist:ohpichamber-browser-panel' },
    ],
  },
  desktop_browser_capture_page: {
    accepts: [{ webContentsId: 9 }],
    rejects: [{ webContentsId: '9' }, {}],
  },
  desktop_capture_page_rect: {
    accepts: [{ x: 10, y: 20, width: 300, height: 200 }, { x: 0.5, y: 1.5, width: 100.25, height: 50.75 }],
    rejects: [
      { x: 10, y: 20, width: '300', height: 200 },
      { x: NaN, y: 20, width: 300, height: 200 },
    ],
  },
  desktop_save_markdown_file: {
    accepts: [{ defaultFileName: 'notes.md', content: '# hello' }],
    rejects: [{ defaultFileName: '', content: 'x' }, { defaultFileName: 'x.md', content: 5 }],
  },
  desktop_notify: {
    rejects: [{ title: 5 }, { payload: 'not-an-object' }],
    accepts: [
      {
        payload: {
          title: 'Done',
          body: 'Session finished',
          tag: 'session-1',
          kind: 'turn-complete',
          sessionId: 'session-1',
          directory: '/home/user/project',
          runtimeKey: 'local',
          requireHidden: undefined,
          showWhenFocused: undefined,
        },
      },
      {
        payload: {
          title: undefined,
          body: undefined,
          tag: undefined,
          kind: undefined,
          sessionId: undefined,
          directory: undefined,
          runtimeKey: undefined,
          requireHidden: undefined,
          showWhenFocused: undefined,
        },
      },
    ],
  },
  desktop_set_window_runtime_key: {
    accepts: [{ runtimeKey: 'host:abc' }],
    rejects: [{ runtimeKey: 3 }, {}],
  },
  desktop_clear_session_notifications: {
    accepts: [{ sessionId: 'session-1' }],
    rejects: [{ sessionId: null }, {}],
  },
  desktop_clipboard_read_selection: {
    accepts: [{}],
  },
  desktop_clipboard_write_selection: {
    accepts: [{ text: 'copied text' }],
    rejects: [{ text: 42 }, {}],
  },
  desktop_tray_update: {
    accepts: [traySnapshot],
    rejects: [
      { ...traySnapshot, dockBadgeCount: 'two' },
      { ...traySnapshot, sessions: [{ id: 'session-1' }] },
    ],
  },
  desktop_clear_cache: {
    accepts: [{}],
  },
  desktop_open_path: {
    accepts: [
      { path: '/home/user/project', app: undefined },
      { path: '/home/user/project', app: 'vscode' },
    ],
    rejects: [{ path: '' }, { path: 5 }],
  },
  desktop_open_external_url: {
    accepts: [{ url: 'https://example.com' }],
    rejects: [{ url: '' }, { url: null }],
  },
  desktop_reveal_path: {
    accepts: [{ path: '/home/user/project' }],
    rejects: [{ path: '' }, {}],
  },
  desktop_open_in_app_over_ssh: {
    accepts: [{ projectPath: '/home/user/project', appId: 'vscode', runtimeKey: 'ssh:instance-1' }],
    rejects: [{ projectPath: '', appId: 'vscode' }, { projectPath: '/x', appId: 5 }],
  },
  desktop_open_in_app: {
    accepts: [{ projectPath: '/home/user/project', appId: 'vscode', appName: 'Visual Studio Code' }],
    rejects: [
      { projectPath: '/home/user/project', appId: '', appName: 'Visual Studio Code' },
      { projectPath: '/home/user/project', appId: 'vscode' },
    ],
  },
  desktop_open_file_in_app: {
    accepts: [{ filePath: '/home/user/project/README.md', appId: 'vscode', appName: 'Visual Studio Code' }],
    rejects: [
      { filePath: '', appId: 'vscode', appName: 'Visual Studio Code' },
      { filePath: '/x', appId: 'vscode', appName: 7 },
    ],
  },
  desktop_get_installed_apps: {
    accepts: [
      { apps: ['vscode', 'zed'], force: true },
      { apps: ['vscode'], force: undefined },
    ],
    rejects: [{ apps: 'vscode' }, { apps: [42] }],
  },
  desktop_hosts_get: {
    accepts: [{}],
  },
  desktop_hosts_set: {
    accepts: [
      {
        input: {
          hosts: [hostEntry],
          defaultHostId: 'host-1',
          initialHostChoiceCompleted: true,
        },
      },
      {
        input: {
          hosts: [],
          defaultHostId: null,
          initialHostChoiceCompleted: true,
          localClientToken: 'token-value',
        },
      },
    ],
    rejects: [
      { input: { hosts: 'not-an-array', defaultHostId: null } },
      {},
    ],
  },
  desktop_local_client_token_get: {
    accepts: [{}],
  },
  desktop_switch_to_local: {
    accepts: [{}],
  },
  desktop_install_id_get: {
    accepts: [{}],
  },
  desktop_host_probe: {
    accepts: [
      {
        url: 'http://192.168.1.10:4096',
        clientToken: undefined,
        requestHeaders: undefined,
        expectedServerId: undefined,
      },
      {
        url: 'http://192.168.1.10:4096',
        clientToken: 'token',
        requestHeaders: { 'x-extra': 'yes' },
        expectedServerId: 'server-1',
      },
    ],
    rejects: [{ url: 42 }, {}],
  },
  desktop_remote_password_login: {
    accepts: [
      {
        url: 'http://192.168.1.10:4096',
        password: 'secret',
        trustDevice: true,
        requestHeaders: {},
      },
    ],
    rejects: [
      { url: 'http://x', password: 'secret', trustDevice: 'yes', requestHeaders: {} },
      { url: 'http://x', password: 5, trustDevice: true, requestHeaders: {} },
    ],
  },
  desktop_set_window_theme: {
    accepts: [
      {
        themeMode: 'system',
        themeVariant: 'dark',
        splash: { bgLight: '#ffffff', fgLight: '#000000', bgDark: '#111111', fgDark: '#eeeeee' },
      },
      { themeMode: undefined, themeVariant: undefined, splash: undefined },
    ],
    rejects: [
      { themeMode: 'purple' },
    ],
  },
  desktop_check_for_updates: {
    accepts: [{}],
  },
  desktop_download_and_install_update: {
    accepts: [{}],
  },
  desktop_get_auto_update: {
    accepts: [{}],
  },
  desktop_set_auto_update: {
    accepts: [{ enabled: true }, { enabled: false }],
    rejects: [{ enabled: 'yes' }, {}],
  },
  desktop_get_idle_update: {
    accepts: [{}],
  },
  desktop_queue_idle_update: {
    accepts: [{}],
  },
  desktop_cancel_idle_update: {
    accepts: [{}],
  },
  desktop_restart: {
    accepts: [{}],
  },
  desktop_get_lan_address: {
    accepts: [{}],
  },
  desktop_new_window: {
    accepts: [{}],
  },
  desktop_new_window_for_host: {
    accepts: [{ hostId: 'host-1' }],
    rejects: [{ hostId: 3 }, {}],
  },
  desktop_new_window_at_url: {
    accepts: [
      { url: 'http://192.168.1.10:4096', clientToken: undefined, requestHeaders: undefined },
      { url: 'http://192.168.1.10:4096', clientToken: 'token', requestHeaders: { 'x-extra': 'yes' } },
    ],
    rejects: [{ url: null }, {}],
  },
  desktop_open_session_mini_chat_window: {
    accepts: [
      { sessionId: 'session-1', directory: '/home/user/project', ...miniChatRuntimeArgs },
      {
        sessionId: 'session-1',
        directory: '',
        apiBaseUrl: 'http://127.0.0.1:4096',
        clientToken: 'token',
        runtimeKey: 'host:abc',
      },
    ],
    rejects: [
      { sessionId: 5, directory: '/x' },
      { directory: '/x' },
    ],
  },
  desktop_open_draft_mini_chat_window: {
    accepts: [
      { directory: '', projectId: null },
      { directory: '/home/user/project', projectId: 'project-1', ...miniChatRuntimeArgs },
      { directory: '', projectId: null, ...miniChatRuntimeArgs },
    ],
    rejects: [
      { directory: 5, projectId: null },
      { projectId: null },
    ],
  },
  desktop_set_window_pinned: {
    accepts: [{ pinned: true }, { pinned: false }],
    rejects: [{ pinned: 'yes' }, {}],
  },
  desktop_get_window_pinned: {
    accepts: [{}],
  },
  desktop_take_pending_host_actions: {
    accepts: [{}],
  },
  desktop_take_pending_session_links: {
    accepts: [{}],
  },
  desktop_open_host_session: {
    accepts: [
      { runtimeKey: 'host:abc', sessionId: 'session-1' },
      { runtimeKey: 'host:abc', sessionId: 'session-1', messageId: 'message-1' },
    ],
    rejects: [
      { runtimeKey: 'host:abc' },
      { runtimeKey: null, sessionId: 'session-1' },
    ],
  },
  desktop_focus_main_window: {
    accepts: [
      { sessionId: 'session-1', directory: '/home/user/project' },
      { mode: 'draft', directory: '/home/user/project', projectId: null },
      { mode: 'draft', directory: '', projectId: 'project-1' },
    ],
    rejects: [{ sessionId: 5 }],
  },
  desktop_close_current_window: {
    accepts: [{}],
  },
  desktop_minimize_current_window: {
    accepts: [{}],
  },
  desktop_toggle_current_window_maximized: {
    accepts: [{}],
  },
  desktop_get_current_window_state: {
    accepts: [{}],
  },
  desktop_set_tray_locale: {
    accepts: [{ locale: 'en' }, { locale: 'zh-CN' }],
    rejects: [{ locale: 5 }, {}],
  },
  desktop_set_locale: {
    accepts: [{ locale: 'en' }],
    rejects: [{ locale: null }, {}],
  },
  desktop_show_app_menu: {
    accepts: [{ x: 120.5, y: 84.25, locale: 'en' }],
    rejects: [{ x: '120', y: 84, locale: 'en' }, { x: 120, y: 84, locale: 5 }],
  },
  desktop_ssh_instances_get: {
    accepts: [{}],
  },
  desktop_ssh_instances_set: {
    accepts: [{ config: { instances: [sshInstance] } }, { config: { instances: [] } }],
    rejects: [{ config: { instances: 'nope' } }, {}],
  },
  desktop_ssh_import_hosts: {
    accepts: [{}],
  },
  desktop_ssh_connect: {
    accepts: [{ id: 'instance-1' }],
    rejects: [{ id: 5 }, {}],
  },
  desktop_ssh_disconnect: {
    accepts: [{ id: 'instance-1' }],
    rejects: [{ id: null }, {}],
  },
  desktop_ssh_status: {
    accepts: [{}, { id: 'instance-1' }],
    rejects: [{ id: 5 }],
  },
  desktop_ssh_logs: {
    accepts: [{ id: 'instance-1' }, { id: 'instance-1', limit: 200 }, { id: 'instance-1', limit: 50 }],
    rejects: [{ id: 5 }, {}, { id: 'instance-1', limit: 0 }, { id: 'instance-1', limit: -3 }],
  },
  desktop_ssh_logs_clear: {
    accepts: [{ id: 'instance-1' }],
    rejects: [{}, { id: false }],
  },
  desktop_open_context_window: {
    accepts: [
      { ownerId: 'owner-1', ...miniChatRuntimeArgs },
      {
        ownerId: 'owner-1',
        apiBaseUrl: 'http://127.0.0.1:4096',
        clientToken: 'token',
        runtimeKey: 'host:abc',
      },
    ],
    rejects: [{ ownerId: 5 }],
  },
  desktop_reveal_context_window: {
    accepts: [{ ownerId: 'owner-1' }],
  },
  desktop_take_context_window_restore: {
    accepts: [{}],
  },
};

const noSender = [
  'desktop_get_agent_runtime',
  'desktop_dev_tunnel_close',
  'desktop_read_file',
  'desktop_filter_installed_apps',
  'desktop_fetch_app_icons',
  'desktop_set_menu_shortcuts',
  'desktop_tray_actions_ready',
];

describe('desktop IPC command specs match shipped callers', () => {
  for (const [command, entry] of Object.entries(table)) {
    describe(command, () => {
      test('accepts the arguments callers send', () => {
        const spec = specs[command];
        expect(spec).toBeDefined();
        for (const args of entry.accepts) {
          const result = spec.schema.safeParse(args);
          expect(result.success).toBe(true);
        }
      });
      if (entry.rejects && entry.rejects.length > 0) {
        test('rejects malformed arguments', () => {
          const spec = specs[command];
          for (const args of entry.rejects) {
            const result = spec.schema.safeParse(args);
            expect(result.success).toBe(false);
          }
        });
      }
    });
  }

  test('desktop_set_window_theme drops an invalid splash instead of rejecting the command', () => {
    const spec = specs.desktop_set_window_theme;
    const validSplash = { bgLight: '#ffffff', fgLight: '#000000', bgDark: '#111111', fgDark: '#eeeeee' };
    for (const splash of [
      { ...validSplash, bgLight: 'not a color' },
      { ...validSplash, fgDark: 42 },
      'not-an-object',
    ]) {
      const result = spec.schema.safeParse({ themeMode: 'light', themeVariant: 'light', splash });
      expect(result.success).toBe(true);
      expect(result.data.themeMode).toBe('light');
      expect(result.data.themeVariant).toBe('light');
      expect(result.data.splash).toBeUndefined();
    }
    const validResult = spec.schema.safeParse({ themeMode: 'dark', splash: validSplash });
    expect(validResult.success).toBe(true);
    expect(validResult.data.splash).toEqual(validSplash);
  });

  test('table and noSender list cover every spec command exactly once', () => {
    const specCommands = Object.keys(specs).sort();
    const tableCommands = Object.keys(table);
    const coverage = [...tableCommands, ...noSender].sort();
    expect(coverage).toEqual(specCommands);
    for (const command of tableCommands) {
      expect(specs[command], `${command} missing from specs`).toBeDefined();
    }
    expect(new Set(coverage).size).toBe(coverage.length);
  });
});
