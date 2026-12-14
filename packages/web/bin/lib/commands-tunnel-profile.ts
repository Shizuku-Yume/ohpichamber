import crypto from 'crypto';
import { isString } from '../../server/lib/shared/object-guards.js';
import type { TunnelCommandDependencies, TunnelCommandOptions } from './commands-tunnel.js';
import { discoverRunningInstances, resolveTunnelProviders } from './cli-lifecycle.js';
import { isPromptCancelled, unknownTunnelCommand } from './commands-tunnel-output.js';
import {
  normalizeProfileProvider,
  normalizeProfileMode,
  normalizeProfileName,
  normalizeProfileHostname,
  normalizeProfileToken,
  resolveToken,
  redactProfileForOutput,
  redactProfilesForOutput,
  formatProfileTokenStatus,
  writeTunnelProfilesToDisk,
  writeManagedRemotePairsToDiskFromProfiles,
  resolveProfileByName,
  type TunnelProfile,
  type TunnelProfilesStore,
} from './cli-tunnel-profiles.js';
import {
  intro as clackIntro,
  outro as clackOutro,
  log as clackLog,
  confirm as clackConfirm,
  select as clackSelect,
  text as clackText,
  password as clackPassword,
  cancel as clackCancel,
  isJsonMode,
  isQuietMode,
  canPrompt,
  printJson,
  logStatus,
  formatProviderWithIcon as clackFormatProviderWithIcon,
} from '../cli-output.js';

const TUNNEL_PROFILES_VERSION = 1;

export function persistTunnelProfiles(profiles: TunnelProfile[]) {
  const persisted = { version: TUNNEL_PROFILES_VERSION, profiles };
  writeTunnelProfilesToDisk(persisted);
  writeManagedRemotePairsToDiskFromProfiles(persisted);
  return persisted;
}

export async function handleTunnelProfileSubcommand(
  options: TunnelCommandOptions,
  action: string | null | undefined,
  { boldText, ensureTunnelProfilesMigrated }: Pick<TunnelCommandDependencies, 'boldText' | 'ensureTunnelProfilesMigrated'>,
) {
  const sub = isString(action) ? action.trim().toLowerCase() : '';
  const store = ensureTunnelProfilesMigrated();

  if (!sub) {
    if (isJsonMode(options)) {
      printJson({
        command: 'tunnel profile',
        subcommands: ['list', 'show', 'add', 'remove'],
      });
      return;
    }

    if (!isQuietMode(options)) {
      clackIntro('Tunnel Profile');
      logStatus('info', 'Available subcommands', 'list, show, add, remove');
      clackLog.step('List profiles: `ohpichamber tunnel profile list`');
      clackLog.step('Show one profile: `ohpichamber tunnel profile show --name <name>`');
      clackLog.step('Add profile: `ohpichamber tunnel profile add --provider cloudflare --mode managed-remote --name <name> --hostname <host> --token <token>`');
      clackLog.step('Remove profile: `ohpichamber tunnel profile remove --name <name>`');
      clackOutro('Choose a subcommand');
    }
    return;
  }

  if (sub === 'list') {
    const providerFilter = normalizeProfileProvider(options.provider);
    const profiles = providerFilter
      ? store.profiles.filter((entry) => entry.provider === providerFilter)
      : store.profiles;
    if (isJsonMode(options)) {
      printJson({ profiles: redactProfilesForOutput(profiles, options.showSecrets) });
      return;
    }

    if (isQuietMode(options)) {
      for (const profile of profiles) {
        process.stdout.write(`${profile.name} ${profile.provider}/${profile.mode} ${profile.hostname}\n`);
      }
      return;
    }

    clackIntro('Tunnel Profiles');
    for (const profile of profiles) {
      logStatus('success', `${profile.name} (${profile.provider}/${profile.mode})`, `${profile.hostname} ${formatProfileTokenStatus(profile, options.showSecrets)}`);
    }
    clackOutro(`${profiles.length} profile(s)`);
    return;
  }

  if (sub === 'show') {
    const name = normalizeProfileName(options.name);
    if (!name) {
      throw new Error('`tunnel profile show` requires --name <name>.');
    }
    const { profile, error } = resolveProfileByName(store.profiles, name, options.provider);
    if (!profile) {
      throw new Error(error);
    }
    if (isJsonMode(options)) {
      printJson({ profile: redactProfileForOutput(profile, options.showSecrets) });
      return;
    }
    if (isQuietMode(options)) {
      process.stdout.write(`${profile.name} ${profile.provider}/${profile.mode} ${profile.hostname} ${formatProfileTokenStatus(profile, options.showSecrets)}\n`);
      return;
    }
    clackIntro('Tunnel Profile');
    logStatus('success', `${profile.name} (${profile.provider}/${profile.mode})`, `${profile.hostname} ${formatProfileTokenStatus(profile, options.showSecrets)}`);
    clackOutro('show complete');
    return;
  }

  if (sub === 'add') {
    return addTunnelProfile(options, store, boldText);
  }

  if (sub === 'remove') {
    const name = normalizeProfileName(options.name);
    if (!name) {
      throw new Error('`tunnel profile remove` requires --name <name>.');
    }
    const { profile, error } = resolveProfileByName(store.profiles, name, options.provider);
    if (!profile) {
      throw new Error(error);
    }

    const next = store.profiles.filter((entry) => entry.id !== profile.id);
    persistTunnelProfiles(next);

    if (isJsonMode(options)) {
      printJson({ ok: true, removed: redactProfileForOutput(profile, options.showSecrets) });
      return;
    }

    if (isQuietMode(options)) {
      process.stdout.write(`removed ${profile.name} ${profile.provider}/${profile.mode} ${profile.hostname}\n`);
      return;
    }

    clackIntro('Tunnel Profile Removed');
    logStatus('success', `${profile.name} (${profile.provider}/${profile.mode})`, profile.hostname);
    clackOutro('remove complete');
    return;
  }

  throw unknownTunnelCommand('tunnel profile', sub, ['list', 'show', 'add', 'remove']);
}

