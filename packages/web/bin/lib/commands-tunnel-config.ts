import fs from 'fs';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { isString } from '../../server/lib/shared/object-guards.js';
import type { TunnelCommandDependencies, TunnelCommandOptions } from './commands-tunnel.js';
import { assertSafeBrowserPort } from './cli-network.js';
import { readLastManagedLocalConfigPath, writeLastManagedLocalConfigPath } from './cli-paths.js';
import { DEFAULT_TUNNEL_PROVIDER_CAPABILITIES } from './cli-tunnel-capabilities.js';
import {
  normalizeProfileName,
  normalizeProfileHostname,
  suggestProfileNameFromHostname,
  resolveToken,
  resolveProfileByName,
  type TunnelProfile,
} from './cli-tunnel-profiles.js';
import { resolveTunnelTtlOverrides } from './cli-tunnel-utils.js';
import { formatModeRequirements, isPromptCancelled } from './commands-tunnel-output.js';
import { persistTunnelProfiles } from './commands-tunnel-profile.js';
import {
  box as clackBox,
  confirm as clackConfirm,
  select as clackSelect,
  text as clackText,
  password as clackPassword,
  cancel as clackCancel,
  canPrompt,
  formatProviderWithIcon as clackFormatProviderWithIcon,
} from '../cli-output.js';

interface TunnelModeOption {
  value: string;
  label: string;
  hint?: string;
}

function getDefaultCloudflaredConfigPath() {
  return path.join(os.homedir(), '.cloudflared', 'config.yml');
}

function isReadableRegularFile(filePath: string) {
  if (filePath.trim().length === 0) {
    return false;
  }
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    fs.accessSync(filePath, fs.constants.R_OK);
    return true;
  } catch {
    return false;
  }
}

interface RemoteInputs {
  provider: string;
  hostname: string | undefined;
  token: string | undefined;
  selectedProfile: TunnelProfile | null | undefined;
}

