import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import yaml from 'yaml';

const workflowPath = fileURLToPath(new URL('../.github/workflows/release.yml', import.meta.url));
const workflow = yaml.parse(fs.readFileSync(workflowPath, 'utf8'));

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
