import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { identifySource, ProbeError, probeResult, safeError, serializeEnvelope } from './envelope.mjs';

const inputFile = process.argv[2];
let context;
let probes;
let identified = false;
try {
  const input = JSON.parse(await readFile(inputFile, 'utf8'));
  context = { ...input, workspace: join(input.sandbox, 'workspace'), agentDir: join(input.sandbox, 'agent'), home: join(input.sandbox, 'home') };
  const identity = await identifySource(input.sourceDir, input.identityFile);
  identified = true;
  const { generatedArtifacts, ...identityObservations } = identity;
  const identityProbe = probeResult('source-identity', 'source/package identity', 'passed', { ...identityObservations, generatedArtifactCount: generatedArtifacts.length, timeoutMs: input.timeoutMs, exitCode: 0, cleanup: { resourcesCreated: false } });
  const suite = await import(`./${input.suite}.mjs`);
  const suiteProbes = await suite.runSuite(context);
  if (!Array.isArray(suiteProbes) || suiteProbes.length === 0) throw new Error('EMPTY_SUITE');
  probes = [identityProbe, ...suiteProbes];
} catch (error) {
  const code = safeError(error, 'SDK_DEPENDENCY_OR_SUITE_UNAVAILABLE');
  const status = error instanceof ProbeError ? error.status : 'unavailable';
  const failure = identified
    ? probeResult('sdk-import', 'SDK or suite availability', status, {}, [code])
    : probeResult('source-identity', 'source/package identity', status, {}, [code]);
  probes = probes ? [...probes, failure] : [failure];
}
try {
  await writeFile(join(context.sandbox, 'result.json'), serializeEnvelope({ probes }));
} catch {
  if (context) await writeFile(join(context.sandbox, 'result.json'), JSON.stringify({ probes: [probeResult('serialization', 'safe serialization', 'failed', {}, ['SERIALIZATION_FAILED'])] }));
  process.exitCode = 1;
}
if (probes.some(probe => ['failed', 'partial', 'unavailable', 'unknown'].includes(probe.status))) process.exitCode = 1;
// SDK module-level timers are not owned session resources. The disposable
// worker exits explicitly after the suite has recorded its resource cleanup.
process.exit(process.exitCode ?? 0);
