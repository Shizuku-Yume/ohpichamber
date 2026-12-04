import { z } from 'zod';
import { isSplashColor } from './remote-page-policy.mjs';

const noArgs = z.looseObject({});

const requestHeadersSchema = z.record(z.string(), z.string());

const miniChatRuntimeFields = {
  apiBaseUrl: z.string().optional(),
  clientToken: z.string().nullish(),
  runtimeKey: z.string().optional(),
  requestHeaders: requestHeadersSchema.optional(),
};

const hostEntrySchema = z.object({
  id: z.string(),
  label: z.string(),
  url: z.string(),
  apiUrl: z.string().optional(),
  clientToken: z.string().optional(),
  requestHeaders: requestHeadersSchema.optional(),
  relay: z.object({
    relayUrl: z.string(),
    serverId: z.string(),
    hostEncPubJwk: z.looseObject({}),
  }).optional(),
  sshForwarded: z.boolean().optional(),
}).loose();

const hostsConfigInputSchema = z.object({
  hosts: z.array(hostEntrySchema),
  defaultHostId: z.string().nullable(),
  initialHostChoiceCompleted: z.boolean().optional(),
  localClientToken: z.string().nullish(),
}).loose();

const sshStoredSecretSchema = z.object({
  enabled: z.boolean(),
  value: z.string().optional(),
  store: z.enum(['never', 'settings']),
});

const sshPortForwardSchema = z.object({
  id: z.string(),
  enabled: z.boolean(),
  type: z.enum(['local', 'remote', 'dynamic']),
  localHost: z.string().optional(),
  localPort: z.number().optional(),
  remoteHost: z.string().optional(),
  remotePort: z.number().optional(),
});

const sshInstanceSchema = z.object({
  id: z.string(),
  nickname: z.string().optional(),
  sshCommand: z.string(),
  sshParsed: z.object({
    destination: z.string(),
    args: z.array(z.string()),
  }).optional(),
  connectionTimeoutSec: z.number(),
  remoteOhpichamber: z.object({
    mode: z.enum(['managed', 'external']),
    keepRunning: z.boolean(),
    preferredPort: z.number().optional(),
    bindHost: z.enum(['127.0.0.1', '0.0.0.0']),
    installMethod: z.enum(['auto', 'npm', 'bun']),
    uploadBundleOverSsh: z.boolean(),
  }),
  localForward: z.object({
    preferredLocalPort: z.number().optional(),
    bindHost: z.enum(['127.0.0.1', 'localhost', '0.0.0.0']),
  }),
  auth: z.object({
    sshPassword: sshStoredSecretSchema.optional(),
    ohpichamberPassword: sshStoredSecretSchema.optional(),
  }),
  portForwards: z.array(sshPortForwardSchema),
}).loose();

const splashColorSchema = z.string().refine((value) => isSplashColor(value));


const menuShortcutsSchema = z.record(z.string(), z.string());

const contextWindowBoundsSchema = z.object({
  x: z.number().optional(),
  y: z.number().optional(),
  width: z.number(),
  height: z.number(),
});

