import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import yaml from 'yaml';

const workflowPath = fileURLToPath(new URL('../.github/workflows/release.yml', import.meta.url));
const workflow = yaml.parse(fs.readFileSync(workflowPath, 'utf8'));

test('CI and release workflows install the workspace-pinned Bun', () => {
  const { packageManager } = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.match(packageManager, /^bun@\d+\.\d+\.\d+$/);
  const workflows = new URL('../.github/workflows/', import.meta.url);
  let setupSteps = 0;
  for (const file of fs.readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name))) {
    const { jobs } = yaml.parse(fs.readFileSync(new URL(file, workflows), 'utf8'));
    for (const [jobName, job] of Object.entries(jobs)) {
      for (const step of job.steps ?? []) {
        if (!step.uses?.startsWith('oven-sh/setup-bun@')) continue;
        const label = `${file}:${jobName}`;
        assert.equal(step.with?.['bun-version-file'], 'package.json', label);
        assert.equal(step.with?.['bun-version'], undefined, label);
        setupSteps += 1;
      }
    }
  }
  assert.ok(setupSteps > 0);
});

test('manifests combine after partial build failures while publication stays strict', () => {
  assert.equal(
    workflow.jobs['combine-electron-manifests'].if,
    "${{ !inputs.dry_run && !cancelled() && needs.create-release.result == 'success' }}",
  );
  // Skipped jobs count as done; any failure still stops the release.
  assert.equal(workflow.jobs['finalize-release'].if, "${{ !inputs.dry_run && !cancelled() && !failure() }}");
});

test('dry runs skip publishing and pass only Android signing secrets to mobile', () => {
  const requiresRelease = (condition = '') =>
    /^\$\{\{ !inputs\.dry_run (?:&&|\}\})/.test(condition) && !condition.includes('||');
  for (const [name, job] of Object.entries(workflow.jobs)) {
    for (const step of job.steps ?? []) {
      if (step.uses?.startsWith('softprops/action-gh-release@') || /\b(?:(?:bun|npm) publish|gh release (?:create|upload|edit))\b/.test(step.run ?? '')) {
        assert.ok(requiresRelease(job.if) || requiresRelease(step.if), `${name}: ${step.name}`);
      }
    }
  }
  assert.ok(requiresRelease(workflow.jobs['mobile-release'].if));
  const candidate = workflow.jobs['mobile-candidate'];
  assert.equal(candidate.if, 'inputs.dry_run');
  assert.equal(candidate.with.dry_run, true);
  const androidSecrets = [
    'ANDROID_KEYSTORE_BASE64',
    'ANDROID_KEYSTORE_PASSWORD',
    'ANDROID_KEY_ALIAS',
    'ANDROID_KEY_PASSWORD',
  ];
  assert.deepEqual(
    candidate.secrets,
    Object.fromEntries(androidSecrets.map((name) => [name, `\${{ secrets.${name} }}`])),
  );

  const mobile = yaml.parse(fs.readFileSync(new URL('../.github/workflows/mobile-release.yml', import.meta.url), 'utf8'));
  const { jobs } = mobile;
  assert.deepEqual(Object.keys(mobile.on.workflow_call.secrets ?? {}), androidSecrets);
  for (const secret of androidSecrets) {
    assert.match(jobs['android-release'].env.USE_ANDROID_SIGNING, new RegExp(`secrets\\.${secret}\\s*!=\\s*''`));
  }
  const requireSigningStep = jobs['android-release'].steps.find(
    (step) => step.name === 'Require Android signing for the candidate',
  );
  assert.equal(requireSigningStep?.if, "inputs.dry_run && env.USE_ANDROID_SIGNING != 'true'");
  assert.match(requireSigningStep?.run ?? '', /\bexit 1\b/);
  for (const [job, stepName] of [
    ['android-release', 'Upload Android artifacts to GitHub Release'],
    ['ios-testflight', 'Upload to TestFlight'],
  ]) {
    assert.ok(requiresRelease(jobs[job].steps.find((step) => step.name === stepName)?.if), stepName);
  }
});

test('unsigned macOS workflows do not pass the Windows-only signature verification flag', () => {
  for (const file of ['release.yml', 'release-desktop-smoke.yml', 'build-macos-arm64-dmg.yml']) {
    const source = fs.readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), 'utf8');
    assert.doesNotMatch(source, /--config\.mac\.verifyUpdateCodeSignature\b/, file);
  }
});

