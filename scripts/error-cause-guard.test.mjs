import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { findTranslationOnlyCatches } from './error-cause-guard.mjs';

const roots = [];
after(() => {
  for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
});

const tree = (files) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'error-cause-'));
  roots.push(root);
  for (const [name, content] of Object.entries(files)) {
    const target = path.join(root, name);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
  }
  return root;
};

test('a catch that discards its error and shows a translation is a finding', () => {
  const root = tree({
    'a.ts': 'try { await save() } catch {\n  toast.error(t(\'save.failed\'));\n}\n',
    'b.tsx': 'try { await save() } catch (failure) {\n  setSaveError(t(\'save.failed\'));\n}\n',
  });
  assert.deepEqual(findTranslationOnlyCatches(root, root), ['a.ts:1', 'b.tsx:1']);
});

test('showing the caught cause clears the finding', () => {
  const root = tree({
    'a.ts': 'try { await save() } catch (error) {\n  toast.error(problemMessage(error, t(\'save.failed\')));\n}\n',
    'b.ts': 'try { await save() } catch (error) {\n  setSaveError(error.message);\n}\n',
    'c.ts': 'try { await save() } catch {\n  toast.success(t(\'saved\'));\n}\n',
  });
  assert.deepEqual(findTranslationOnlyCatches(root, root), []);
});

test('logging the caught error is not showing it', () => {
  const root = tree({
    'a.ts': 'try { await save() } catch (error) {\n  console.error(error);\n  toast.error(t(\'save.failed\'));\n}\n',
    'b.ts': 'try { await save() } catch (error) {\n  console.error(\'save failed\', error);\n  setSaveError(t(\'save.failed\'));\n}\n',
    'c.ts': 'try { await save() } catch (error) {\n  console.error(error);\n  toast.error(problemMessage(error, t(\'save.failed\')));\n}\n',
  });
  assert.deepEqual(findTranslationOnlyCatches(root, root), ['a.ts:1', 'b.ts:1']);
});

test('a scan root that does not exist is a hard failure, not an empty pass', () => {
  const missing = path.join(os.tmpdir(), `error-cause-missing-${process.pid}`);
  assert.throws(() => findTranslationOnlyCatches(missing, missing), /scan root does not exist/);
});

test('a scan root without a single source file is a hard failure, not an empty pass', () => {
  const root = tree({
    'notes/README.txt': 'no source here\n',
    'checked.test.ts': 'export {};\n',
  });
  assert.throws(() => findTranslationOnlyCatches(root, root), /scan root holds no source file/);
});