export const hostCommandSpecs = {
  desktop_hosts_get: {
    schema: noArgs,
    remoteSafe: true,
  },
  desktop_hosts_set: {
    schema: z.object({
      input: hostsConfigInputSchema,
    }),
    remoteSafe: false,
  },
  desktop_local_client_token_get: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_switch_to_local: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_install_id_get: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_host_probe: {
    schema: z.object({
      url: z.string(),
      clientToken: z.string().optional(),
      requestHeaders: requestHeadersSchema.optional(),
      expectedServerId: z.string().optional(),
    }),
    remoteSafe: false,
  },
  desktop_remote_password_login: {
    schema: z.object({
      url: z.string(),
      password: z.string(),
      trustDevice: z.boolean(),
      requestHeaders: requestHeadersSchema,
    }),
    remoteSafe: false,
  },
  desktop_set_window_theme: {
    schema: z.object({
      themeMode: z.enum(['system', 'light', 'dark']).optional(),
      themeVariant: z.enum(['light', 'dark']).optional(),
      splash: z.object({
        bgLight: splashColorSchema,
        fgLight: splashColorSchema,
        bgDark: splashColorSchema,
        fgDark: splashColorSchema,
      }).optional().catch(undefined),
    }),
    remoteSafe: true,
  },
  desktop_check_for_updates: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_download_and_install_update: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_get_auto_update: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_set_auto_update: {
    schema: z.object({
      enabled: z.boolean(),
    }),
    remoteSafe: false,
  },
  desktop_get_idle_update: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_queue_idle_update: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_cancel_idle_update: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_restart: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_get_lan_address: {
    schema: noArgs,
    remoteSafe: true,
  },
  desktop_new_window: {
    schema: noArgs,
    remoteSafe: true,
  },
  desktop_new_window_for_host: {
    schema: z.object({
      hostId: z.string(),
    }),
    remoteSafe: true,
  },
  desktop_new_window_at_url: {
    schema: z.object({
      url: z.string(),
      clientToken: z.string().optional(),
      requestHeaders: requestHeadersSchema.optional(),
    }),
    remoteSafe: true,
  },
  desktop_open_session_mini_chat_window: {
    schema: z.object({
      sessionId: z.string(),
      directory: z.string(),
      ...miniChatRuntimeFields,
    }),
    remoteSafe: false,
  },
  desktop_open_draft_mini_chat_window: {
    schema: z.object({
      directory: z.string(),
      projectId: z.string().nullable(),
      ...miniChatRuntimeFields,
    }),
    remoteSafe: false,
  },
  desktop_set_window_pinned: {
    schema: z.object({
      pinned: z.boolean(),
    }),
    remoteSafe: false,
  },
  desktop_get_window_pinned: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_take_pending_host_actions: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_take_pending_extension_installs: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_take_pending_session_links: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_open_host_session: {
    schema: z.object({
      runtimeKey: z.string(),
      sessionId: z.string(),
      messageId: z.string().optional(),
    }),
    remoteSafe: false,
  },
  desktop_focus_main_window: {
    schema: z.object({
      sessionId: z.string().optional(),
      directory: z.string().optional(),
      mode: z.string().optional(),
      projectId: z.string().nullish(),
    }),
    remoteSafe: false,
  },
  desktop_close_current_window: {
    schema: noArgs,
    remoteSafe: true,
  },
  desktop_minimize_current_window: {
    schema: noArgs,
    remoteSafe: true,
  },
  desktop_toggle_current_window_maximized: {
    schema: noArgs,
    remoteSafe: true,
  },
  desktop_get_current_window_state: {
    schema: noArgs,
    remoteSafe: true,
  },
  desktop_set_tray_locale: {
    schema: z.object({
      locale: z.string(),
    }),
    remoteSafe: true,
  },
  desktop_set_locale: {
    schema: z.object({
      locale: z.string(),
    }),
    remoteSafe: false,
  },
  desktop_set_menu_shortcuts: {
    schema: z.object({
      shortcuts: menuShortcutsSchema.optional(),
    }),
    remoteSafe: false,
  },
  desktop_show_app_menu: {
    schema: z.object({
      locale: z.string(),
      x: z.number(),
      y: z.number(),
    }),
    remoteSafe: false,
  },
  desktop_ssh_instances_get: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_ssh_instances_set: {
    schema: z.object({
      config: z.object({
        instances: z.array(sshInstanceSchema),
      }).loose(),
    }),
    remoteSafe: false,
  },
  desktop_ssh_import_hosts: {
    schema: noArgs,
    remoteSafe: false,
  },
  desktop_ssh_connect: {
    schema: z.object({
      id: z.string(),
    }),
    remoteSafe: false,
  },
  desktop_ssh_disconnect: {
    schema: z.object({
      id: z.string(),
    }),
    remoteSafe: false,
  },
  desktop_ssh_status: {
    schema: z.object({
      id: z.string().optional(),
    }),
    remoteSafe: false,
  },
  desktop_ssh_logs: {
    schema: z.object({
      id: z.string(),
      limit: z.number().min(1).optional(),
    }),
    remoteSafe: false,
  },
  desktop_ssh_logs_clear: {
    schema: z.object({
      id: z.string(),
    }),
    remoteSafe: false,
  },
  desktop_open_context_window: {
    schema: z.object({
      ownerId: z.string().optional(),
      bounds: contextWindowBoundsSchema.nullish(),
      ...miniChatRuntimeFields,
    }).loose(),
    remoteSafe: true,
  },
  desktop_reveal_context_window: {
    schema: noArgs,
    remoteSafe: true,
  },
  desktop_take_context_window_restore: {
    schema: noArgs,
    remoteSafe: true,
  },
};