test('standalone macOS workflows share a job signing flag without using secrets in conditions', () => {
  for (const [file, jobName, buildName, signingSteps] of [
    ['build-macos-arm64-dmg.yml', 'build-macos-dmg-arm64-electron', 'Build Electron app (arm64)', ['Install Apple Certificate']],
    ['release-desktop-smoke.yml', 'build-macos-electron', 'Build Electron app', ['Install Apple Certificate', 'Verify signature + entitlements + notarization']],
  ]) {
    const { jobs } = yaml.parse(fs.readFileSync(new URL(`../.github/workflows/${file}`, import.meta.url), 'utf8'));
    const job = jobs[jobName];
    assert.equal(job.env?.USE_APPLE_SIGNING, "${{ secrets.APPLE_CERTIFICATE != '' }}", file);
    for (const name of signingSteps) {
      const step = job.steps.find((candidate) => candidate.name === name);
      assert.equal(step?.if, "env.USE_APPLE_SIGNING == 'true'", `${file}: ${name}`);
    }
    const build = job.steps.find((step) => step.name === buildName);
    assert.equal(build.env.CSC_IDENTITY_AUTO_DISCOVERY, '${{ env.USE_APPLE_SIGNING }}', file);
    assert.equal(build.env.APPLE_CERTIFICATE, undefined, file);
    const branches = build.run.match(/if \[ "\$USE_APPLE_SIGNING" = true \]; then\n(?<signed>[\s\S]+?)\nelse\n(?<unsigned>[\s\S]+?)\nfi\b/)?.groups;
    assert.ok(branches, file);
    assert.match(branches.unsigned, /--config\.mac\.identity=null[\s\S]*?--config\.mac\.notarize=false/, file);
    if (signingSteps.includes('Verify signature + entitlements + notarization')) {
      assert.match(branches.signed, /--config\.mac\.notarize=true\b/, file);
    }
  }
});

test('Windows release packaging stages the agent runtime and ripgrep on native runners', () => {
  const windows = workflow.jobs['build-desktop-electron-windows'];
  assert.equal(windows['runs-on'], '${{ matrix.runner }}');
  assert.deepEqual(windows.strategy.matrix.include.map(({ arch, runner }) => [arch, runner]), [
    ['x64', 'windows-2022'],
    ['arm64', 'windows-11-arm'],
  ]);
  const index = (name) => windows.steps.findIndex((step) => step.name === name);
  const download = index('Download target ripgrep');
  const stage = index('Prepare bundled Agent Runtime');
  const tokenizer = index('Build Windows ARM64 tokenizer binding');
  assert.ok(download >= 0 && download < stage);
  assert.match(windows.steps[download].run, /Get-FileHash[\s\S]+OHPICHAMBER_RIPGREP/);
  assert.ok(index('Install dependencies') < tokenizer && tokenizer < stage);
  assert.equal(windows.steps[tokenizer].if, "matrix.arch == 'arm64'");
  assert.match(windows.steps[tokenizer].run, /Get-FileHash[\s\S]+cargo build --locked[\s\S]+OHPICHAMBER_WIN_ARM64_TOKENIZER/);
});

test('Windows dry runs verify the extracted ZIP without creating junctions in the archive source', () => {
  const { steps } = workflow.jobs['build-desktop-electron-windows'];
  const index = (name) => steps.findIndex((step) => step.name === name);
  const build = index('Build Windows app');
  const archive = index('Archive and verify portable Windows candidate');
  assert.ok(build >= 0 && build < archive && archive < index('Upload Windows candidate'));
  assert.doesNotMatch(steps[build].run, /verify:agent-runtime/);
  assert.equal(steps[index('Verify packaged Windows runtime')].if, '${{ !inputs.dry_run }}');
  assert.equal(steps[archive].if, 'inputs.dry_run');
  assert.match(steps[archive].run, /CreateFromDirectory[\s\S]+ExtractToDirectory\(\$zip, \$extracted\)[\s\S]+verify:agent-runtime \(Join-Path \$extracted 'resources'\)/);
});

test('Linux and macOS release packaging provision checksum-verified ripgrep before the build', () => {
  for (const [platform, buildStep] of [
    ['macos', 'Build Electron app'],
    ['linux', 'Build and package Linux AppImage'],
  ]) {
    const job = workflow.jobs[`build-desktop-electron-${platform}`];
    for (const { ripgrep_sha256 } of job.strategy.matrix.include) {
      assert.match(ripgrep_sha256, /^[a-f0-9]{64}$/, platform);
    }
    const download = job.steps.findIndex((step) => step.name === 'Download target ripgrep');
    const build = job.steps.findIndex((step) => step.name === buildStep);
    assert.ok(download >= 0 && download < build, platform);
    assert.match(job.steps[download].run, /shasum -a 256 -c[\s\S]+OHPICHAMBER_RIPGREP/, platform);
  }
});

test('iOS signing and unsigned IPA steps parse as Bash', { skip: process.platform === 'win32' }, () => {
  const mobile = yaml.parse(fs.readFileSync(new URL('../.github/workflows/mobile-release.yml', import.meta.url), 'utf8'));
  const steps = mobile.jobs['ios-testflight'].steps;
  for (const name of ['Set iOS versions and signing configuration', 'Archive iOS app', 'Export IPA']) {
    const step = steps.find((candidate) => candidate.name === name);
    assert.equal(step?.shell, 'bash', name);
    const result = spawnSync('bash', ['-n'], { input: step.run, encoding: 'utf8' });
    assert.ifError(result.error);
    assert.equal(result.status, 0, `${name}: ${result.stderr}`);
  }
});

