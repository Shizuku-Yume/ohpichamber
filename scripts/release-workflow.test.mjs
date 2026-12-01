import assert from 'node:assert/strict';
import fs from 'node:fs';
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

test('dry runs skip publishing and call mobile without release credentials', () => {
  const requiresRelease = (condition = '') =>
    /^\$\{\{ !inputs\.dry_run (?:&&|\}\})/.test(condition) && !condition.includes('||');
  for (const [name, job] of Object.entries(workflow.jobs)) {
    for (const step of job.steps ?? []) {
      if (step.uses?.startsWith('softprops/action-gh-release@') || /\bbun publish\b/.test(step.run ?? '')) {
        assert.ok(requiresRelease(job.if) || requiresRelease(step.if), `${name}: ${step.name}`);
      }
    }
  }
  assert.ok(requiresRelease(workflow.jobs['mobile-release'].if));
  const candidate = workflow.jobs['mobile-candidate'];
  assert.equal(candidate.if, 'inputs.dry_run');
  assert.equal(candidate.with.dry_run, true);
  assert.equal(candidate.secrets, undefined);

  const { jobs } = yaml.parse(fs.readFileSync(new URL('../.github/workflows/mobile-release.yml', import.meta.url), 'utf8'));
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