async function resolveManagedRemote(
  options: TunnelCommandOptions,
  ensureTunnelProfilesMigrated: TunnelCommandDependencies['ensureTunnelProfilesMigrated'],
  { provider, hostname, token, selectedProfile }: RemoteInputs,
) {
  if (!(isString(hostname) && hostname.trim().length > 0)) {
    if (canPrompt(options)) {
      const profilesStore = ensureTunnelProfilesMigrated();
      const lastManagedRemoteProfile = [...profilesStore.profiles]
        .filter((entry) => entry.provider === provider && entry.mode === 'managed-remote')
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))[0];
      const suggestedHostname = normalizeProfileHostname(lastManagedRemoteProfile?.hostname) || 'app.example.com';
      const enteredHostname: string | symbol = await clackText({
        message: 'Enter managed-remote tunnel hostname',
        placeholder: suggestedHostname,
        initialValue: suggestedHostname,
        validate(value: string | undefined) {
          if (!isString(value) || value.trim().length === 0) {
            return 'Hostname is required.';
          }
          return undefined;
        },
      });
      if (isPromptCancelled(enteredHostname)) {
        clackCancel('Tunnel start cancelled.');
        return;
      }
      hostname = enteredHostname.trim();
    } else {
      throw new Error('Managed-remote mode requires --hostname <hostname>.');
    }
  }

  if (!(isString(token) && token.trim().length > 0)) {
    if (canPrompt(options)) {
      const entered: string | symbol = await clackPassword({
        message: 'Enter managed-remote tunnel token',
      });
      if (isPromptCancelled(entered) || !entered || !entered.trim()) {
        clackCancel('Tunnel start cancelled.');
        return;
      }
      token = entered.trim();
    } else {
      throw new Error('Managed-remote mode requires a token (--token, --token-file, or --token-stdin).');
    }
  }

  if (!selectedProfile && canPrompt(options)) {
    const runChoice = await clackSelect({
      message: 'Run once, or save profile and run?',
      options: [
        { value: 'run', label: 'Run once', hint: 'Do not save profile' },
        { value: 'save-run', label: 'Save profile and run', hint: 'Reuse with --profile later' },
      ],
    });
    if (isPromptCancelled(runChoice)) {
      clackCancel('Tunnel start cancelled.');
      return;
    }

    if (runChoice === 'save-run') {
      const suggestedName = suggestProfileNameFromHostname(hostname);
      const enteredProfileName = await clackText({
        message: 'Profile name',
        placeholder: suggestedName,
        initialValue: suggestedName,
        validate(value: string | undefined) {
          return normalizeProfileName(value).length > 0 ? undefined : 'Profile name is required.';
        },
      });
      if (isPromptCancelled(enteredProfileName)) {
        clackCancel('Tunnel start cancelled.');
        return;
      }

      const desiredName = normalizeProfileName(enteredProfileName);
      const store = ensureTunnelProfilesMigrated();
      const existingIndex = store.profiles.findIndex(
        (entry) => entry.provider === provider && entry.name.toLowerCase() === desiredName.toLowerCase()
      );

      if (existingIndex >= 0) {
        const shouldOverwrite = await clackConfirm({
          message: `Profile '${desiredName}' already exists. Overwrite and run?`,
          initialValue: true,
        });
        if (isPromptCancelled(shouldOverwrite) || !shouldOverwrite) {
          clackCancel('Tunnel start cancelled.');
          return;
        }
      }

      const now = Date.now();
      const nextProfiles = [...store.profiles];
      const current = existingIndex >= 0 ? nextProfiles[existingIndex] : undefined;
      if (current) {
        nextProfiles[existingIndex] = {
          ...current,
          mode: 'managed-remote',
          hostname,
          token,
          updatedAt: now,
        };
      } else {
        nextProfiles.push({
          id: crypto.randomUUID(),
          name: desiredName,
          provider,
          mode: 'managed-remote',
          hostname,
          token,
          createdAt: now,
          updatedAt: now,
        });
      }

      const persisted = persistTunnelProfiles(nextProfiles);

      selectedProfile = persisted.profiles.find(
        (entry) => entry.provider === provider && entry.name.toLowerCase() === desiredName.toLowerCase()
      ) || null;
    }
  }

  if (isString(options.token) && !options.tokenFile && !options.tokenStdin && canPrompt(options)) {
    clackBox(
      'Token passed via --token is visible in your shell history and process list.\n' +
      'Consider using --token-file or --token-stdin for better security.',
      'Security Warning',
    );
  }
  return { hostname, token, selectedProfile };
}

async function resolveManagedLocal(options: TunnelCommandOptions) {
  const hasConfigPath = isString(options.configPath) && options.configPath.trim().length > 0;
  if (!hasConfigPath && canPrompt(options)) {
    const lastConfigPath = readLastManagedLocalConfigPath();
    const defaultConfigPath = getDefaultCloudflaredConfigPath();
    const suggestedConfigPath = lastConfigPath || defaultConfigPath;
    const suggestedConfigFound = isReadableRegularFile(suggestedConfigPath);
    const defaultConfigFound = isReadableRegularFile(defaultConfigPath);

    if (suggestedConfigFound || defaultConfigFound) {
      const foundPath = suggestedConfigFound ? suggestedConfigPath : defaultConfigPath;
      const configChoice = await clackSelect({
        message: 'Managed-local config',
        options: [
          {
            value: 'default',
            label: 'Use found config',
            hint: foundPath,
          },
          {
            value: 'custom',
            label: 'Enter config path',
          },
        ],
      });
      if (isPromptCancelled(configChoice)) {
        clackCancel('Tunnel start cancelled.');
        return false;
      }
      if (configChoice === 'default') {
        options.configPath = foundPath;
      }
    }

    if (!(isString(options.configPath) && options.configPath.trim().length > 0)) {
      const enteredPath = await clackText({
        message: 'Enter managed-local config path',
        placeholder: suggestedConfigPath,
        initialValue: suggestedConfigPath,
        validate(value: string | undefined) {
          if (!isString(value) || value.trim().length === 0) {
            return 'Config path is required.';
          }
          return undefined;
        },
      });
      if (isPromptCancelled(enteredPath)) {
        clackCancel('Tunnel start cancelled.');
        return false;
      }
      options.configPath = enteredPath.trim();
    }

    if (isString(options.configPath) && options.configPath.trim().length > 0) {
      writeLastManagedLocalConfigPath(options.configPath);
    }
  }
  return true;
}

