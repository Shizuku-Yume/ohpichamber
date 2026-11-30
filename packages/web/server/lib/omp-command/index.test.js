import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  getOmpCommandState,
  installOmpCommand,
  removeOmpCommand,
  ensureOmpCommand,
  ensureWindowsUserPath,
  removeWindowsUserPath,
  resolveLauncherPath,
  resolveBinDir,
  resolveRemovedFlagPath,
  resolveRuntimeCopyDir,
  resolveManagedLauncherPath,
  parseLauncherMarker,
  renderLauncher,
  LAUNCHER_MARKER_PREFIX,
} from './index.js';

const isPosix = process.platform !== 'win32';

const RUNTIME_VERSION = '19.2.1';
const RUNTIME_ID = 'openchamber-test-runtime';

const makeRuntime = (root) => {
  const binDir = path.join(root, 'runtime', 'bin');
  fs.mkdirSync(binDir, { recursive: true });
  const bunPath = path.join(binDir, 'bun');
  fs.writeFileSync(bunPath, '#!/bin/sh\nexit 0\n');
  fs.chmodSync(bunPath, 0o755);
  const cliDir = path.join(root, 'runtime', 'cli');
  fs.mkdirSync(cliDir, { recursive: true });
  const cliEntry = path.join(cliDir, 'cli.js');
  fs.writeFileSync(cliEntry, '// fake omp cli\n');
  // The fake runtime acts as a stable install-tree location (npm package,
  // Docker image), so rendering may reference it without a user-data copy.
  return { bunPath, cliEntry, version: RUNTIME_VERSION, id: RUNTIME_ID, stable: true };
};

// Builds a context whose PATH is a single empty temp directory and whose HOME
// is a temp directory. Everything the module touches stays inside `root`.
const makeCtx = (root, overrides = {}) => {
  const homeDir = path.join(root, 'home');
  fs.mkdirSync(homeDir, { recursive: true });
  const pathBin = path.join(root, 'pathbin');
  fs.mkdirSync(pathBin, { recursive: true });
  return {
    platform: process.platform,
    env: { PATH: pathBin, HOME: homeDir, OPENCHAMBER_DATA_DIR: path.join(root, 'data') },
    homeDir,
    runtime: makeRuntime(root),
    pathBin,
    ...overrides,
  };
};

const writeExecutable = (file, content) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  fs.chmodSync(file, 0o755);
  return file;
};

// Completes the runtime copy the way the Electron materializer leaves it:
// the payload, then the .copy-complete marker as the last write.
const completeRuntimeCopy = (ctx) => {
  const copyDir = resolveRuntimeCopyDir(ctx);
  fs.mkdirSync(copyDir, { recursive: true });
  const copiedBun = path.join(copyDir, ctx.platform === 'win32' ? 'bun.exe' : 'bun');
  writeExecutable(copiedBun, '#!/bin/sh\nexit 0\n');
  const copiedCli = path.join(copyDir, 'dist', 'cli.js');
  fs.mkdirSync(path.dirname(copiedCli), { recursive: true });
  fs.writeFileSync(copiedCli, '// copied cli\n');
  fs.writeFileSync(path.join(copyDir, '.copy-complete'), 'complete\n');
  return { copyDir, copiedBun, copiedCli };
};