test('an invalid packaging ripgrep override never falls back to PATH', { skip: process.platform === 'win32' }, (t) => {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), 'release-ripgrep-'));
  t.after(() => fs.rmSync(fixture, { recursive: true, force: true }));
  const script = path.join(fixture, 'scripts', 'prepare-ripgrep.mjs');
  fs.mkdirSync(path.dirname(script));
  fs.copyFileSync(new URL('../packages/electron/scripts/prepare-ripgrep.mjs', import.meta.url), script);
  fs.writeFileSync(path.join(fixture, 'rg'), '#!/bin/sh\nprintf "ripgrep 99.0.0\\n"\n', { mode: 0o755 });
  const result = spawnSync(process.execPath, [script], {
    env: { ...process.env, PATH: fixture, OHPICHAMBER_RIPGREP: path.join(fixture, 'bad-rg') },
    encoding: 'utf8',
  });
  assert.ifError(result.error);
  assert.equal(result.status, 1, result.stdout);
  assert.match(result.stderr, /OHPICHAMBER_RIPGREP is not a runnable ripgrep executable/);
});

test('workflows use GitHub-hosted runners and guard npm publishing on NPM_TOKEN', () => {
  const workflows = new URL('../.github/workflows/', import.meta.url);
  for (const file of fs.readdirSync(workflows).filter((name) => /\.ya?ml$/.test(name))) {
    const source = fs.readFileSync(new URL(file, workflows), 'utf8');
    assert.doesNotMatch(source, /\bblacksmith-/, file);
  }
  const publishNpm = workflow.jobs['publish-npm'];
  assert.equal(publishNpm.env?.HAS_NPM_TOKEN, "${{ secrets.NPM_TOKEN != '' }}");
  for (const stepName of ['Publish SDK to npm', 'Publish to npm']) {
    const step = publishNpm.steps.find((candidate) => candidate.name === stepName);
    assert.equal(step?.if, "${{ !inputs.dry_run && env.HAS_NPM_TOKEN == 'true' }}", stepName);
    assert.equal(step?.env?.NODE_AUTH_TOKEN, '${{ secrets.NPM_TOKEN }}', stepName);
  }
  const webPublish = publishNpm.steps.find((candidate) => candidate.name === 'Publish to npm');
  assert.match(webPublish?.run ?? '', /^npm publish \.\/ohpichamber-\*\.tgz --access public$/);
});

test('every desktop build archives and install-checks its runtime before npm packs the six-archive index', () => {
  const builds = {
    'build-desktop-electron-macos': 'Build Electron app',
    'build-desktop-electron-windows': 'Archive and install-check Agent runtime',
    'build-desktop-electron-linux': 'Build and package Linux AppImage',
  };
  for (const [jobName, archiveStep] of Object.entries(builds)) {
    const { steps } = workflow.jobs[jobName];
    const index = (name) => steps.findIndex((step) => step.name === name);
    const archive = index(archiveStep);
    const lastVerify = steps.findLastIndex((step) => /verify:agent-runtime/.test(step.run ?? ''));
    assert.ok(archive >= lastVerify, `${jobName}: archives after the payload is verified`);
    assert.match(steps[archive].run, /archive-agent-runtime\.mjs [^\n]+ dist\/agent-runtime-archive /, jobName);
    if (jobName !== 'build-desktop-electron-windows') {
      const lines = steps[archive].run.split('\n');
      const archiveLine = lines.findIndex((line) => line.includes('archive-agent-runtime.mjs'));
      assert.ok(archiveLine > lines.findLastIndex((line) => line.includes('verify:agent-runtime')), jobName);
    }
    const release = steps[index('Upload Agent runtime archive to release')];
    assert.ok(index('Upload Agent runtime archive to release') > archive, jobName);
    assert.equal(release.if, '${{ !inputs.dry_run }}', jobName);
    assert.match(release.run, /gh release upload "v\$VERSION" packages\/electron\/dist\/agent-runtime-archive\/\*\.tar\.gz/, jobName);
    const artifact = steps[index('Upload Agent runtime archive for npm')];
    assert.equal(artifact.if, undefined, `${jobName}: dry runs also hand the archive to publish-npm`);
    assert.equal(artifact.with.name, 'agent-runtime-${{ matrix.target }}', jobName);
  }
  const publishNpm = workflow.jobs['publish-npm'];
  assert.deepEqual(publishNpm.needs, ['create-release', ...Object.keys(builds)]);
  const pack = publishNpm.steps.find((step) => step.name === 'Pack standalone web tarball');
  const download = publishNpm.steps.find((step) => step.name === 'Download Agent runtime archives');
  assert.equal(download.with.pattern, 'agent-runtime-*');
  assert.equal(download.with['merge-multiple'], true);
  assert.equal(pack.env.OHPICHAMBER_AGENT_RUNTIME_ARCHIVES, download.with.path);
});