export async function resolveTunnelStartConfig(
  options: TunnelCommandOptions,
  ensureTunnelProfilesMigrated: TunnelCommandDependencies['ensureTunnelProfilesMigrated'],
) {
  let provider = isString(options.provider) && options.provider.trim().length > 0
    ? options.provider.trim().toLowerCase()
    : '';
  let mode = isString(options.mode) && options.mode.trim().length > 0
    ? options.mode.trim().toLowerCase()
    : '';
  const resolvedTokenValue = resolveToken(options);
  let token = isString(resolvedTokenValue) ? resolvedTokenValue : undefined;
  let hostname = isString(options.hostname) ? options.hostname : undefined;
  let selectedProfile = null;

  if (options.explicitPort) {
    assertSafeBrowserPort(options.port, { context: 'Tunnel start' });
  }

  if (isString(options.profile) && options.profile.trim().length > 0) {
    const store = ensureTunnelProfilesMigrated();
    const resolved = resolveProfileByName(store.profiles, options.profile, provider || options.provider);
    if (!resolved.profile) {
      throw new Error(resolved.error);
    }
    selectedProfile = resolved.profile;
    provider = provider || selectedProfile.provider;
    mode = mode || selectedProfile.mode;
    token = (isString(token) && token.trim().length > 0) ? token : selectedProfile.token;
    hostname = isString(options.hostname) && options.hostname.trim().length > 0 ? options.hostname : selectedProfile.hostname;
  }

  if (!selectedProfile && !mode && canPrompt(options)) {
    const store = ensureTunnelProfilesMigrated();
    if (store.profiles.length > 0) {
      const profileChoice = await clackSelect({
        message: 'Start from a saved profile or choose a mode?',
        options: [
          { value: '__mode__', label: 'Choose a mode manually' },
          ...store.profiles.map((p) => ({
            value: p.id,
            label: `${p.name} (${p.provider}/${p.mode})`,
            hint: p.hostname,
          })),
        ],
      });
      if (isPromptCancelled(profileChoice)) {
        clackCancel('Tunnel start cancelled.');
        return;
      }
      if (profileChoice !== '__mode__') {
        selectedProfile = store.profiles.find((p) => p.id === profileChoice);
        if (selectedProfile) {
          provider = provider || selectedProfile.provider;
          mode = mode || selectedProfile.mode;
          token = (isString(token) && token.trim().length > 0) ? token : selectedProfile.token;
          hostname = isString(options.hostname) && options.hostname.trim().length > 0 ? options.hostname : selectedProfile.hostname;
        }
      }
    }
  }

  provider = provider || 'cloudflare';
  const providerCaps = DEFAULT_TUNNEL_PROVIDER_CAPABILITIES.find(
    (cap) => cap.provider === provider
  );

  if (!mode && canPrompt(options)) {
    const modes = providerCaps?.modes || [];
    if (modes.length > 1) {
      const modeChoice = await clackSelect({
        message: `Select tunnel mode for ${clackFormatProviderWithIcon(provider)}`,
        options: modes.map((m) => {
          const option: TunnelModeOption = {
            value: m.key,
            label: `${m.key} — ${m.label}`,
          };
          if (formatModeRequirements(m) !== 'none') option.hint = `requires: ${formatModeRequirements(m)}`;
          return option;
        }),
      });
      if (isPromptCancelled(modeChoice)) {
        clackCancel('Tunnel start cancelled.');
        return;
      }
      mode = modeChoice;
    }
  }

  mode = mode || providerCaps?.defaults?.mode || 'quick';
  if (mode === 'managed-remote') {
    const remote = await resolveManagedRemote(options, ensureTunnelProfilesMigrated, { provider, hostname, token, selectedProfile });
    if (!remote) return;
    ({ hostname, token, selectedProfile } = remote);
  } else if (mode === 'managed-local' && !await resolveManagedLocal(options)) {
    return;
  }

  const ttlOverrides = await resolveTunnelTtlOverrides(options);
  if (ttlOverrides === null) {
    return;
  }
  return { provider, mode, hostname, token, selectedProfile, ...ttlOverrides };
}
