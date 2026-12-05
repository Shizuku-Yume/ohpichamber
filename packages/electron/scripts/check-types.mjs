import path from 'node:path';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const electronRoot = fileURLToPath(new URL('../', import.meta.url));
export function isElectronDiagnostic(line, root = electronRoot) {
  const match = /^(.+?)\(\d+,\d+\): error TS\d+/.exec(line);
  if (!match) return false;
  const file = path.resolve(root, match[1]);
  const relative = path.relative(root, file);
  return relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
}

export function checkTypes(root = electronRoot) {
  const require = createRequire(import.meta.url);
  const compiler = path.join(path.dirname(require.resolve('typescript/package.json')), 'bin', 'tsc');
  const result = spawnSync(process.execPath, [compiler, '-p', path.join(root, 'tsconfig.json'), '--pretty', 'false'], { cwd: root, encoding: 'utf8' });
  if (result.error) throw result.error;
  const lines = (result.stdout ?? '').split('\n').filter((line) => line.includes('error TS'));
  const configLevel = lines.filter((line) => !/^.+?\(\d+,\d+\): error TS\d+/.test(line));
  const own = lines.filter((line) => isElectronDiagnostic(line, root));
  const report = [...configLevel, ...own];
  if (report.length) {
    process.stdout.write(`${report.join('\n')}\n`);
    return 1;
  }
  if (result.status !== 0 && !lines.length) return result.status ?? 1;
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = checkTypes();
}