async function addTunnelProfile(
  options: TunnelCommandOptions,
  store: TunnelProfilesStore,
  boldText: TunnelCommandDependencies['boldText'],
) {
  let provider = normalizeProfileProvider(options.provider);
  let mode = normalizeProfileMode(options.mode);
  let name = normalizeProfileName(options.name);
  let hostname = normalizeProfileHostname(options.hostname);
  const resolvedTokenValue = resolveToken(options);
  let token = normalizeProfileToken(resolvedTokenValue);

  if (canPrompt(options)) {
    if (!provider) {
      const providerResult = await resolveTunnelProviders(options, {
        readPorts: async () => (await discoverRunningInstances()).map((entry) => entry.port),
      });
      const providerOptions = (Array.isArray(providerResult.providers) ? providerResult.providers : [])
        .map((entry) => normalizeProfileProvider(entry?.provider))
        .filter(Boolean)
        .map((providerId) => ({ value: providerId, label: clackFormatProviderWithIcon(providerId) }));

      if (providerOptions.length === 1 && providerOptions[0]) {
        provider = providerOptions[0].value;
      } else if (providerOptions.length > 1) {
        const selectedProvider = await clackSelect({
          message: 'Select tunnel provider',
          options: providerOptions,
        });
        if (isPromptCancelled(selectedProvider)) {
          clackCancel('Profile add cancelled.');
          return;
        }
        provider = normalizeProfileProvider(selectedProvider);
      }
    }

    if (!mode) {
      mode = 'managed-remote';
    }

    if (!name) {
      const enteredName = await clackText({
        message: 'Profile name (Enter to accept/edit)',
        placeholder: 'prod-main',
        initialValue: 'prod-main',
        validate(value: string | undefined) {
          return normalizeProfileName(value).length > 0 ? undefined : 'Profile name is required.';
        },
      });
      if (isPromptCancelled(enteredName)) {
        clackCancel('Profile add cancelled.');
        return;
      }
      name = normalizeProfileName(enteredName);
    }

    const existingProfile = provider && name
      ? store.profiles.find((entry) => entry.provider === provider && entry.name.toLowerCase() === name.toLowerCase())
      : null;

    if (!hostname) {
      const enteredHostname = await clackText({
        message: 'Tunnel hostname (Enter to accept/edit)',
        placeholder: existingProfile?.hostname || 'app.example.com',
        initialValue: existingProfile?.hostname || 'app.example.com',
        validate(value: string | undefined) {
          return normalizeProfileHostname(value).length > 0 ? undefined : 'Hostname is required.';
        },
      });
      if (isPromptCancelled(enteredHostname)) {
        clackCancel('Profile add cancelled.');
        return;
      }
      hostname = normalizeProfileHostname(enteredHostname);
    }

    if (!token && existingProfile?.token) {
      const useExistingToken = await clackConfirm({
        message: `Reuse saved token for profile '${existingProfile.name}'?`,
        initialValue: true,
      });
      if (isPromptCancelled(useExistingToken)) {
        clackCancel('Profile add cancelled.');
        return;
      }
      if (useExistingToken) {
        token = existingProfile.token;
      }
    }
  }

  if (!provider || !mode || !name || !hostname) {
    throw new Error('`tunnel profile add` requires --provider, --mode managed-remote, --name, and --hostname.');
  }

  if (!token) {
    if (canPrompt(options)) {
      const entered = await clackPassword({
        message: `Enter tunnel token for profile '${name}'`,
      });
      if (isPromptCancelled(entered) || !entered || !entered.trim()) {
        clackCancel('Profile add cancelled.');
        return;
      }
      token = normalizeProfileToken(entered.trim());
    }
    if (!token) {
      throw new Error('`tunnel profile add` requires a token (--token, --token-file, or --token-stdin).');
    }
  }
  if (mode !== 'managed-remote') {
    throw new Error('`tunnel profile add` currently supports only --mode managed-remote.');
  }

  const existingIndex = store.profiles.findIndex(
    (entry) => entry.provider === provider && entry.name.toLowerCase() === name.toLowerCase()
  );

  if (existingIndex >= 0 && !options.force && !options.dryRun) {
    if (canPrompt(options)) {
      const shouldOverwrite = await clackConfirm({
        message: `Profile '${name}' already exists for provider '${provider}'. Overwrite?`,
      });
      if (isPromptCancelled(shouldOverwrite) || !shouldOverwrite) {
        clackCancel('Profile add cancelled.');
        return;
      }
    } else {
      throw new Error(`Profile '${name}' already exists for provider '${provider}'. Use --force to overwrite.`);
    }
  }

  if (options.dryRun) {
    const dryRunResult = {
      ok: true,
      dryRun: true,
      action: existingIndex >= 0 ? 'overwrite' : 'create',
      profile: redactProfileForOutput({ name, provider, mode, hostname, token }, options.showSecrets),
    };
    if (isJsonMode(options)) {
      printJson(dryRunResult);
    } else if (!isQuietMode(options)) {
      clackIntro('Tunnel Profile Add (dry-run)');
      logStatus('info', `Would ${existingIndex >= 0 ? 'overwrite' : 'create'}: ${name} (${provider}/${mode})`, `${hostname} ${formatProfileTokenStatus({ token }, options.showSecrets)}`);
      clackOutro('dry-run complete (no changes applied)');
    }
    return;
  }

  const next = [...store.profiles];
  const now = Date.now();
  const current = existingIndex >= 0 ? next[existingIndex] : undefined;
  if (current) {
    next[existingIndex] = {
      ...current,
      mode,
      hostname,
      token,
      updatedAt: now,
    };
  } else {
    next.push({
      id: crypto.randomUUID(),
      name,
      provider,
      mode,
      hostname,
      token,
      createdAt: now,
      updatedAt: now,
    });
  }

  const persisted = persistTunnelProfiles(next);
  const added = persisted.profiles.find((entry) => entry.provider === provider && entry.name.toLowerCase() === name.toLowerCase());

  if (isJsonMode(options)) {
    printJson({ ok: true, profile: redactProfileForOutput(added, options.showSecrets) });
    return;
  }

  if (added === undefined) {
    throw new TypeError("Cannot read properties of undefined (reading 'name')");
  }

  if (isQuietMode(options)) {
    process.stdout.write(`saved ${added.name} ${added.provider}/${added.mode} ${added.hostname}\n`);
    return;
  }

  console.log('');
  clackIntro(boldText('Tunnel Profile Saved'));
  logStatus('success', `${added.name} (${added.provider}/${added.mode})`, `${added.hostname} ${formatProfileTokenStatus(added, options.showSecrets)}`);
  clackOutro('save complete');
  logStatus('info', '[START_PROFILE]', `ohpichamber tunnel start --profile ${added.name}`);
  clackOutro('');
}
