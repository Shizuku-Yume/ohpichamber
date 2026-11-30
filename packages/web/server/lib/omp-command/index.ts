import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

function compareVersions(left: string, right: string): number {
  const leftParts = String(left).split('.').map((part) => Number.parseInt(part, 10) || 0);
  const rightParts = String(right).split('.').map((part) => Number.parseInt(part, 10) || 0);
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const diff = (leftParts[index] || 0) - (rightParts[index] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

export interface OmpCommandRuntime {
  bunPath: string;
  cliEntry: string;
  version: string;
  id: string;
  stable?: boolean | undefined;
}

export interface OmpCommandWindowsCommandResult {
  status: number;
  stdout: string;
  stderr: string;
  error?: Error | undefined;
}

export type OmpCommandWindowsCommandRunner = (
  command: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv | undefined },
) => OmpCommandWindowsCommandResult;

export interface OmpCommandContext {
  platform: NodeJS.Platform | string;
  env: Record<string, string | undefined>;
  homeDir: string;
  runtime: OmpCommandRuntime;
  appUpdateMessage?: string | undefined;
  runWindowsCommand?: OmpCommandWindowsCommandRunner | undefined;
}

export type OmpCommandStateName = 'installed' | 'outdated' | 'absent' | 'other-omp' | 'foreign-file' | 'path-missing';

export interface OmpCommandState {
  state: OmpCommandStateName;
  launcherPath: string;
  binDir: string;
  otherOmpPath?: string | undefined;
  pathHint?: string | undefined;
  installedVersion?: string | undefined;
  runtimeVersion: string;
}

export const LAUNCHER_MARKER_PREFIX = 'ohpichamber-omp-launcher';

export const OMP_COMMAND_STATES: readonly OmpCommandStateName[] = Object.freeze([
  'installed',
  'outdated',
  'absent',
  'other-omp',
  'foreign-file',
  'path-missing',
]);

export const OMP_COMMAND_UPDATE_MESSAGE = 'This omp is provided by OhPiChamber. Update the OhPiChamber app to update omp.';
export const OMP_COMMAND_UPDATE_MESSAGE_NPM = 'This omp is provided by the ohpichamber npm package. Update the package to update OMP.';
export const OMP_COMMAND_UPDATE_MESSAGE_DESKTOP = 'This omp is provided by the OhPiChamber desktop app. Update the app to update OMP.';
export const OMP_COMMAND_UPDATE_MESSAGE_DOCKER = 'This omp is provided by the OhPiChamber image. Pull or rebuild a newer image to update OMP.';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const POSIX_TEMPLATE_PATH = path.join(MODULE_DIR, 'templates', 'omp.sh');
const WINDOWS_TEMPLATE_PATH = path.join(MODULE_DIR, 'templates', 'omp.cmd');

const POSIX_BIN_DIR = '.local/bin';
const WINDOWS_BIN_DIR = path.join('AppData', 'Local', 'OhPiChamber', 'bin');
const REMOVED_FLAG_NAME = 'omp-command.removed';
const RUNTIME_COPY_DIR_NAME = 'omp-runtime';
const COPY_COMPLETE_MARKER = '.copy-complete';

const TEMPLATE_GENERATION = 3;

export class OmpCommandError extends Error {
  code: string;

  constructor(code: string, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = 'OmpCommandError';
    this.code = code;
  }
}

const isWindows = (platform: string): boolean => platform === 'win32';

function envValue(env: Record<string, string | undefined> | undefined, name: string): string | undefined {
  const value = env?.[name];
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  return text ? text : undefined;
}

function splitPathList(value: string | undefined, platform: string): string[] {
  if (!value) return [];
  const separator = isWindows(platform) ? ';' : ':';
  return value.split(separator).filter((entry) => entry.trim().length > 0);
}

function executableExtensions(platform: string, env: Record<string, string | undefined>): string[] {
  if (!isWindows(platform)) return [''];
  const pathext = envValue(env, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD';
  const extensions = splitPathList(pathext.toLowerCase(), 'win32');
  return ['', '.exe', '.cmd', '.bat', ...extensions]
    .filter((extension, index, all) => all.indexOf(extension) === index);
}

export function normalizeForComparison(filePath: string, platform: string): string {
  const normalized = path.normalize(filePath);
  return isWindows(platform) ? normalized.toLowerCase() : normalized;
}

function sameFileReference(left: string, right: string, platform: string): boolean {
  return normalizeForComparison(left, platform) === normalizeForComparison(right, platform);
}

function isExecutableFile(filePath: string): boolean {
  try {
    const stat = fs.statSync(filePath);
    return stat.isFile();
  } catch {
    return false;
  }
}

export function ompBinaryNames(platform: string, env: Record<string, string | undefined>): string[] {
  if (!isWindows(platform)) return ['omp'];
  return executableExtensions(platform, env).map((extension) => `omp${extension}`);
}

export function resolveBinDir(ctx: OmpCommandContext): string {
  if (isWindows(ctx.platform)) {
    const localAppData = envValue(ctx.env, 'LOCALAPPDATA');
    if (localAppData) return path.join(localAppData, 'OhPiChamber', 'bin');
    return path.join(ctx.homeDir, WINDOWS_BIN_DIR);
  }
  return path.join(ctx.homeDir, POSIX_BIN_DIR);
}

export function resolveLauncherPath(ctx: OmpCommandContext): string {
  return path.join(resolveBinDir(ctx), isWindows(ctx.platform) ? 'omp.cmd' : 'omp');
}

export function resolveManagedLauncherPath(ctx: OmpCommandContext): string {
  return path.join(resolveManagerRoot(ctx), 'bin', isWindows(ctx.platform) ? 'omp.cmd' : 'omp');
}

export function resolveRemovedFlagPath(ctx: OmpCommandContext): string {
  return path.join(resolveManagerRoot(ctx), REMOVED_FLAG_NAME);
}

export function resolveManagerRoot(ctx: OmpCommandContext): string {
  const dataDir = envValue(ctx.env, 'OPENCHAMBER_DATA_DIR');
  const parent = dataDir ? path.resolve(dataDir) : path.join(ctx.homeDir, '.config', 'ohpichamber');
  return path.join(parent, RUNTIME_COPY_DIR_NAME);
}

export function resolveRuntimeCopyDir(ctx: OmpCommandContext): string {
  return path.join(resolveManagerRoot(ctx), 'versions', ctx.runtime.id);
}

export interface RuntimeCopyStatus {
  complete: boolean;
  bunPath: string;
  cliEntry: string;
}

export function inspectRuntimeCopyDir(copyDir: string, platform: string): RuntimeCopyStatus {
  const bunPath = path.join(copyDir, isWindows(platform) ? 'bun.exe' : 'bun');
  const cliEntry = path.join(copyDir, 'dist', 'cli.js');
  let markerPresent = false;
  try {
    markerPresent = fs.statSync(path.join(copyDir, COPY_COMPLETE_MARKER)).isFile();
  } catch {
    markerPresent = false;
  }
  const complete = markerPresent && isExecutableFile(bunPath) && isExecutableFile(cliEntry);
  return { complete, bunPath, cliEntry };
}

export function runtimeCopyComplete(ctx: OmpCommandContext): boolean {
  return inspectRuntimeCopyDir(resolveRuntimeCopyDir(ctx), String(ctx.platform)).complete;
}

interface RuntimeBinAndCli {
  bunPath: string;
  cliEntry: string;
}

function resolveRuntimeBinAndCli(ctx: OmpCommandContext): RuntimeBinAndCli {
  const copyDir = resolveRuntimeCopyDir(ctx);
  const copy = inspectRuntimeCopyDir(copyDir, String(ctx.platform));
  if (copy.complete) {
    return { bunPath: copy.bunPath, cliEntry: copy.cliEntry };
  }
  if (ctx.runtime.stable === true) {
    return { bunPath: ctx.runtime.bunPath, cliEntry: ctx.runtime.cliEntry };
  }
  throw new OmpCommandError(
    'runtime-copy-not-ready',
    `The OMP runtime copy at ${copyDir} is missing or incomplete; wait for the app to finish preparing it before installing the omp command.`,
  );
}

function pathEntries(ctx: OmpCommandContext): string[] {
  return splitPathList(envValue(ctx.env, 'PATH') ?? '', ctx.platform);
}

function realpathSafe(filePath: string): string {
  try {
    return fs.realpathSync(filePath);
  } catch {
    return filePath;
  }
}

function findOtherOmp(ctx: OmpCommandContext, { excludePath }: { excludePath?: string } = {}): string | null {
  const names = ompBinaryNames(ctx.platform, ctx.env);
  for (const entry of pathEntries(ctx)) {
    for (const name of names) {
      const candidate = path.join(entry, name);
      if (!isExecutableFile(candidate)) continue;
      if (excludePath) {
        const same = sameFileReference(candidate, excludePath, ctx.platform)
          || sameFileReference(realpathSafe(candidate), realpathSafe(excludePath), ctx.platform);
        if (same) continue;
      }
      return candidate;
    }
  }
  return null;
}

function readLauncherHeader(filePath: string): string[] | null {
  let fd: number;
  try {
    fd = fs.openSync(filePath, 'r');
  } catch {
    return null;
  }
  try {
    const buffer = Buffer.alloc(8192);
    const read = fs.readSync(fd, buffer, 0, buffer.length, 0);
    const text = buffer.toString('utf8', 0, read).replace(/\r\n/g, '\n');
    return text.split('\n').slice(0, 8);
  } catch {
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

function symlinkResolvesInsideManagerRoot(launcherPath: string, managerRoot: string): boolean {
  let real: string;
  let rootReal: string;
  try {
    real = fs.realpathSync(launcherPath);
  } catch {
    return false;
  }
  try {
    rootReal = fs.realpathSync(managerRoot);
  } catch {
    rootReal = path.resolve(managerRoot);
  }
  const rootWithSeparator = rootReal.endsWith(path.sep) ? rootReal : `${rootReal}${path.sep}`;
  return real === rootReal || real.startsWith(rootWithSeparator);
}

const MARKER_PATTERN = /^[ \t]*(?:#|rem)[ \t]+ohpichamber-omp-launcher[ \t]+runtime=(\S+)[ \t]+version=(\S+?)(?:[ \t]+template=(\d+))?[ \t]*$/i;

export function parseLauncherMarker(lines: string[] | null): { runtime: string; version: string; template: number } | null {
  if (!Array.isArray(lines)) return null;
  for (const line of lines) {
    const match = MARKER_PATTERN.exec(line.replace(/\r$/, ''));
    if (match) {
      return {
        runtime: match[1] ?? '',
        version: match[2] ?? '',
        template: match[3] ? Number.parseInt(match[3], 10) : 1,
      };
    }
  }
  return null;
}

function shQuote(value: string): string {
  return value.replaceAll("'", "'\\''");
}

function cmdEchoEscape(value: string): string {
  return value
    .replaceAll('%', '%%')
    .replaceAll('^', '^^')
    .replaceAll('&', '^&')
    .replaceAll('|', '^|')
    .replaceAll('<', '^<')
    .replaceAll('>', '^>')
    .replaceAll('(', '^(')
    .replaceAll(')', '^)');
}

function cmdQuote(value: string): string {
  return value.replaceAll('%', '%%').replaceAll('"', '""');
}

function updateMessage(ctx: OmpCommandContext): string {
  const explicit = ctx.appUpdateMessage;
  if (explicit !== undefined && explicit.trim().length > 0) return explicit.trim();
  return OMP_COMMAND_UPDATE_MESSAGE;
}

function renderTemplate(template: string, ctx: OmpCommandContext): string {
  const { bunPath, cliEntry } = resolveRuntimeBinAndCli(ctx);
  if (isWindows(ctx.platform)) {
    return template
      .replaceAll('__RUNTIME_ID__', ctx.runtime.id)
      .replaceAll('__RUNTIME_VERSION__', ctx.runtime.version)
      .replaceAll('__TEMPLATE_GENERATION__', String(TEMPLATE_GENERATION))
      .replaceAll('__BUN_PATH__', cmdQuote(bunPath))
      .replaceAll('__CLI_ENTRY__', cmdQuote(cliEntry))
      .replaceAll('__UPDATE_MESSAGE__', cmdEchoEscape(updateMessage(ctx)));
  }
  return template
    .replaceAll('__RUNTIME_ID__', ctx.runtime.id)
    .replaceAll('__RUNTIME_VERSION__', ctx.runtime.version)
    .replaceAll('__TEMPLATE_GENERATION__', String(TEMPLATE_GENERATION))
    .replaceAll('__BUN_PATH__', shQuote(bunPath))
    .replaceAll('__CLI_ENTRY__', shQuote(cliEntry))
    .replaceAll('__UPDATE_MESSAGE__', shQuote(updateMessage(ctx)));
}

export function renderLauncher(ctx: OmpCommandContext): string {
  const templatePath = isWindows(ctx.platform) ? WINDOWS_TEMPLATE_PATH : POSIX_TEMPLATE_PATH;
  const template = fs.readFileSync(templatePath, 'utf8');
  return renderTemplate(template, ctx);
}

function writeLauncherAtomic(launcherPath: string, content: string): void {
  fs.mkdirSync(path.dirname(launcherPath), { recursive: true });
  const temporary = `${launcherPath}.tmp-${process.pid}-${Date.now()}`;
  fs.writeFileSync(temporary, content, { mode: 0o755 });
  try {
    fs.renameSync(temporary, launcherPath);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

type LauncherFileState =
  | { kind: 'absent'; launcherPath: string }
  | { kind: 'foreign'; launcherPath: string }
  | { kind: 'ours'; launcherPath: string; marker: { runtime: string; version: string; template: number } };

function readLauncherState(ctx: OmpCommandContext): LauncherFileState {
  const launcherPath = resolveLauncherPath(ctx);
  let entry: fs.Stats;
  try {
    entry = fs.lstatSync(launcherPath);
  } catch {
    return { kind: 'absent', launcherPath };
  }
  if (!entry.isSymbolicLink() && !entry.isFile()) {
    return { kind: 'foreign', launcherPath };
  }
  if (entry.isSymbolicLink() && !symlinkResolvesInsideManagerRoot(launcherPath, resolveManagerRoot(ctx))) {
    return { kind: 'foreign', launcherPath };
  }
  const marker = parseLauncherMarker(readLauncherHeader(launcherPath));
  if (!marker) {
    return { kind: 'foreign', launcherPath };
  }
  return { kind: 'ours', launcherPath, marker };
}

function binDirOnPath(ctx: OmpCommandContext): boolean {
  const binDir = resolveBinDir(ctx);
  const binReal = realpathSafe(binDir);
  if (pathEntries(ctx).some((entry) => (
    sameFileReference(entry, binDir, ctx.platform)
    || sameFileReference(realpathSafe(entry), binReal, ctx.platform)
  ))) {
    return true;
  }
  if (!isWindows(ctx.platform)) return false;
  try {
    return windowsRegistryPathHas(ctx, binDir);
  } catch {
    return false;
  }
}

function windowsRegistryPathHas(ctx: OmpCommandContext, binDir: string): boolean {
  const script = [
    WINDOWS_USER_PATH_PROLOGUE,
    'if ($present) { [Console]::Out.Write("present") } else { [Console]::Out.Write("absent") }',
    WINDOWS_USER_PATH_CLOSER,
  ].join('\n');
  const result = runWindowsPowerShell(ctx, script, binDir);
  if (result.error || result.status !== 0) {
    throw new OmpCommandError(
      'windows-path-read-failed',
      `Could not read the user Path: ${result.stderr.trim() || result.error?.message || `exit ${result.status}`}`,
    );
  }
  return result.stdout.trim() === 'present';
}

function pathHintFor(ctx: OmpCommandContext): string {
  if (isWindows(ctx.platform)) {
    return `Add ${resolveBinDir(ctx)} to the user Path, then open a new terminal.`;
  }
  return 'Add this line to your shell profile, then open a new terminal:\n  export PATH="' + resolveBinDir(ctx) + ':$PATH"';
}

function withWindowsPathMaintenanceNote(hint: string | undefined, error: OmpCommandError): string {
  const base = hint ?? '';
  return `${base} (Automatic update of the user Path failed: ${error.message})`;
}

function removedFlagPresent(ctx: OmpCommandContext): boolean {
  try {
    return fs.statSync(resolveRemovedFlagPath(ctx)).isFile();
  } catch {
    return false;
  }
}

function writeRemovedFlag(ctx: OmpCommandContext): void {
  const flagPath = resolveRemovedFlagPath(ctx);
  fs.mkdirSync(path.dirname(flagPath), { recursive: true });
  const temporary = `${flagPath}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, `removed-by-user\nruntime=${ctx.runtime.id}\n`, { mode: 0o600 });
  fs.renameSync(temporary, flagPath);
}

function clearRemovedFlag(ctx: OmpCommandContext): void {
  fs.rmSync(resolveRemovedFlagPath(ctx), { force: true });
}

const WINDOWS_USER_PATH_CAP = 2048;

function defaultRunWindowsCommand(
  command: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv | undefined },
): OmpCommandWindowsCommandResult {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    shell: false,
    windowsHide: true,
    timeout: 30_000,
    env: { ...process.env, ...options.env },
  });
  return {
    status: result.status ?? -1,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    error: result.error instanceof Error ? result.error : undefined,
  };
}

function runWindows(
  ctx: OmpCommandContext,
  command: string,
  args: string[],
  options: { env?: NodeJS.ProcessEnv | undefined } = {},
): OmpCommandWindowsCommandResult {
  const runner = ctx.runWindowsCommand ?? defaultRunWindowsCommand;
  return runner(command, args, options);
}

const WINDOWS_BIN_DIR_ENV = 'OHPICHAMBER_OMP_BIN_DIR';

const WINDOWS_USER_PATH_PROLOGUE = [
  '$bin = $env:OHPICHAMBER_OMP_BIN_DIR',
  '$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey("Environment", $true)',
  'if ($null -eq $key) { throw "HKCU\\Environment is not writable" }',
  'try {',
  '  $raw = $key.GetValue("Path", "", [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)',
  '  if ($null -eq $raw) { $raw = "" }',
  '  try { $kind = $key.GetValueKind("Path") } catch { $kind = [Microsoft.Win32.RegistryValueKind]::ExpandString }',
  '  if ($kind -ne [Microsoft.Win32.RegistryValueKind]::ExpandString -and $kind -ne [Microsoft.Win32.RegistryValueKind]::String) { $kind = [Microsoft.Win32.RegistryValueKind]::ExpandString }',
  '  $binKey = $bin.TrimEnd("\\", "/").ToLowerInvariant()',
  '  $kept = @()',
  '  $present = $false',
  '  foreach ($entry in $raw -split ";") {',
  '    if ($entry.Trim().Length -eq 0) { continue }',
  '    if ($entry.TrimEnd("\\", "/").ToLowerInvariant() -eq $binKey) { $present = $true; continue }',
  '    $kept += $entry',
  '  }',
].join('\n');

const WINDOWS_USER_PATH_WRITE_LINES = [
  '  $key.SetValue("Path", $joined, $kind)',
].join('\n');

const WINDOWS_PATH_BROADCAST_LINES = [
  'if (-not ("OhPiChamberPathBroadcast" -as [type])) {',
  '  Add-Type -Namespace OhPiChamberPathBroadcast -Name NativeMethods -MemberDefinition @"',
  '[System.Runtime.InteropServices.DllImport("user32.dll", SetLastError = true, CharSet = System.Runtime.InteropServices.CharSet.Auto)]',
  'public static extern System.IntPtr SendMessageTimeout(System.IntPtr hWnd, uint Msg, System.UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out System.UIntPtr lpdwResult);',
  '"@',
  '}',
  '$broadcastResult = [System.UIntPtr]::Zero',
  '[void][OhPiChamberPathBroadcast.NativeMethods]::SendMessageTimeout([System.IntPtr]0xffff, 0x1A, [System.UIntPtr]::Zero, "Environment", 2, 5000, [ref]$broadcastResult)',
].join('\n');

const WINDOWS_USER_PATH_CLOSER = [
  '} finally {',
  '  $key.Close()',
  '}',
].join('\n');

function runWindowsPowerShell(ctx: OmpCommandContext, script: string, binDir: string): OmpCommandWindowsCommandResult {
  return runWindows(ctx, 'powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script,
  ], { env: { [WINDOWS_BIN_DIR_ENV]: binDir } });
}

interface WindowsPathPlan {
  changed: boolean;
  finalCount: number;
}

function runWindowsPathPlan(ctx: OmpCommandContext, binDir: string, mutation: 'add' | 'remove'): WindowsPathPlan {
  const mutate = mutation === 'add'
    ? [
      'if ($present) { [Console]::Out.Write("unchanged") } else {',
      '  $final = @($kept) + $bin',
      '  $joined = $final -join ";"',
      `  if ($joined.Length -gt ${WINDOWS_USER_PATH_CAP}) { [Console]::Out.Write("too-long " + $joined.Length) } else {`,
      WINDOWS_USER_PATH_WRITE_LINES,
      '    [Console]::Out.Write("write " + $final.Count)',
      '  }',
      '}',
    ]
    : [
      'if (-not $present) { [Console]::Out.Write("unchanged") } else {',
      '  $final = @($kept)',
      '  $joined = $final -join ";"',
      WINDOWS_USER_PATH_WRITE_LINES,
      '  [Console]::Out.Write("write " + $final.Count)',
      '}',
    ];
  const script = [
    WINDOWS_USER_PATH_PROLOGUE,
    mutate.join('\n'),
    WINDOWS_PATH_BROADCAST_LINES,
    WINDOWS_USER_PATH_CLOSER,
  ].join('\n');
  const result = runWindowsPowerShell(ctx, script, binDir);
  if (result.error || result.status !== 0) {
    throw new OmpCommandError(
      'windows-path-write-failed',
      `Could not update the user Path: ${result.stderr.trim() || result.error?.message || `exit ${result.status}`}`,
    );
  }
  const answer = result.stdout.trim();
  if (answer === 'unchanged') return { changed: false, finalCount: -1 };
  const tooLong = /^too-long (\d+)$/.exec(answer);
  if (tooLong) {
    throw new OmpCommandError(
      'windows-path-too-long',
      `Refusing to grow the user Path to ${tooLong[1]} characters beyond the per-variable registry limit of ${WINDOWS_USER_PATH_CAP}; shorten the existing user Path first.`,
    );
  }
  const match = /^write (\d+)$/.exec(answer);
  if (match) return { changed: true, finalCount: Number.parseInt(match[1] ?? '0', 10) };
  throw new OmpCommandError(
    'windows-path-write-failed',
    `The user Path update answered unexpectedly (${JSON.stringify(answer)}); check the user Path by hand.`,
  );
}

function verifyWindowsUserPath(ctx: OmpCommandContext, binDir: string, expectPresent: boolean): void {
  const script = [
    WINDOWS_USER_PATH_PROLOGUE,
    'if ($present) { [Console]::Out.Write("present") } else { [Console]::Out.Write("absent") }',
    WINDOWS_USER_PATH_CLOSER,
  ].join('\n');
  const result = runWindowsPowerShell(ctx, script, binDir);
  if (result.error || result.status !== 0) {
    throw new OmpCommandError(
      'windows-path-read-failed',
      `Could not read the user Path back: ${result.stderr.trim() || result.error?.message || `exit ${result.status}`}`,
    );
  }
  const present = result.stdout.trim() === 'present';
  if (present !== expectPresent) {
    throw new OmpCommandError(
      'windows-path-write-failed',
      expectPresent
        ? 'The user Path did not carry the OhPiChamber bin directory after the update; check it by hand.'
        : 'The user Path still carries the OhPiChamber bin directory after the removal; check it by hand.',
    );
  }
}

function assertWindowsBinDirSupported(binDir: string): void {
  if (binDir.includes(';')) {
    throw new OmpCommandError(
      'windows-path-unsupported',
      `The bin directory ${binDir} contains ';', which the Windows Path cannot carry; use an install location without a semicolon.`,
    );
  }
  if ([...binDir].some((ch) => { const code = ch.codePointAt(0) ?? 0; return code < 0x20 || code === 0x7f; })) {
    throw new OmpCommandError(
      'windows-path-unsupported',
      'The bin directory contains control characters, which the Windows Path cannot carry; use an install location with plain printable characters.',
    );
  }
}

export function ensureWindowsUserPath(ctx: OmpCommandContext): void {
  const binDir = resolveBinDir(ctx);
  assertWindowsBinDirSupported(binDir);
  const plan = runWindowsPathPlan(ctx, binDir, 'add');
  if (plan.changed) verifyWindowsUserPath(ctx, binDir, true);
}

export function removeWindowsUserPath(ctx: OmpCommandContext): void {
  const binDir = resolveBinDir(ctx);
  assertWindowsBinDirSupported(binDir);
  const plan = runWindowsPathPlan(ctx, binDir, 'remove');
  if (plan.changed) verifyWindowsUserPath(ctx, binDir, false);
}

function tryWindowsPathMaintenance(ctx: OmpCommandContext, maintenance: 'add' | 'remove'): OmpCommandError | null {
  try {
    if (maintenance === 'add') ensureWindowsUserPath(ctx);
    else removeWindowsUserPath(ctx);
    return null;
  } catch (error) {
    if (error instanceof OmpCommandError) return error;
    return new OmpCommandError(
      'windows-path-write-failed',
      error instanceof Error ? error.message : String(error),
    );
  }
}

export async function getOmpCommandState(ctx: OmpCommandContext): Promise<OmpCommandState> {
  const runtimeVersion = ctx.runtime.version;
  const launcher = readLauncherState(ctx);
  if (launcher.kind === 'foreign') {
    return {
      state: 'foreign-file',
      launcherPath: launcher.launcherPath,
      binDir: resolveBinDir(ctx),
      runtimeVersion,
    };
  }
  if (launcher.kind === 'ours') {
    const other = findOtherOmp(ctx, { excludePath: launcher.launcherPath });
    if (other) {
      return {
        state: 'other-omp',
        launcherPath: launcher.launcherPath,
        binDir: resolveBinDir(ctx),
        otherOmpPath: other,
        installedVersion: launcher.marker.version,
        runtimeVersion,
      };
    }
    let reference: { bunPath: string; cliEntry: string } | null = null;
    try {
      reference = resolveRuntimeBinAndCli(ctx);
    } catch {
      reference = null;
    }
    const outdated = compareVersions(launcher.marker.version, runtimeVersion) < 0
      || launcher.marker.runtime !== ctx.runtime.id
      || launcher.marker.template < TEMPLATE_GENERATION
      || reference === null
      || !isExecutableFile(reference.bunPath)
      || !isExecutableFile(reference.cliEntry);
    if (outdated) {
      return {
        state: 'outdated',
        launcherPath: launcher.launcherPath,
        binDir: resolveBinDir(ctx),
        installedVersion: launcher.marker.version,
        runtimeVersion,
      };
    }
    if (!binDirOnPath(ctx)) {
      return {
        state: 'path-missing',
        launcherPath: launcher.launcherPath,
        binDir: resolveBinDir(ctx),
        pathHint: pathHintFor(ctx),
        installedVersion: launcher.marker.version,
        runtimeVersion,
      };
    }
    return {
      state: 'installed',
      launcherPath: launcher.launcherPath,
      binDir: resolveBinDir(ctx),
      installedVersion: launcher.marker.version,
      runtimeVersion,
    };
  }
  const other = findOtherOmp(ctx);
  if (other) {
    return {
      state: 'other-omp',
      launcherPath: launcher.launcherPath,
      binDir: resolveBinDir(ctx),
      otherOmpPath: other,
      runtimeVersion,
    };
  }
  return {
    state: 'absent',
    launcherPath: launcher.launcherPath,
    binDir: resolveBinDir(ctx),
    runtimeVersion,
  };
}

function writeManagerManifest(ctx: OmpCommandContext): void {
  const root = resolveManagerRoot(ctx);
  fs.mkdirSync(root, { recursive: true });
  const manifestPath = path.join(root, 'manager.json');
  const temporary = `${manifestPath}.tmp-${process.pid}`;
  fs.writeFileSync(temporary, `${JSON.stringify({ manager: 'ohpichamber', name: 'OhPiChamber' })}\n`, { mode: 0o644 });
  fs.renameSync(temporary, manifestPath);
}

export async function installOmpCommand(ctx: OmpCommandContext): Promise<OmpCommandState> {
  const launcher = readLauncherState(ctx);
  if (launcher.kind === 'foreign') {
    throw new OmpCommandError(
      'foreign-file',
      `Refusing to overwrite ${launcher.launcherPath}: it exists and was not written by OhPiChamber.`,
    );
  }
  const content = renderLauncher(ctx);
  writeManagerManifest(ctx);
  const managedPath = resolveManagedLauncherPath(ctx);
  writeLauncherAtomic(managedPath, content);
  fs.mkdirSync(path.dirname(launcher.launcherPath), { recursive: true });
  fs.rmSync(launcher.launcherPath, { force: true });
  if (isWindows(ctx.platform)) {
    writeLauncherAtomic(launcher.launcherPath, content);
  } else {
    fs.symlinkSync(managedPath, launcher.launcherPath);
  }
  clearRemovedFlag(ctx);
  const pathMaintenanceError = isWindows(ctx.platform)
    ? tryWindowsPathMaintenance(ctx, 'add')
    : null;
  const state = await getOmpCommandState(ctx);
  if (pathMaintenanceError && state.state === 'path-missing') {
    state.pathHint = withWindowsPathMaintenanceNote(state.pathHint, pathMaintenanceError);
  }
  return state;
}

export async function removeOmpCommand(ctx: OmpCommandContext): Promise<OmpCommandState> {
  const launcher = readLauncherState(ctx);
  if (launcher.kind === 'ours') {
    fs.rmSync(launcher.launcherPath, { force: true });
    const managedPath = resolveManagedLauncherPath(ctx);
    if (parseLauncherMarker(readLauncherHeader(managedPath))) {
      fs.rmSync(managedPath, { force: true });
    }
    if (isWindows(ctx.platform)) {
      tryWindowsPathMaintenance(ctx, 'remove');
    }
  }
  writeRemovedFlag(ctx);
  return getOmpCommandState(ctx);
}

export async function ensureOmpCommand(ctx: OmpCommandContext): Promise<OmpCommandState> {
  const state = await getOmpCommandState(ctx);
  if (state.state === 'installed' || state.state === 'path-missing') return state;
  if (state.state === 'foreign-file') return state;
  if (state.state === 'outdated') {
    return installOmpCommand(ctx);
  }
  if (state.state === 'other-omp') return state;
  if (removedFlagPresent(ctx)) return state;
  return installOmpCommand(ctx);
}