describe('getOmpCommandState', () => {
  let root;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-omp-state-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('reports absent when nothing exists and no other omp is on PATH', async () => {
    const ctx = makeCtx(root);
    const state = await getOmpCommandState(ctx);
    expect(state.state).toBe('absent');
    expect(state.binDir).toBe(resolveBinDir(ctx));
    expect(state.launcherPath).toBe(resolveLauncherPath(ctx));
    expect(state.runtimeVersion).toBe(RUNTIME_VERSION);
    expect(state.otherOmpPath).toBeUndefined();
    expect(state.installedVersion).toBeUndefined();
  });

  it('reports other-omp with its path when another omp is on PATH', async () => {
    const ctx = makeCtx(root);
    const other = writeExecutable(path.join(ctx.pathBin, 'omp'), '#!/bin/sh\necho other\n');
    const state = await getOmpCommandState(ctx);
    expect(state.state).toBe('other-omp');
    expect(state.otherOmpPath).toBe(other);
  });

  it('reports installed once install wrote the launcher and the bin dir is on PATH', async () => {
    const ctx = makeCtx(root);
    ctx.env.PATH = `${resolveBinDir(ctx)}${path.delimiter}${ctx.pathBin}`;
    await installOmpCommand(ctx);
    expect(fs.existsSync(resolveLauncherPath(ctx))).toBe(true);
    const state = await getOmpCommandState(ctx);
    expect(state.state).toBe('installed');
    expect(state.installedVersion).toBe(RUNTIME_VERSION);
  });

  it('reports path-missing with a hint when installed but the bin dir is not on PATH', async () => {
    const ctx = makeCtx(root);
    await installOmpCommand(ctx);
    const state = await getOmpCommandState(ctx);
    expect(state.state).toBe('path-missing');
    expect(state.pathHint).toBeTruthy();
    expect(state.pathHint).toContain(resolveBinDir(ctx));
  });

  it('reports foreign-file for a file at the launcher path the module did not write', async () => {
    const ctx = makeCtx(root);
    writeExecutable(resolveLauncherPath(ctx), '#!/bin/sh\necho user-written\n');
    const state = await getOmpCommandState(ctx);
    expect(state.state).toBe('foreign-file');
  });

  it('reports outdated when the marker carries an older runtime version', async () => {
    const ctx = makeCtx(root);
    ctx.env.PATH = `${resolveBinDir(ctx)}${path.delimiter}${ctx.pathBin}`;
    await installOmpCommand(ctx);
    const aged = fs.readFileSync(resolveLauncherPath(ctx), 'utf8').replaceAll(RUNTIME_VERSION, '18.0.0');
    fs.writeFileSync(resolveLauncherPath(ctx), aged);
    fs.chmodSync(resolveLauncherPath(ctx), 0o755);
    const state = await getOmpCommandState(ctx);
    expect(state.state).toBe('outdated');
    expect(state.installedVersion).toBe('18.0.0');
    expect(state.runtimeVersion).toBe(RUNTIME_VERSION);
  });

  it('reports outdated when the marker names a different runtime id at the same version', async () => {
    const ctx = makeCtx(root);
    ctx.env.PATH = `${resolveBinDir(ctx)}${path.delimiter}${ctx.pathBin}`;
    await installOmpCommand(ctx);
    const aged = fs.readFileSync(resolveLauncherPath(ctx), 'utf8').replaceAll(RUNTIME_ID, 'older-runtime-id');
    fs.writeFileSync(resolveLauncherPath(ctx), aged);
    fs.chmodSync(resolveLauncherPath(ctx), 0o755);
    const state = await getOmpCommandState(ctx);
    expect(state.state).toBe('outdated');
  });

  it('reports outdated when the marker carries an older template generation', async () => {
    const ctx = makeCtx(root);
    ctx.env.PATH = `${resolveBinDir(ctx)}${path.delimiter}${ctx.pathBin}`;
    await installOmpCommand(ctx);
    const aged = fs.readFileSync(resolveLauncherPath(ctx), 'utf8').replace('template=3', 'template=1');
    fs.writeFileSync(resolveLauncherPath(ctx), aged);
    fs.chmodSync(resolveLauncherPath(ctx), 0o755);
    const state = await getOmpCommandState(ctx);
    expect(state.state).toBe('outdated');
  });

  it('reports outdated when the referenced bun binary no longer exists', async () => {
    const ctx = makeCtx(root);
    ctx.env.PATH = `${resolveBinDir(ctx)}${path.delimiter}${ctx.pathBin}`;
    await installOmpCommand(ctx);
    expect((await getOmpCommandState(ctx)).state).toBe('installed');
    fs.rmSync(ctx.runtime.bunPath, { force: true });
    const state = await getOmpCommandState(ctx);
    expect(state.state).toBe('outdated');
  });

  it('reports outdated when the runtime copy loses its completion marker', async () => {
    const ctx = makeCtx(root, { runtime: { ...makeRuntime(root), stable: false } });
    ctx.env.PATH = `${resolveBinDir(ctx)}${path.delimiter}${ctx.pathBin}`;
    const { copyDir } = completeRuntimeCopy(ctx);
    await installOmpCommand(ctx);
    expect((await getOmpCommandState(ctx)).state).toBe('installed');
    fs.rmSync(path.join(copyDir, '.copy-complete'), { force: true });
    const state = await getOmpCommandState(ctx);
    expect(state.state).toBe('outdated');
  });

  it('a foreign omp appearing later in an earlier PATH directory defers the state to other-omp', async () => {
    const ctx = makeCtx(root);
    ctx.env.PATH = `${resolveBinDir(ctx)}${path.delimiter}${ctx.pathBin}`;
    await installOmpCommand(ctx);
    expect((await getOmpCommandState(ctx)).state).toBe('installed');

    const earlierBin = path.join(root, 'earlierbin');
    const other = writeExecutable(path.join(earlierBin, 'omp'), '#!/bin/sh\necho newer\n');
    ctx.env.PATH = `${earlierBin}${path.delimiter}${ctx.env.PATH}`;
    const state = await getOmpCommandState(ctx);
    expect(state.state).toBe('other-omp');
    expect(state.otherOmpPath).toBe(other);
  });
});

describe('installOmpCommand / removeOmpCommand marker ownership', () => {
  let root;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-omp-marker-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('the written launcher carries the launcher marker with runtime id, version and template generation', async () => {
    const ctx = makeCtx(root);
    await installOmpCommand(ctx);
    const content = fs.readFileSync(resolveManagedLauncherPath(ctx), 'utf8');
    expect(content).toContain(LAUNCHER_MARKER_PREFIX);
    expect(content).toContain(`runtime=${RUNTIME_ID}`);
    expect(content).toContain(`version=${RUNTIME_VERSION}`);
    expect(content).toContain('template=3');
  });

  it('install refuses to overwrite a foreign file and leaves its bytes intact', async () => {
    const ctx = makeCtx(root);
    const foreign = '#!/bin/sh\necho user-written\n';
    writeExecutable(resolveLauncherPath(ctx), foreign);
    await expect(installOmpCommand(ctx)).rejects.toMatchObject({ code: 'foreign-file' });
    expect(fs.readFileSync(resolveLauncherPath(ctx), 'utf8')).toBe(foreign);
  });

  it('remove deletes a launcher this module wrote', async () => {
    const ctx = makeCtx(root);
    await installOmpCommand(ctx);
    expect(fs.existsSync(resolveLauncherPath(ctx))).toBe(true);
    await removeOmpCommand(ctx);
    expect(fs.existsSync(resolveLauncherPath(ctx))).toBe(false);
  });

  it('remove never deletes a foreign file', async () => {
    const ctx = makeCtx(root);
    const foreign = '#!/bin/sh\necho user-written\n';
    writeExecutable(resolveLauncherPath(ctx), foreign);
    await removeOmpCommand(ctx);
    expect(fs.readFileSync(resolveLauncherPath(ctx), 'utf8')).toBe(foreign);
  });

  it.runIf(isPosix)('a symlink at the launcher path resolving outside the manager root is foreign, never rewritten or deleted', async () => {
    const ctx = makeCtx(root);
    // Plant a copy of a real marked launcher outside the manager root and
    // point the PATH entry at it through a symlink: the marker bytes are
    // genuine, but the target is not ours to touch.
    await installOmpCommand(ctx);
    const outsideRoot = path.join(root, 'outside');
    fs.mkdirSync(outsideRoot, { recursive: true });
    const outsideFile = path.join(outsideRoot, 'omp');
    fs.copyFileSync(resolveManagedLauncherPath(ctx), outsideFile);
    fs.chmodSync(outsideFile, 0o755);
    fs.rmSync(resolveLauncherPath(ctx), { force: true });
    fs.rmSync(resolveManagedLauncherPath(ctx), { force: true });
    fs.symlinkSync(outsideFile, resolveLauncherPath(ctx));

    const state = await getOmpCommandState(ctx);
    expect(state.state).toBe('foreign-file');
    await expect(installOmpCommand(ctx)).rejects.toMatchObject({ code: 'foreign-file' });
    const before = fs.readFileSync(outsideFile, 'utf8');
    await removeOmpCommand(ctx);
    expect(fs.readFileSync(outsideFile, 'utf8')).toBe(before);
    expect(fs.existsSync(outsideFile)).toBe(true);
  });

  it.runIf(isPosix)('a symlink resolving inside the manager root keeps its ownership', async () => {
    const ctx = makeCtx(root);
    await installOmpCommand(ctx);
    // The POSIX install already is this shape: ~/.local/bin/omp is a symlink
    // into <manager root>/bin/omp, so a correct resolution must stay "ours".
    const state = await getOmpCommandState(ctx);
    expect(['installed', 'path-missing']).toContain(state.state);
  });
});

