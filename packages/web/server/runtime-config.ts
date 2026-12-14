import { createServerCanonicalPaths } from './lib/settings/canonical-paths.js';
import { createSettingsNormalizationRuntime } from './lib/settings/settings-normalization-runtime.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { asNonEmptyString } from './lib/shared/object-guards.js';
import { detectDesktopNotify, detectPlanModeExperiment, isEnvFlagEnabled } from './lib/server-frame/env-flags.js';

const packageVersionSchema = z.object({ version: z.string().optional() });

export function resolveRuntimeConfig(serverDirectory: string, process: NodeJS.Process) {
 const OHPICHAMBER_VERSION = (() => {
  try {
   const packagePath = path.resolve(serverDirectory, '..', 'package.json');
   const raw = fs.readFileSync(packagePath, 'utf8');
   const parsed = packageVersionSchema.safeParse(JSON.parse(raw));
   const version = parsed.success ? asNonEmptyString(parsed.data.version) : null;
   if (version) {
    return version;
   }
  } catch {
   return 'unknown';
  }
  return 'unknown';
 })();

 const OHPICHAMBER_VERBOSE_REQUEST_LOGS = isEnvFlagEnabled(process.env.OHPICHAMBER_VERBOSE_REQUEST_LOGS);

 const PLAN_MODE_EXPERIMENT_ENABLED = detectPlanModeExperiment(process);

 const ENV_DESKTOP_NOTIFY = detectDesktopNotify(process);

 const OHPICHAMBER_DEFAULT_CONFIG_ROOT = path.join(os.homedir(), '.config', 'ohpichamber');
 const OHPICHAMBER_USER_CONFIG_ROOT = process.env.OHPICHAMBER_DATA_DIR
  ? path.resolve(process.env.OHPICHAMBER_DATA_DIR)
  : OHPICHAMBER_DEFAULT_CONFIG_ROOT;
 const OHPICHAMBER_USER_THEMES_DIR = path.join(OHPICHAMBER_USER_CONFIG_ROOT, 'themes');
 const OHPICHAMBER_PROJECTS_CONFIG_DIR = path.join(OHPICHAMBER_USER_CONFIG_ROOT, 'projects');
 const OHPICHAMBER_CHATS_DIR = process.env.OHPICHAMBER_CHATS_DIR && process.env.OHPICHAMBER_CHATS_DIR.trim()
  ? path.resolve(process.env.OHPICHAMBER_CHATS_DIR.trim())
  : path.join(OHPICHAMBER_USER_CONFIG_ROOT, 'chats');

 const OHPICHAMBER_DATA_DIR = OHPICHAMBER_USER_CONFIG_ROOT;
 const SETTINGS_FILE_PATH = path.join(OHPICHAMBER_DATA_DIR, 'settings.json');
 const PUSH_SUBSCRIPTIONS_FILE_PATH = path.join(OHPICHAMBER_DATA_DIR, 'push-subscriptions.json');
 const APNS_TOKENS_FILE_PATH = path.join(OHPICHAMBER_DATA_DIR, 'apns-tokens.json');
 const REMOTE_CLIENTS_FILE_PATH = path.join(OHPICHAMBER_DATA_DIR, 'remote-clients.json');
 const CLIENT_PAIRING_SESSIONS_FILE_PATH = path.join(OHPICHAMBER_DATA_DIR, 'client-pairing-sessions.json');
 const CLOUDFLARE_MANAGED_REMOTE_TUNNELS_FILE_PATH = path.join(OHPICHAMBER_DATA_DIR, 'cloudflare-managed-remote-tunnels.json');
 const CLOUDFLARE_LEGACY_NAMED_TUNNELS_FILE_PATH = path.join(OHPICHAMBER_DATA_DIR, 'cloudflare-named-tunnels.json');

 return {
  OHPICHAMBER_VERSION,
  OHPICHAMBER_VERBOSE_REQUEST_LOGS,
  PLAN_MODE_EXPERIMENT_ENABLED,
  ENV_DESKTOP_NOTIFY,
  OHPICHAMBER_DEFAULT_CONFIG_ROOT,
  OHPICHAMBER_USER_CONFIG_ROOT,
  OHPICHAMBER_USER_THEMES_DIR,
  OHPICHAMBER_PROJECTS_CONFIG_DIR,
  OHPICHAMBER_CHATS_DIR,
  OHPICHAMBER_DATA_DIR,
  SETTINGS_FILE_PATH,
  PUSH_SUBSCRIPTIONS_FILE_PATH,
  APNS_TOKENS_FILE_PATH,
  REMOTE_CLIENTS_FILE_PATH,
  CLIENT_PAIRING_SESSIONS_FILE_PATH,
  CLOUDFLARE_MANAGED_REMOTE_TUNNELS_FILE_PATH,
  CLOUDFLARE_LEGACY_NAMED_TUNNELS_FILE_PATH,
 };
}

const TUNNEL_BOOTSTRAP_TTL_DEFAULT_MS = 30 * 60 * 1000;
const TUNNEL_BOOTSTRAP_TTL_MIN_MS = 60 * 1000;
const TUNNEL_BOOTSTRAP_TTL_MAX_MS = 24 * 60 * 60 * 1000;
const TUNNEL_SESSION_TTL_DEFAULT_MS = 8 * 60 * 60 * 1000;
const TUNNEL_SESSION_TTL_MIN_MS = 5 * 60 * 1000;
const TUNNEL_SESSION_TTL_MAX_MS = 30 * 24 * 60 * 60 * 1000;

export function createRuntimeSettingsNormalization(process: NodeJS.Process) {
 return createSettingsNormalizationRuntime({
  os,
  path,
  processLike: process,
  canonicalPaths: createServerCanonicalPaths(),
  tunnelBootstrapTtlDefaultMs: TUNNEL_BOOTSTRAP_TTL_DEFAULT_MS,
  tunnelBootstrapTtlMinMs: TUNNEL_BOOTSTRAP_TTL_MIN_MS,
  tunnelBootstrapTtlMaxMs: TUNNEL_BOOTSTRAP_TTL_MAX_MS,
  tunnelSessionTtlDefaultMs: TUNNEL_SESSION_TTL_DEFAULT_MS,
  tunnelSessionTtlMinMs: TUNNEL_SESSION_TTL_MIN_MS,
  tunnelSessionTtlMaxMs: TUNNEL_SESSION_TTL_MAX_MS,
 });
}
