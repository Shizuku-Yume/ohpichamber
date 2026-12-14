import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isRecord } from 'ohpichamber/server/lib/shared/guards.js';
import { parseSettingsJson } from 'ohpichamber/server/lib/settings/settings-files.js';
import { mutateDesktopSettings } from './windows-file-replace.mjs';
import { expandSshIncludeToken, splitShellWords } from './ssh-command.mjs';
import { LOCAL_HOST_ID } from './ssh-instance-config.mjs';

/** @typedef {import('./ssh-manager.mjs').ElectronSshManager} SshManager */

const readJsonRoot = (settingsFilePath) => {
  try {
    /** @type {unknown} */
    const parsed = parseSettingsJson(fs.readFileSync(settingsFilePath, 'utf8'));
    return isRecord(parsed) ? parsed : {};
  } catch {
    return {};
  }
};

export function parseSshConfigCandidates(filePath, source, visited = new Set()) {
  const resolvedPath = path.resolve(filePath);
  if (visited.has(resolvedPath) || !fs.existsSync(resolvedPath)) return [];
  visited.add(resolvedPath);

  const content = fs.readFileSync(resolvedPath, 'utf8');
  const candidates = [];
  const baseDir = path.dirname(resolvedPath);
  for (const line of content.split(/\r?\n/)) {
    const trimmed = (line.split('#')[0] || '').trim();
    if (!trimmed) continue;

    if (/^include(?:\s|$)/i.test(trimmed)) {
      const includeExpr = trimmed.replace(/^include\s+/i, '').trim();
      if (!includeExpr) continue;
      let includeTokens = [];
      try {
        includeTokens = splitShellWords(includeExpr);
      } catch {
        includeTokens = includeExpr.split(/\s+/).filter(Boolean);
      }
      for (const includeToken of includeTokens) {
        const includePaths = expandSshIncludeToken(includeToken, baseDir);
        for (const includePath of includePaths) {
          candidates.push(...parseSshConfigCandidates(includePath, source, visited));
        }
      }
      continue;
    }

    if (!/^host(?:\s|$)/i.test(trimmed)) continue;
    const rest = trimmed.replace(/^host\s+/i, '').trim();
    if (!rest) continue;
    for (const token of rest.split(/\s+/)) {
      const host = token.trim();
      if (!host || host.startsWith('!') || host === '*') continue;
      candidates.push({
        host,
        pattern: /[*?]/.test(host),
        source,
        sshCommand: `ssh ${host}`,
      });
    }
  }
  return candidates;
}

/** @param {Pick<SshManager, 'parseSshConfigCandidates'>} manager */
export async function importHosts(manager) {
  const candidates = [
    ...manager.parseSshConfigCandidates(path.join(os.homedir(), '.ssh', 'config'), 'user'),
    ...manager.parseSshConfigCandidates('/etc/ssh/ssh_config', 'global'),
  ];
  const seen = new Set();
  return candidates
    .filter((item) => !seen.has(item.host) && seen.add(item.host))
    .sort((left, right) => left.host.localeCompare(right.host));
}

export function readInstances(settingsFilePath) {
  const root = readJsonRoot(settingsFilePath);
  return { instances: Array.isArray(root.desktopSshInstances) ? root.desktopSshInstances : [] };
}

/** @param {Pick<SshManager, 'sanitizeInstance' | 'settingsFilePath'>} manager */
export async function setInstances(manager, config) {
  await mutateDesktopSettings(manager.settingsFilePath, (root) => {
    const previousSshIds = new Set(
      (Array.isArray(root.desktopSshInstances) ? root.desktopSshInstances : [])
        .map((entry) => String(entry?.id || '').trim())
        .filter((id) => id && id !== LOCAL_HOST_ID)
    );
    const instances = Array.isArray(config?.instances) ? config.instances.map((instance) => manager.sanitizeInstance(instance)) : [];
    root.desktopSshInstances = instances;

    const hosts = Array.isArray(root.desktopHosts) ? root.desktopHosts.filter(Boolean) : [];
    const nextIds = new Set(instances.map((instance) => instance.id));

    const filteredHosts = hosts.filter((entry) => {
      const id = String(entry?.id || '').trim();
      return id && id !== LOCAL_HOST_ID && !(previousSshIds.has(id) && !nextIds.has(id));
    });

    for (const instance of instances) {
      const label = instance.nickname?.trim() || instance.sshParsed?.destination || instance.id;
      const existing = filteredHosts.find((entry) => entry?.id === instance.id);
      if (existing) {
        existing.label = label;
        if (!existing.url || !String(existing.url).trim()) {
          existing.url = 'http://127.0.0.1/';
        }
      } else {
        filteredHosts.push({ id: instance.id, label, url: 'http://127.0.0.1/' });
      }
    }

    root.desktopHosts = filteredHosts;
    if (typeof root.desktopDefaultHostId === 'string' && previousSshIds.has(root.desktopDefaultHostId) && !nextIds.has(root.desktopDefaultHostId)) {
      root.desktopDefaultHostId = LOCAL_HOST_ID;
    }
  });
}

export async function updateHostRuntime(settingsFilePath, instanceId, label, localUrl, clientToken = '') {
  await mutateDesktopSettings(settingsFilePath, (root) => {
    const hosts = Array.isArray(root.desktopHosts) ? root.desktopHosts : [];
    const existing = hosts.find((entry) => entry?.id === instanceId);
    const token = typeof clientToken === 'string' ? clientToken.trim() : '';
    if (existing) {
      existing.label = label;
      existing.url = localUrl;
      existing.apiUrl = localUrl;
      if (token) existing.clientToken = token;
    } else {
      hosts.push({ id: instanceId, label, url: localUrl, apiUrl: localUrl, ...(token ? { clientToken: token } : {}) });
    }
    root.desktopHosts = hosts;
  });
}

export async function persistLocalPort(settingsFilePath, instanceId, localPort) {
  await mutateDesktopSettings(settingsFilePath, (root) => {
    const instances = Array.isArray(root.desktopSshInstances) ? root.desktopSshInstances : [];
    for (const instance of instances) {
      if (instance?.id !== instanceId) continue;
      instance.localForward = instance.localForward && typeof instance.localForward === 'object' ? instance.localForward : {};
      instance.localForward.preferredLocalPort = localPort;
    }
    root.desktopSshInstances = instances;
  });
}
