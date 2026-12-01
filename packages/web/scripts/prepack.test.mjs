import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { expect, test } from 'vitest';

test('prepack replaces a runtime staged by an earlier build', async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'oc-prepack-'));
  const web = path.join(root, 'packages/web');
  const scripts = path.join(web, 'scripts');
  const runtime = path.join(web, 'resources/agent-runtime');
  const manifest = path.join(runtime, 'manifest.json');
  try {
    await fs.mkdir(scripts, { recursive: true });
    await fs.mkdir(runtime, { recursive: true });
    await fs.mkdir(path.join(root, 'changelog'));
    await fs.writeFile(path.join(root, 'changelog/index.json'), '{}');
    await fs.writeFile(path.join(web, 'package.json'), '{}');
    await fs.writeFile(manifest, '{"bunVersion":"stale"}');
    for (const script of ['prepack.mjs', 'stage-changelog.mjs']) {
      await fs.copyFile(new URL(script, import.meta.url), path.join(scripts, script));
    }
    await fs.writeFile(path.join(scripts, 'prepare-agent-runtime.mjs'), `
      import { writeFileSync } from 'node:fs';
      export const resolveBunExecutable = () => 'bun';
      export const prepareWebAgentRuntime = () => writeFileSync(${JSON.stringify(manifest)}, '{"bunVersion":"current"}');
    `);

    const result = spawnSync(process.execPath, [path.join(scripts, 'prepack.mjs')], {
      cwd: web, encoding: 'utf8', env: { ...process.env, VITEST: '', TMPDIR: root, TMP: root, TEMP: root },
    });
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(await fs.readFile(manifest, 'utf8'))).toEqual({ bunVersion: 'current' });
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
