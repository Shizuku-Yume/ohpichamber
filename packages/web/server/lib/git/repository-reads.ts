import path from 'path';

import { normalizeGitOutputPath } from './output-path.js';
import { runGitCommand, runGitCommandOrThrow } from './git-exec.js';
import { normalizePath } from './repository-context.js';
import { primaryWorktreeRootFromGitDir } from './repository-root.js';

import type { PlannedRemote, RepositoryGitPaths } from './service-contracts.js';

export const derivePrimaryWorktreeRootFromGitDir = (gitDir: string) => primaryWorktreeRootFromGitDir(normalizePath(gitDir));

export async function resolvePrimaryWorktreeRoot(directory: string) {
  const result = await runGitCommand(directory, ['rev-parse', '--absolute-git-dir', '--git-common-dir']);
  if (!result.success) {
    return { root: directory };
  }
  const lines = String(result.stdout || '')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  const absoluteGitDir = normalizePath(normalizeGitOutputPath(lines[0] || ''));
  const rootFromAbsoluteGitDir = derivePrimaryWorktreeRootFromGitDir(absoluteGitDir);
  if (rootFromAbsoluteGitDir) {
    return { root: rootFromAbsoluteGitDir };
  }
  const rawCommonDir = normalizePath(normalizeGitOutputPath(lines[1] || ''));
  if (rawCommonDir) {
    const commonDir = path.isAbsolute(rawCommonDir)
      ? rawCommonDir
      : path.resolve(directory, rawCommonDir);
    const rootFromCommonDir = derivePrimaryWorktreeRootFromGitDir(commonDir);
    if (rootFromCommonDir) {
      return { root: rootFromCommonDir };
    }
  }
  return { root: directory };
}

export async function resolveRepositoryGitPaths(directory: string): Promise<RepositoryGitPaths> {
  const result = await runGitCommand(directory, [
    'rev-parse',
    '--absolute-git-dir',
    '--path-format=absolute',
    '--git-common-dir',
    '--is-bare-repository',
  ]);
  if (!result.success) {
    return { supported: false, reason: 'not-a-git-repository' };
  }
  const lines = String(result.stdout || '').split('\n').map((line) => line.trim()).filter(Boolean);
  if (lines.length < 3) return { supported: false, reason: 'unresolved-git-directory' };
  const gitDirectory = path.resolve(directory, lines[0] ?? '');
  const commonDirectory = path.resolve(directory, lines[1] ?? '');
  return {
    supported: true,
    gitDirectory,
    commonDirectory,
    bare: lines[2] === 'true',
  };
}

export function parseRemoteListing(names: string[], listing: string) {
  const urls = new Map<string | undefined, Record<string, string | undefined>>();
  for (const line of String(listing || '').split(/\r?\n/)) {
    const match = line.match(/^([^\t]+)\t(.*) \((fetch|push)\)/);
    if (!match) continue;
    const entry = urls.get(match[1]) ?? {};
    if (entry[match[3] ?? ''] === undefined) entry[match[3] ?? ''] = match[2];
    urls.set(match[1], entry);
  }
  return names.flatMap((name) => {
    const fetchUrl = urls.get(name)?.fetch;
    if (fetchUrl === undefined) return [];
    return [{ name, fetchUrl, pushUrl: urls.get(name)?.push ?? fetchUrl }];
  });
}

export async function getRepositoryRemoteUrls(directory: string, plannedRemote?: PlannedRemote) {
  const remotes = await readRepositoryRemoteUrls(directory, []);
  if (!plannedRemote || remotes.some((remote) => remote.name === plannedRemote.name)) return remotes;
  return readRepositoryRemoteUrls(directory, ['-c', `remote.${plannedRemote.name}.url=${plannedRemote.url}`]);
}

async function readRepositoryRemoteUrls(directory: string, configArgs: string[]) {
  const [namesResult, listResult] = await Promise.all([
    runGitCommand(directory, [...configArgs, 'remote']),
    runGitCommand(directory, [...configArgs, 'remote', '-v']),
  ]);
  if (!namesResult.success) return [];
  const names = String(namesResult.stdout || '').split(/\r?\n/).map((name) => name.trim()).filter(Boolean).sort();
  if (listResult.success) return parseRemoteListing(names, listResult.stdout);
  const configured = await runGitCommand(directory, [...configArgs, 'config', '--name-only', '--get-regexp', '^remote\\..*\\.url$']);
  const withUrl = configured.success || configured.exitCode === 1
    ? new Set(String(configured.stdout || '').split(/\r?\n/).filter(Boolean).map((key) => key.slice('remote.'.length, -'.url'.length)))
    : null;
  return Promise.all(names.filter((name) => !withUrl || withUrl.has(name)).map(async (name) => {
    const [fetchResult, pushResult] = await Promise.all([
      runGitCommand(directory, [...configArgs, 'remote', 'get-url', name]),
      runGitCommand(directory, [...configArgs, 'remote', 'get-url', '--push', name]),
    ]);
    const fetchUrl = fetchResult.success ? String(fetchResult.stdout || '').trim() : '';
    const pushUrl = pushResult.success ? String(pushResult.stdout || '').trim() : fetchUrl;
    return { name, fetchUrl, pushUrl };
  }));
}

export type WorktreeTopLevel =
  | { isRepository: true; root: string; prefix: string }
  | { isRepository: false; root: null; prefix?: undefined };

export async function resolveWorktreeTopLevel(directory: string): Promise<WorktreeTopLevel> {
  const result = await runGitCommand(directory, ['rev-parse', '--show-toplevel', '--show-prefix']);
  const [rootLine = '', prefixLine = ''] = String(result.stdout || '').split('\n');
  const root = normalizePath(normalizeGitOutputPath(rootLine.trim()));
  if (!result.success || !root) {
    return { isRepository: false, root: null };
  }
  return { isRepository: true, root, prefix: prefixLine.trim().replace(/\/+$/, '') };
}

export async function getCommitSummaries<Shas>(directory: string, shas: Shas) {
  const commits = Array.isArray(shas)
    ? shas.map((sha) => String(sha || '').trim()).filter(Boolean)
    : [];
  if (commits.length === 0) {
    return { commits: [] };
  }
  if (commits.some((sha) => !/^[0-9a-fA-F]{4,64}$/.test(sha))) {
    throw new Error('Invalid commit SHA');
  }
  const result = await runGitCommandOrThrow(
    directory,
    ['show', '-s', '--format=%H%x09%h%x09%s', ...commits, '--'],
    'Failed to get commit summaries'
  );
  const parsed = String(result.stdout || '')
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const [sha, short, subject] = line.split('\t');
      return { sha: sha || '', short: short || '', subject: subject || '' };
    })
    .filter((entry) => entry.sha && entry.short);
  return { commits: parsed };
}

