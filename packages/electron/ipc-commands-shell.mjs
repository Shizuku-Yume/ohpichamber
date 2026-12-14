import { z } from 'zod';

const noArgs = z.looseObject({});

const webContentsId = z.number().int();

const nonEmptyString = z.string().trim().min(1);

const requestHeadersSchema = z.record(z.string(), z.string());

const notificationPayloadSchema = z.looseObject({
  title: z.string().optional(),
  body: z.string().optional(),
  tag: z.string().optional(),
  kind: z.string().optional(),
  sessionId: z.string().optional(),
  directory: z.string().optional(),
  runtimeKey: z.string().optional(),
  requireHidden: z.boolean().optional(),
  showWhenFocused: z.boolean().optional(),
});

const traySessionSchema = z.looseObject({
  id: z.string(),
  title: z.string(),
  status: z.enum(['idle', 'busy', 'retry']),
  branch: z.string(),
  unseen: z.number(),
  hasError: z.boolean(),
  directory: z.string(),
  subtitle: z.string(),
});

const trayApprovalSchema = z.looseObject({
  kind: z.enum(['permission', 'form']),
  canSave: z.boolean().optional(),
  id: z.string(),
  sessionId: z.string(),
  sessionTitle: z.string(),
  label: z.string(),
  directory: z.string(),
});

const trayUsageRowSchema = z.looseObject({
  label: z.string(),
  value: z.string(),
});

const trayUsageGroupSchema = z.looseObject({
  provider: z.string(),
  account: z.string().nullable(),
  rows: z.array(trayUsageRowSchema),
  status: z.string().nullable(),
});

const trayUsageSchema = z.looseObject({
  mode: z.enum(['usage', 'remaining']),
  groups: z.array(trayUsageGroupSchema),
});