describe('runtime copy resolution', () => {
  let root;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-omp-copy-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('points at the stable runtime when no runtime copy exists', () => {
    const ctx = makeCtx(root);
    const rendered = renderLauncher(ctx);
    expect(rendered).toContain(ctx.runtime.bunPath);
    expect(rendered).toContain(ctx.runtime.cliEntry);
  });

  it('points at the runtime copy under the data directory when the copy is complete', () => {
    const ctx = makeCtx(root);
    const { copiedBun, copiedCli } = completeRuntimeCopy(ctx);
    const rendered = renderLauncher(ctx);
    expect(rendered).toContain(copiedBun);
    expect(rendered).toContain(copiedCli);
    expect(rendered).not.toContain(ctx.runtime.cliEntry);
  });

  it('fails with runtime-copy-not-ready when the copy is incomplete and the runtime is not stable', async () => {
    const ctx = makeCtx(root, { runtime: { ...makeRuntime(root), stable: false } });
    await expect(installOmpCommand(ctx)).rejects.toMatchObject({ code: 'runtime-copy-not-ready' });
    expect(fs.existsSync(resolveLauncherPath(ctx))).toBe(false);
  });

  it('fails with runtime-copy-not-ready when the copy exists but misses the completion marker', async () => {
    const ctx = makeCtx(root, { runtime: { ...makeRuntime(root), stable: false } });
    const copyDir = resolveRuntimeCopyDir(ctx);
    fs.mkdirSync(copyDir, { recursive: true });
    writeExecutable(path.join(copyDir, 'bun'), '#!/bin/sh\nexit 0\n');
    fs.mkdirSync(path.join(copyDir, 'dist'), { recursive: true });
    fs.writeFileSync(path.join(copyDir, 'dist', 'cli.js'), '// copied cli\n');
    await expect(installOmpCommand(ctx)).rejects.toMatchObject({ code: 'runtime-copy-not-ready' });
  });

  it('a launcher pinned to a vanished unstable runtime is rewritten once the copy is complete', async () => {
    const unstableRuntime = { ...makeRuntime(root), stable: false };
    const ctx = makeCtx(root, { runtime: unstableRuntime });
    ctx.env.PATH = `${resolveBinDir(ctx)}${path.delimiter}${ctx.pathBin}`;
    completeRuntimeCopy(ctx);
    await installOmpCommand(ctx);
    expect((await getOmpCommandState(ctx)).state).toBe('installed');

    // The copy is pruned (or the materialization is wiped) underneath the
    // installed launcher: the next state read must demand a rewrite instead
    // of trusting the marker versions alone.
    fs.rmSync(resolveRuntimeCopyDir(ctx), { recursive: true, force: true });
    expect((await getOmpCommandState(ctx)).state).toBe('outdated');

    // install/ensure must refuse to render into the unstable packaged paths
    // while the copy is missing.
    await expect(installOmpCommand(ctx)).rejects.toMatchObject({ code: 'runtime-copy-not-ready' });

    // Once the copy lands again, ensure rewrites the launcher back to live.
    completeRuntimeCopy(ctx);
    const outcome = await ensureOmpCommand(ctx);
    expect(['installed', 'path-missing']).toContain(outcome.state);
  });
});

describe('ensureOmpCommand', () => {
  let root;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-omp-ensure-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('does not install when another omp is already on PATH', async () => {
    const ctx = makeCtx(root);
    writeExecutable(path.join(ctx.pathBin, 'omp'), '#!/bin/sh\necho other\n');
    const outcome = await ensureOmpCommand(ctx);
    expect(outcome.state).toBe('other-omp');
    expect(fs.existsSync(resolveLauncherPath(ctx))).toBe(false);
  });

  it('installs when nothing provides omp', async () => {
    const ctx = makeCtx(root);
    const outcome = await ensureOmpCommand(ctx);
    expect(['installed', 'path-missing']).toContain(outcome.state);
    expect(fs.existsSync(resolveLauncherPath(ctx))).toBe(true);
  });

  it('leaves a foreign file untouched', async () => {
    const ctx = makeCtx(root);
    const foreign = '#!/bin/sh\necho user-written\n';
    writeExecutable(resolveLauncherPath(ctx), foreign);
    const outcome = await ensureOmpCommand(ctx);
    expect(outcome.state).toBe('foreign-file');
    expect(fs.readFileSync(resolveLauncherPath(ctx), 'utf8')).toBe(foreign);
  });

  it('does not rewrite the launcher when the installed marker matches the runtime', async () => {
    const ctx = makeCtx(root);
    await installOmpCommand(ctx);
    const before = fs.readFileSync(resolveManagedLauncherPath(ctx), 'utf8');
    const beforeMtime = fs.statSync(resolveManagedLauncherPath(ctx)).mtimeMs;
    const outcome = await ensureOmpCommand(ctx);
    expect(['installed', 'path-missing']).toContain(outcome.state);
    expect(fs.readFileSync(resolveManagedLauncherPath(ctx), 'utf8')).toBe(before);
    expect(fs.statSync(resolveManagedLauncherPath(ctx)).mtimeMs).toBe(beforeMtime);
  });

  it('rewrites the launcher when the marker carries an older runtime version', async () => {
    const ctx = makeCtx(root);
    await installOmpCommand(ctx);
    const aged = fs.readFileSync(resolveLauncherPath(ctx), 'utf8').replaceAll(RUNTIME_VERSION, '18.0.0');
    fs.writeFileSync(resolveLauncherPath(ctx), aged);
    fs.chmodSync(resolveLauncherPath(ctx), 0o755);

    const outcome = await ensureOmpCommand(ctx);
    expect(['installed', 'path-missing']).toContain(outcome.state);
    const after = fs.readFileSync(resolveManagedLauncherPath(ctx), 'utf8');
    expect(after).toContain(`version=${RUNTIME_VERSION}`);
    expect(after).not.toContain('18.0.0');
  });

  it('does not reinstall after the user removed the launcher until install is explicit', async () => {
    const ctx = makeCtx(root);
    await installOmpCommand(ctx);
    await removeOmpCommand(ctx);
    expect(fs.existsSync(resolveLauncherPath(ctx))).toBe(false);
    expect(fs.existsSync(resolveRemovedFlagPath(ctx))).toBe(true);

    const outcome = await ensureOmpCommand(ctx);
    expect(outcome.state).toBe('absent');
    expect(fs.existsSync(resolveLauncherPath(ctx))).toBe(false);

    // An explicit install clears the user-removed flag and writes the launcher again.
    await installOmpCommand(ctx);
    expect(fs.existsSync(resolveLauncherPath(ctx))).toBe(true);
    expect(fs.existsSync(resolveRemovedFlagPath(ctx))).toBe(false);
  });
});

describe('parseLauncherMarker', () => {
  it('parses the POSIX comment marker and the Windows rem marker with the template generation', () => {
    const line = `${LAUNCHER_MARKER_PREFIX} runtime=abc version=1.2.3 template=2`;
    expect(parseLauncherMarker([`# ${line}`])).toEqual({ runtime: 'abc', version: '1.2.3', template: 2 });
    expect(parseLauncherMarker([`rem ${line}`])).toEqual({ runtime: 'abc', version: '1.2.3', template: 2 });
  });

  it('reads generation 1 for a marker without the template token', () => {
    const line = `${LAUNCHER_MARKER_PREFIX} runtime=abc version=1.2.3`;
    expect(parseLauncherMarker([`# ${line}`])).toEqual({ runtime: 'abc', version: '1.2.3', template: 1 });
  });

  it('returns null for a file without the marker', () => {
    expect(parseLauncherMarker(['#!/bin/sh', 'echo hi'])).toBeNull();
    expect(parseLauncherMarker(null)).toBeNull();
    expect(parseLauncherMarker([])).toBeNull();
  });
});

describe('Windows user PATH management with a recording runner', () => {
  let root;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-omp-winpath-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  // A recording fake of the registry mutation scripts: the fake mirrors the
  // real PowerShell contract -- the prologue reads the raw value, the mutation
  // branch writes through the registry API ($key.SetValue) preserving the
  // value kind, and the machine-readable answer is `unchanged` /
  // `write <count>` / `present` / `absent`. The bin directory arrives through
  // the OHPICHAMBER_OMP_BIN_DIR environment variable, never inside argv or
  // the script text. No module mocking: the runner is injected through
  // ctx.runWindowsCommand.
  const makeWindowsRig = (initialEntries) => {
    const state = { userPath: initialEntries.join(';'), writes: 0 };
    const calls = [];
    const splitKept = (binDir) => {
      const keyOf = (entry) => entry.replace(/[\\/]+$/, '').toLowerCase();
      const binKey = keyOf(binDir);
      const entries = state.userPath.length === 0 ? [] : state.userPath.split(';').filter((entry) => entry.trim().length > 0);
      const present = entries.some((entry) => keyOf(entry) === binKey);
      const kept = entries.filter((entry) => keyOf(entry) !== binKey);
      return { present, kept };
    };
    const runner = (command, args, options = {}) => {
      calls.push({ command, args: [...args], env: options.env });
      const scriptIndex = args.indexOf('-Command');
      const script = scriptIndex >= 0 ? args[scriptIndex + 1] : '';
      if (!script.includes('DoNotExpandEnvironmentNames')) {
        return { status: 1, stdout: '', stderr: 'unexpected script' };
      }
      const binDir = options.env?.OHPICHAMBER_OMP_BIN_DIR ?? '';
      const { present, kept } = splitKept(binDir);
      if (!script.includes('$final')) {
        // verification read: no mutation, reports presence only
        return { status: 0, stdout: present ? 'present' : 'absent', stderr: '' };
      }
      const isAdd = script.includes('$final = @($kept) + $bin');
      if (isAdd) {
        if (present) return { status: 0, stdout: 'unchanged', stderr: '' };
        const final = [...kept, binDir];
        state.userPath = final.join(';');
        state.writes += 1;
        return { status: 0, stdout: `write ${final.length}`, stderr: '' };
      }
      if (!present) return { status: 0, stdout: 'unchanged', stderr: '' };
      state.userPath = kept.join(';');
      state.writes += 1;
      return { status: 0, stdout: `write ${kept.length}`, stderr: '' };
    };
    return { state, calls, runner };
  };

  const makeWinCtx = (rig, overrides = {}) => {
    const homeDir = path.join(root, 'home');
    fs.mkdirSync(homeDir, { recursive: true });
    const localAppData = path.join(root, 'localappdata');
    return {
      platform: 'win32',
      env: { PATH: '', LOCALAPPDATA: localAppData, OPENCHAMBER_DATA_DIR: path.join(root, 'data') },
      homeDir,
      runtime: { bunPath: 'C:\\runtime\\bun.exe', cliEntry: 'C:\\runtime\\cli.js', version: RUNTIME_VERSION, id: RUNTIME_ID },
      runWindowsCommand: rig.runner,
      ...overrides,
    };
  };

  it('adds the bin directory to the user Path once, preserving existing entries verbatim', () => {
    const rig = makeWindowsRig(['C:\\Users\\x\\scoop\\shims', '%USERPROFILE%\\tools']);
    const ctx = makeWinCtx(rig);
    const binDir = resolveBinDir(ctx);
    ensureWindowsUserPath(ctx);
    const entries = rig.state.userPath.split(';');
    expect(entries[0]).toBe('C:\\Users\\x\\scoop\\shims');
    expect(entries[1]).toBe('%USERPROFILE%\\tools');
    expect(entries[entries.length - 1]).toBe(binDir);
    expect(entries.filter((entry) => entry === binDir)).toHaveLength(1);
    // One mutation script plus one verification readback; the bin dir travels
    // in the process environment, never inside argv or the script text, so a
    // spaced or metacharacter-heavy directory cannot inject PowerShell syntax.
    expect(rig.calls).toHaveLength(2);
    for (const call of rig.calls) {
      expect(call.env?.OHPICHAMBER_OMP_BIN_DIR).toBe(binDir);
      const scriptIndex = call.args.indexOf('-Command');
      expect(call.args[scriptIndex + 1]).not.toContain(binDir);
      expect(call.args).not.toContain(binDir);
      // No trailing arguments after the script: with -Command, PowerShell
      // concatenates every following argument into the command text.
      expect(call.args[scriptIndex + 2]).toBeUndefined();
    }
  });

  it('the scripts are fixed constants: only the mutation branch differs, nothing is interpolated', () => {
    const rig = makeWindowsRig([]);
    const ctx = makeWinCtx(rig);
    ensureWindowsUserPath(ctx);
    const scripts = rig.calls.map((call) => call.args[call.args.indexOf('-Command') + 1]);
    expect(scripts).toHaveLength(2);
    // The mutation script and the verification read share one prologue.
    const mutation = scripts.find((text) => text.includes('$final'));
    const verification = scripts.find((text) => !text.includes('$final'));
    expect(mutation).toBeDefined();
    expect(verification).toBeDefined();
    const prologueEnd = mutation.indexOf('if ($present)');
    expect(prologueEnd).toBeGreaterThan(0);
    expect(verification.startsWith(mutation.slice(0, prologueEnd))).toBe(true);
    // A second run re-renders the identical bytes: nothing in the script
    // depends on the directory or the machine. The second pass mutates
    // nothing (the entry is already present), so no verification readback
    // follows it.
    ensureWindowsUserPath(ctx);
    const rerun = rig.calls.slice(2).map((call) => call.args[call.args.indexOf('-Command') + 1]);
    expect(rerun).toEqual([mutation]);
  });

  it('the mutation writes through the registry API preserving the value kind, never [Environment]::SetEnvironmentVariable', () => {
    const rig = makeWindowsRig([]);
    const ctx = makeWinCtx(rig);
    ensureWindowsUserPath(ctx);
    const scripts = rig.calls.map((call) => call.args[call.args.indexOf('-Command') + 1]);
    const mutation = scripts.find((text) => text.includes('$final'));
    // REG_EXPAND_SZ survives only because the write reuses the kind read from
    // the existing value; the flattening .NET setter never appears.
    expect(mutation).toContain('GetValueKind');
    expect(mutation).toContain('$key.SetValue("Path", $joined, $kind)');
    expect(mutation).not.toContain('SetEnvironmentVariable');
    expect(mutation).toContain('DoNotExpandEnvironmentNames');
    // New terminals only pick the value up through WM_SETTINGCHANGE.
    expect(mutation).toContain('SendMessageTimeout');
  });

  it('a spaced and hostile bin directory rides the environment untouched and reaches the Path verbatim', () => {
    const rig = makeWindowsRig([]);
    const hostileLocalAppData = 'C:\\Users\\John Smith\\a&b$(x)\\AppData\\Local';
    const ctx = makeWinCtx(rig, {
      env: { PATH: '', LOCALAPPDATA: hostileLocalAppData, OPENCHAMBER_DATA_DIR: path.join(root, 'data') },
    });
    const binDir = resolveBinDir(ctx);
    expect(binDir).toContain('John Smith');
    expect(binDir).toContain('a&b$(x)');
    ensureWindowsUserPath(ctx);
    // The exact bytes landed in the user Path: no quoting, no escaping loss,
    // no PowerShell evaluation of the $(x) subexpression or the & operator.
    expect(rig.state.userPath.split(';')).toContain(binDir);
    for (const call of rig.calls) {
      expect(call.env?.OHPICHAMBER_OMP_BIN_DIR).toBe(binDir);
      const script = call.args[call.args.indexOf('-Command') + 1];
      expect(script).not.toContain('John Smith');
      expect(script).not.toContain('a&b');
      expect(call.args).not.toContain(binDir);
    }
  });

  it('is idempotent: a second run writes nothing', () => {
    const rig = makeWindowsRig([]);
    const ctx = makeWinCtx(rig);
    ensureWindowsUserPath(ctx);
    expect(rig.state.writes).toBe(1);
    ensureWindowsUserPath(ctx);
    // The registry write count never moves: the second run's mutation script
    // sees the entry present and answers `unchanged` without writing.
    expect(rig.state.writes).toBe(1);
  });

  it('does not duplicate an entry that differs only by case or trailing backslash', () => {
    const rig = makeWindowsRig([]);
    const ctx = makeWinCtx(rig);
    const binDir = resolveBinDir(ctx);
    rig.state.userPath = `${binDir.toUpperCase()}\\`;
    ensureWindowsUserPath(ctx);
    expect(rig.state.userPath).toBe(`${binDir.toUpperCase()}\\`);
  });

  it('remove undoes only our entry and never touches the others', () => {
    const rig = makeWindowsRig([]);
    const ctx = makeWinCtx(rig);
    const binDir = resolveBinDir(ctx);
    rig.state.userPath = ['C:\\other\\bin', binDir, 'D:\\more'].join(';');
    removeWindowsUserPath(ctx);
    expect(rig.state.userPath).toBe('C:\\other\\bin;D:\\more');
    // A second remove is a no-op write of the same value, entries intact.
    removeWindowsUserPath(ctx);
    expect(rig.state.userPath).toBe('C:\\other\\bin;D:\\more');
  });

  it('install on Windows adds the bin dir to the user Path and the same process reports installed from the registry', async () => {
    const rig = makeWindowsRig([]);
    // The win32 launcher references bun.exe inside the runtime copy; complete
    // the copy the way the materializer leaves it so the rendered paths exist.
    const ctx = makeWinCtx(rig);
    completeRuntimeCopy(ctx);
    await installOmpCommand(ctx);
    const binDir = resolveBinDir(ctx);
    expect(rig.state.userPath.split(';')).toContain(binDir);
    // The installing process predates the registry write, so its own env.PATH
    // never carries the bin dir (ctx.env.PATH stays empty here, exactly what
    // the process actually sees). The registry is the authority the install
    // maintains, so the state must read installed through the probe rather
    // than stay path-missing until restart.
    expect(ctx.env.PATH).toBe('');
    const state = await getOmpCommandState(ctx);
    expect(state.state).toBe('installed');
  });

  it('a broken registry probe never masquerades as installed and never blocks the POSIX-style PATH answer', async () => {
    const rig = makeWindowsRig([]);
    const brokenRunner = (command, args, options) => {
      const scriptIndex = args.indexOf('-Command');
      const script = scriptIndex >= 0 ? args[scriptIndex + 1] : '';
      if (!script.includes('$final')) {
        return { status: 1, stdout: '', stderr: 'registry unavailable' };
      }
      return rig.runner(command, args, options);
    };
    const ctx = makeWinCtx({ runner: brokenRunner });
    completeRuntimeCopy(ctx);
    await installOmpCommand(ctx);
    // env.PATH does not carry the bin dir and the probe fails: the honest
    // answer is path-missing, not installed.
    const state = await getOmpCommandState(ctx);
    expect(state.state).toBe('path-missing');
    // When env.PATH genuinely carries the bin dir (a terminal opened after
    // the write), the env answer alone decides and the broken probe is never
    // needed.
    ctx.env.PATH = resolveBinDir(ctx);
    const repathed = await getOmpCommandState(ctx);
    expect(repathed.state).toBe('installed');
  });

  it('remove on Windows undoes the user Path entry the install added', async () => {
    const rig = makeWindowsRig([]);
    const ctx = makeWinCtx(rig);
    completeRuntimeCopy(ctx);
    await installOmpCommand(ctx);
    const binDir = resolveBinDir(ctx);
    expect(rig.state.userPath).toContain(binDir);
    await removeOmpCommand(ctx);
    expect(rig.state.userPath.split(';').filter((entry) => entry.length > 0)).not.toContain(binDir);
  });

  it('a failing PATH write never blocks the file install and the reason reaches the state hint', async () => {
    const rig = makeWindowsRig([]);
    const failingRunner = (command, args, options) => {
      const scriptIndex = args.indexOf('-Command');
      const script = scriptIndex >= 0 ? args[scriptIndex + 1] : '';
      if (script.includes('$key.SetValue')) {
        return { status: 1, stdout: '', stderr: 'access denied' };
      }
      return rig.runner(command, args, options);
    };
    const ctx = makeWinCtx({ runner: failingRunner });
    completeRuntimeCopy(ctx);
    const state = await installOmpCommand(ctx);
    expect(fs.existsSync(resolveLauncherPath(ctx))).toBe(true);
    // The write never landed, so the registry probe answers absent and the
    // state is honestly path-missing; the maintenance failure is not silent,
    // it rides the hint the Settings row already displays.
    expect(state.state).toBe('path-missing');
    expect(state.pathHint).toContain('access denied');
    expect(state.pathHint).toContain(resolveBinDir(ctx));
  });
});