export const shellCommandSpecs = {
  desktop_set_close_tab_target: {
    schema: z.object({
      active: z.boolean(),
    }),
    remoteSafe: true,
  },
  desktop_pick_theme_file: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_start_window_drag: {
    schema: noArgs,
    remoteSafe: true,
  },
  desktop_focus_window: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_is_window_fullscreen: {
    schema: noArgs,
    remoteSafe: true,
  },
  desktop_set_window_title: {
    schema: z.object({
      title: z.string(),
    }),
    remoteSafe: true,
  },
  desktop_get_app_version: {
    schema: noArgs,
    remoteSafe: true,
  },
  desktop_get_agent_runtime: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_get_launch_at_login: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_set_launch_at_login: {
    schema: z.object({
      enabled: z.boolean(),
    }),
    remoteSafe: false,
  },
  desktop_get_minimize_to_tray: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_set_minimize_to_tray: {
    schema: z.object({
      enabled: z.boolean(),
    }),
    remoteSafe: false,
  },
  desktop_get_keep_awake: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_set_keep_awake: {
    schema: z.object({
      enabled: z.boolean(),
    }),
    remoteSafe: false,
  },
  desktop_get_mini_chat_global_shortcut: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_set_mini_chat_global_shortcut: {
    schema: z.object({
      combo: z.string().nullable(),
    }),
    remoteSafe: false,
  },
  desktop_get_quake_mode: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_set_quake_mode_enabled: {
    schema: z.object({
      enabled: z.boolean(),
    }),
    remoteSafe: false,
  },
  desktop_set_quake_mode_shortcut: {
    schema: z.object({
      combo: z.string().nullable(),
    }),
    remoteSafe: false,
  },
  desktop_set_quake_mode_height: {
    schema: z.object({
      heightFraction: z.number(),
    }),
    remoteSafe: false,
  },
  desktop_dev_tunnel_open: {
    schema: z.object({
      baseUrl: nonEmptyString,
      port: z.number().int().min(1).max(65535),
      relay: z.boolean(),
      targetKey: z.string(),
      requestHeaders: requestHeadersSchema.nullish(),
      clientToken: z.string().nullish(),
    }),
    remoteSafe: false,
  },
  desktop_dev_tunnel_close: {
    schema: z.object({
      baseUrl: z.string().optional(),
      port: z.number().int().optional(),
    }),
    remoteSafe: false,
  },
  desktop_relay_dev_tunnel_close_all: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_browser_drive: {
    schema: z.looseObject({
      webContentsId,
      op: nonEmptyString,
      files: z.array(z.string()).optional(),
    }),
    remoteSafe: false,
  },
  desktop_browser_agent_action: {
    schema: z.object({
      webContentsId,
      active: z.boolean(),
      sessionId: z.string().min(1).max(256).nullable().optional(),
    }),
    remoteSafe: false,
  },
  desktop_browser_stage_upload: {
    schema: z.object({
      files: z.array(z.object({
        name: z.string(),
        base64: z.string(),
      })).min(1),
    }),
    remoteSafe: false,
  },
  desktop_collect_local_diagnostics: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_browser_set_color_scheme: {
    schema: z.object({
      webContentsId,
      scheme: z.enum(['system', 'light', 'dark']),
    }),
    remoteSafe: false,
  },
  desktop_browser_keep_page_focused: {
    schema: z.object({
      webContentsId,
    }),
    remoteSafe: false,
  },
  desktop_browser_fetch_favicon: {
    schema: z.object({
      webContentsId,
      url: z.string(),
    }),
    remoteSafe: false,
  },
  desktop_browser_clear_data: {
    schema: z.object({
      partition: z.string(),
      cookies: z.boolean(),
      cache: z.boolean(),
    }),
    remoteSafe: false,
  },
  desktop_browser_capture_page: {
    schema: z.object({
      webContentsId,
    }),
    remoteSafe: false,
  },
  desktop_capture_page_rect: {
    schema: z.object({
      x: z.number(),
      y: z.number(),
      width: z.number(),
      height: z.number(),
    }),
    remoteSafe: true,
  },
  desktop_save_markdown_file: {
    schema: z.object({
      defaultFileName: nonEmptyString,
      content: z.string().optional(),
    }),
    remoteSafe: false,
  },
  desktop_read_file: {
    schema: z.object({
      path: nonEmptyString,
    }),
    remoteSafe: false,
  },
  desktop_notify: {
    schema: z.looseObject({
      title: z.string().optional(),
      body: z.string().optional(),
      tag: z.string().optional(),
      kind: z.string().optional(),
      sessionId: z.string().optional(),
      directory: z.string().optional(),
      runtimeKey: z.string().optional(),
      requireHidden: z.boolean().optional(),
      require_hidden: z.boolean().optional(),
      showWhenFocused: z.boolean().optional(),
      payload: notificationPayloadSchema.optional(),
    }),
    remoteSafe: false,
  },
  desktop_set_window_runtime_key: {
    schema: z.object({
      runtimeKey: z.string(),
    }),
    remoteSafe: false,
  },
  desktop_clear_session_notifications: {
    schema: z.object({
      sessionId: z.string(),
    }),
    remoteSafe: false,
  },
  desktop_clipboard_read_selection: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_clipboard_write_selection: {
    schema: z.object({
      text: z.string(),
    }),
    remoteSafe: false,
  },
  desktop_tray_actions_ready: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_tray_update: {
    schema: z.looseObject({
      sessions: z.array(traySessionSchema),
      approvals: z.array(trayApprovalSchema),
      instanceName: z.string(),
      usage: trayUsageSchema,
      dockBadgeCount: z.number(),
    }),
    remoteSafe: true,
  },
  desktop_clear_cache: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_open_path: {
    schema: z.object({
      path: nonEmptyString,
      app: z.string().optional(),
    }),
    remoteSafe: false,
  },
  desktop_open_external_url: {
    schema: z.object({
      url: nonEmptyString,
    }),
    remoteSafe: false,
  },
  desktop_reveal_path: {
    schema: z.object({
      path: nonEmptyString,
    }),
    remoteSafe: false,
  },
  desktop_open_in_app_over_ssh: {
    schema: z.object({
      projectPath: nonEmptyString,
      appId: nonEmptyString,
      runtimeKey: z.string().optional(),
    }),
    remoteSafe: false,
  },
  desktop_open_in_app: {
    schema: z.object({
      projectPath: nonEmptyString,
      appId: nonEmptyString,
      appName: nonEmptyString,
    }),
    remoteSafe: false,
  },
  desktop_open_file_in_app: {
    schema: z.object({
      filePath: nonEmptyString,
      appId: nonEmptyString,
      appName: nonEmptyString,
    }),
    remoteSafe: false,
  },
  desktop_filter_installed_apps: {
    schema: z.object({
      apps: z.array(z.string()).optional(),
    }),
    remoteSafe: false,
  },
  desktop_fetch_app_icons: {
    schema: z.object({
      apps: z.array(z.string()).optional(),
    }),
    remoteSafe: false,
  },
  desktop_get_installed_apps: {
    schema: z.object({
      apps: z.array(z.string()),
      force: z.boolean().optional(),
    }),
    remoteSafe: false,
  },
};