describe('generated POSIX launcher execution', () => {
  let root;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-omp-exec-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  // A bun stub that records its arguments into files and exits with a
  // distinguishable code, so the tests prove what the launcher exec'ed.
  const makeRecordingRuntime = (root) => {
    const binDir = path.join(root, 'runtime', 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const recordPrefix = path.join(root, 'invocation');
    const bunPath = path.join(binDir, 'bun');
    fs.writeFileSync(bunPath, [
      '#!/bin/sh',
      `printf '%s' "$1" > "${recordPrefix}.first"`,
      `printf '%s' "$2" > "${recordPrefix}.second"`,
      'exit 42',
      '',
    ].join('\n'));
    fs.chmodSync(bunPath, 0o755);
    const cliDir = path.join(root, 'runtime', 'cli');
    fs.mkdirSync(cliDir, { recursive: true });
    const cliEntry = path.join(cliDir, 'cli.js');
    fs.writeFileSync(cliEntry, '// fake omp cli\n');
    return { bunPath, cliEntry, recordPrefix };
  };

  const launcherEnv = (ctx, extraPathDirs = []) => ({
    PATH: [resolveBinDir(ctx), ...extraPathDirs, '/usr/bin', '/bin'].join(':'),
    HOME: ctx.homeDir,
  });

  const makeExecCtx = (root) => {
    const ctx = makeCtx(root, {
      runtime: {
        bunPath: path.join(root, 'runtime', 'bin', 'bun'),
        cliEntry: path.join(root, 'runtime', 'cli', 'cli.js'),
        version: RUNTIME_VERSION,
        id: RUNTIME_ID,
        stable: true,
      },
      appUpdateMessage: 'Update OhPiChamber to update OMP.',
    });
    const runtime = makeRecordingRuntime(root);
    return { ctx, runtime };
  };

  it.runIf(isPosix)('execs the bundled bun with the cli entry first, passes arguments through and preserves the exit code', async () => {
    const { ctx, runtime } = makeExecCtx(root);
    await installOmpCommand(ctx);
    const result = spawnSync('sh', [resolveLauncherPath(ctx), '--version', '--json'], {
      encoding: 'utf8', env: launcherEnv(ctx), timeout: 10_000,
    });
    expect(result.status).toBe(42);
    expect(fs.readFileSync(`${runtime.recordPrefix}.first`, 'utf8')).toBe(runtime.cliEntry);
    expect(fs.readFileSync(`${runtime.recordPrefix}.second`, 'utf8')).toBe('--version');
  });

  it.runIf(isPosix)('execs another omp found on PATH instead of the bundled runtime', async () => {
    const { ctx, runtime } = makeExecCtx(root);
    await installOmpCommand(ctx);

    const otherBin = path.join(root, 'otherbin');
    writeExecutable(path.join(otherBin, 'omp'), '#!/bin/sh\necho deferred-to-other\n');
    const result = spawnSync('sh', [resolveLauncherPath(ctx)], {
      encoding: 'utf8', env: launcherEnv(ctx, [otherBin]), timeout: 10_000,
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('deferred-to-other');
    // The bundled runtime never ran.
    expect(fs.existsSync(`${runtime.recordPrefix}.first`)).toBe(false);
  });

  it.runIf(isPosix)('does not exec itself recursively when the launcher is the only omp on PATH', async () => {
    const { ctx, runtime } = makeExecCtx(root);
    await installOmpCommand(ctx);
    // PATH contains only our own bin dir (plus system dirs without omp): the
    // launcher must skip itself and fall through to the bundled runtime.
    const result = spawnSync('sh', [resolveLauncherPath(ctx)], {
      encoding: 'utf8', env: launcherEnv(ctx), timeout: 10_000,
    });
    expect(result.status).toBe(42);
    expect(fs.existsSync(`${runtime.recordPrefix}.first`)).toBe(true);
  });

  it.runIf(isPosix)('the bundled runtime starts without the spent defer depth of the launcher chain', async () => {
    const { ctx } = makeExecCtx(root);
    await installOmpCommand(ctx);
    // A bun stub that records whether the defer-depth variable reached it:
    // present-and-nonempty counts as leaked, unset or empty means the chain
    // bookkeeping died at the bundled exec as intended.
    const recordFile = path.join(root, 'defer-depth-seen');
    fs.writeFileSync(ctx.runtime.bunPath, [
      '#!/bin/sh',
      `if [ -n "\${OHPICHAMBER_OMP_DEFER_DEPTH:-}" ]; then printf '%s' "$OHPICHAMBER_OMP_DEFER_DEPTH" > "${recordFile}"; fi`,
      'exit 0',
      '',
    ].join('\n'));
    fs.chmodSync(ctx.runtime.bunPath, 0o755);

    // The launcher is invoked with a spent defer budget in its environment --
    // exactly what a nested `omp` run inherits when the variable leaks across
    // a bundled exec, and what a deferral hop through another launcher copy
    // exports. No other omp is on PATH, so the launcher falls through to the
    // bundled runtime in the same process, and the unset in front of the exec
    // is the only thing keeping the spent budget away from it. A nested omp
    // the runtime spawns now starts with a fresh budget instead of depth 4.
    const result = spawnSync('sh', [resolveLauncherPath(ctx), '--version'], {
      encoding: 'utf8',
      env: {
        ...launcherEnv(ctx),
        OHPICHAMBER_OMP_DEFER_DEPTH: '3',
      },
      timeout: 10_000,
    });
    expect(result.status).toBe(0);
    expect(fs.existsSync(recordFile)).toBe(false);
  });

  it.runIf(isPosix)('intercepts update and upgrade with the app-update message when no other omp is on PATH', async () => {
    const { ctx, runtime } = makeExecCtx(root);
    await installOmpCommand(ctx);
    for (const verb of ['update', 'upgrade']) {
      const result = spawnSync('sh', [resolveLauncherPath(ctx), verb], {
        encoding: 'utf8', env: launcherEnv(ctx), timeout: 10_000,
      });
      expect(result.stdout + result.stderr).toContain('Update OhPiChamber to update OMP.');
      expect(result.status).not.toBe(42);
    }
    expect(fs.existsSync(`${runtime.recordPrefix}.first`)).toBe(false);
  });

  it.runIf(isPosix)('defers update and upgrade to another omp on PATH instead of intercepting them', async () => {
    const { ctx, runtime } = makeExecCtx(root);
    await installOmpCommand(ctx);
    const otherBin = path.join(root, 'otherbin');
    writeExecutable(path.join(otherBin, 'omp'), '#!/bin/sh\necho other-update-handled\n');
    for (const verb of ['update', 'upgrade']) {
      const result = spawnSync('sh', [resolveLauncherPath(ctx), verb], {
        encoding: 'utf8', env: launcherEnv(ctx, [otherBin]), timeout: 10_000,
      });
      expect(result.stdout + result.stderr).toContain('other-update-handled');
      expect(result.stdout + result.stderr).not.toContain('Update OhPiChamber to update OMP.');
    }
    expect(fs.existsSync(`${runtime.recordPrefix}.first`)).toBe(false);
  });

  it.runIf(isPosix)('two copies of the launcher on PATH terminate through the depth guard instead of looping forever', async () => {
    const { ctx } = makeExecCtx(root);
    await installOmpCommand(ctx);
    // Plant a second copy of the launcher in an earlier PATH directory: the
    // two copies defer to each other by canonical path, and only the depth
    // guard keeps the chain from exec'ing back and forth forever.
    const earlierBin = path.join(root, 'earlierbin');
    fs.mkdirSync(earlierBin, { recursive: true });
    fs.copyFileSync(resolveManagedLauncherPath(ctx), path.join(earlierBin, 'omp'));
    fs.chmodSync(path.join(earlierBin, 'omp'), 0o755);

    const result = spawnSync('sh', [resolveLauncherPath(ctx), '--version'], {
      encoding: 'utf8',
      env: { PATH: [earlierBin, resolveBinDir(ctx), '/usr/bin', '/bin'].join(':'), HOME: ctx.homeDir },
      timeout: 10_000,
    });
    expect(result.status).not.toBe(null);
    expect(result.stderr).toContain('recursion limit');
  });

  it.runIf(isPosix)('a PATH entry containing a glob character is scanned literally', async () => {
    const { ctx, runtime } = makeExecCtx(root);
    await installOmpCommand(ctx);
    // The scan must treat the entry literally. Here the literal directory
    // carries no omp at all, while a directory the glob would expand to
    // carries a decoy omp: with glob expansion active the scan rewrites the
    // entry to the decoy directory and defers there; with `set -f` the
    // literal entry is scanned, yields nothing, and the launcher falls
    // through to the bundled runtime.
    const globBin = path.join(root, 'glob*bin');
    fs.mkdirSync(globBin, { recursive: true });
    const decoyBin = path.join(root, 'globXbin');
    writeExecutable(path.join(decoyBin, 'omp'), '#!/bin/sh\necho glob-expanded-decoy\n');
    const result = spawnSync('sh', [resolveLauncherPath(ctx)], {
      encoding: 'utf8',
      env: { PATH: [globBin, resolveBinDir(ctx), '/usr/bin', '/bin'].join(':'), HOME: ctx.homeDir },
      timeout: 10_000,
    });
    expect(result.status).toBe(42);
    expect(fs.existsSync(`${runtime.recordPrefix}.first`)).toBe(true);
  });

  it.runIf(isPosix)('shell-escapes hostile update messages and runtime paths so nothing injects', async () => {
    const { ctx, runtime } = makeExecCtx(root);
    const hostileMessage = 'bad`echo pwned > ' + path.join(root, 'pwned') + '`;$(echo pwned2 > ' + path.join(root, 'pwned2') + ') end\' ;echo pwned3 > ' + path.join(root, 'pwned3') + ' #';
    ctx.appUpdateMessage = hostileMessage;
    await installOmpCommand(ctx);
    const result = spawnSync('sh', [resolveLauncherPath(ctx), 'update'], {
      encoding: 'utf8', env: launcherEnv(ctx), timeout: 10_000,
    });
    expect(result.stderr).toContain('bad`echo pwned');
    expect(result.status).toBe(1);
    expect(fs.existsSync(path.join(root, 'pwned'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'pwned2'))).toBe(false);
    expect(fs.existsSync(path.join(root, 'pwned3'))).toBe(false);

    const spacedRoot = path.join(root, 'dir with spaces');
    fs.mkdirSync(spacedRoot, { recursive: true });
    const movedBun = path.join(spacedRoot, 'bun');
    fs.copyFileSync(runtime.bunPath, movedBun);
    fs.chmodSync(movedBun, 0o755);
    const movedCli = path.join(spacedRoot, 'cli.js');
    fs.writeFileSync(movedCli, '// fake\n');
    ctx.runtime = { bunPath: movedBun, cliEntry: movedCli, version: RUNTIME_VERSION, id: RUNTIME_ID, stable: true };
    await installOmpCommand(ctx);
    const run = spawnSync('sh', [resolveLauncherPath(ctx), '--version', '--json'], {
      encoding: 'utf8', env: launcherEnv(ctx), timeout: 10_000,
    });
    expect(run.status).toBe(42);
    expect(fs.readFileSync(`${runtime.recordPrefix}.first`, 'utf8')).toBe(movedCli);
    expect(fs.readFileSync(`${runtime.recordPrefix}.second`, 'utf8')).toBe('--version');
  });
});

describe('rendered Docker launcher behavior', () => {
  // The image's launcher is rendered from the same POSIX template by
  // scripts/render-docker-omp-launcher.mjs at image build time. These tests
  // render it with the real script and execute the result, proving the image
  // launcher carries the same deferral, interception and depth-guard behavior
  // as the desktop/npm one instead of a drifting copy.
  let root;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-omp-docker-'));
  });
  afterEach(() => {
    fs.rmSync(root, { recursive: true, force: true });
  });

  const renderDockerLauncher = async (targetPath) => {
    const scriptPath = path.resolve(import.meta.dirname ?? path.dirname(new URL(import.meta.url).pathname), '../../../../../scripts/render-docker-omp-launcher.mjs');
    const result = spawnSync(process.execPath, [scriptPath, targetPath], {
      encoding: 'utf8',
      env: { ...process.env, OMP_VERSION: '19.2.1' },
      timeout: 10_000,
    });
    expect(result.status).toBe(0);
    return fs.readFileSync(targetPath, 'utf8');
  };

  it.runIf(isPosix)('renders with the marker, the image paths and no leftover placeholders', async () => {
    const target = path.join(root, 'omp');
    const content = await renderDockerLauncher(target);
    expect(content).toContain('runtime=openchamber-docker-image version=19.2.1 template=3');
    expect(content).toContain('/usr/local/bin/bun');
    expect(content).toContain('@oh-my-pi/pi-coding-agent/dist/cli.js');
    expect(content).toContain('Pull or rebuild a newer image');
    expect(content).not.toMatch(/__[A-Z_]+__/);
    // Shell-valid as rendered.
    const check = spawnSync('sh', ['-n', target], { encoding: 'utf8', timeout: 10_000 });
    expect(check.status).toBe(0);
  });

  it.runIf(isPosix)('intercepts update with the image message and defers to another omp first', async () => {
    const binDir = path.join(root, 'bin');
    fs.mkdirSync(binDir, { recursive: true });
    const target = path.join(binDir, 'omp');
    await renderDockerLauncher(target);

    // No other omp: the interception answers with the image message.
    const lone = spawnSync('sh', [target, 'update'], {
      encoding: 'utf8',
      env: { PATH: [binDir, '/usr/bin', '/bin'].join(':'), HOME: root },
      timeout: 10_000,
    });
    expect(lone.stderr).toContain('Pull or rebuild a newer image');
    expect(lone.status).toBe(1);

    // Another omp on PATH owns the verb instead.
    const otherBin = path.join(root, 'otherbin');
    writeExecutable(path.join(otherBin, 'omp'), '#!/bin/sh\necho docker-defer-target\n');
    const deferred = spawnSync('sh', [target, 'update'], {
      encoding: 'utf8',
      env: { PATH: [binDir, otherBin, '/usr/bin', '/bin'].join(':'), HOME: root },
      timeout: 10_000,
    });
    expect(deferred.stdout).toContain('docker-defer-target');
  });

  it.runIf(isPosix)('two copies of the docker launcher on PATH terminate through the depth guard', async () => {
    const binA = path.join(root, 'binA');
    const binB = path.join(root, 'binB');
    fs.mkdirSync(binA, { recursive: true });
    fs.mkdirSync(binB, { recursive: true });
    await renderDockerLauncher(path.join(binA, 'omp'));
    fs.copyFileSync(path.join(binA, 'omp'), path.join(binB, 'omp'));
    fs.chmodSync(path.join(binB, 'omp'), 0o755);
    const result = spawnSync('sh', [path.join(binA, 'omp'), '--version'], {
      encoding: 'utf8',
      env: { PATH: [binA, binB, '/usr/bin', '/bin'].join(':'), HOME: root },
      timeout: 10_000,
    });
    expect(result.status).not.toBe(null);
    expect(result.stderr).toContain('recursion limit');
  });
});
