import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const TEMP_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'walkthrough-language-'));
process.env.OHPICHAMBER_DATA_DIR = TEMP_DATA_DIR;

const { normalizeLanguage, languageName } = await import('./languages.js');
const { buildPrompt } = await import('./prompt.js');
const { buildCacheKey } = await import('./store.js');
const { generateWalkthrough, getWalkthrough } = await import('./index.js');

const getRepositoryRoot = vi.fn(async () => '/repo');
const isOutsideGitRepository = vi.fn(async () => false);
const getDiff = vi.fn();
const getUntrackedDiffs = vi.fn(async () => []);
const listUntrackedPaths = vi.fn(async () => []);
const getRangeDiff = vi.fn();
const describeSmallModel = vi.fn();
const generateSmallModelText = vi.fn();

const deps = {
  getRepositoryRoot,
  isOutsideGitRepository,
  getDiff,
  getUntrackedDiffs,
  listUntrackedPaths,
  getRangeDiff,
  describeSmallModel,
  generateSmallModelText,
};

const SOURCE = { kind: 'working-tree', scope: 'all' };

const PATCH = `diff --git a/src/a.ts b/src/a.ts
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,1 +1,2 @@
+const added = true;
`;

const RESPONSE = JSON.stringify({
  title: 'Change',
  focus: 'why',
  chapters: [{
    title: 'Data',
    icon: 'doc',
    blurb: '',
    stops: [{ title: 'Adds a flag', hunks: ['h1'], importance: 'normal', prose: 'It adds a flag.' }],
  }],
});

const PROMPT_INPUT = {
  digest: { files: [] },
  fileCount: 1,
  hunkCount: 1,
  source: SOURCE,
};

const FILES = [{ path: 'src/a.ts', status: 'modified', hunks: [{ id: 'unstaged:src/a.ts:abcd1234' }] }];
const keyFor = (language) => buildCacheKey({
  repoRoot: '/repo',
  sourceKey: 'working-tree:all',
  providerID: 'anthropic',
  modelID: 'claude-haiku-4-5',
  language,
  files: FILES,
});

describe('normalizeLanguage', () => {
  it('accepts the tags the interface uses', () => {
    expect(normalizeLanguage('en')).toBe('en');
    expect(normalizeLanguage('zh-CN')).toBe('zh-CN');
  });

  it('tolerates case and separator drift from a platform locale', () => {
    expect(normalizeLanguage('en-US')).toBe('en');
    expect(normalizeLanguage('zh_CN')).toBe('zh-CN');
    expect(normalizeLanguage('zh-Hant')).toBe('zh-CN');
  });

  it('maps every Chinese regional tag to Simplified Chinese', () => {
    expect(normalizeLanguage('zh-TW')).toBe('zh-CN');
    expect(normalizeLanguage('zh-HK')).toBe('zh-CN');
    expect(normalizeLanguage('zh')).toBe('zh-CN');
  });

  // A language preference is about prose. Refusing to write a walkthrough over
  // an unrecognised tag would be a worse answer than writing it in English.
  it('falls back to English rather than failing', () => {
    expect(normalizeLanguage('kl')).toBe('en');
    expect(normalizeLanguage('de')).toBe('en');
    expect(normalizeLanguage('')).toBe('en');
    expect(normalizeLanguage(undefined)).toBe('en');
    expect(normalizeLanguage({ toString: () => 'de' })).toBe('en');
  });

  it('names languages in English, matching the language of the prompt', () => {
    expect(languageName('zh-CN')).toBe('Simplified Chinese');
    expect(languageName('nope')).toBe('English');
  });
});

describe('prompt language instruction', () => {
  it('says nothing when the prompt language is already the output language', () => {
    const { system } = buildPrompt({ ...PROMPT_INPUT, language: 'en' });
    expect(system).not.toMatch(/Write all prose/);
  });

  it('asks for prose in the chosen language', () => {
    const { system } = buildPrompt({ ...PROMPT_INPUT, language: 'zh-CN' });
    expect(system).toMatch(/Write all prose in Simplified Chinese/);
  });

  // Aliases are keys the server resolves back to hunk ids and icon/importance
  // are validated against fixed English values, so a translated one is dropped
  // by the normalizer — silently losing an anchor or a style.
  it('holds back the parts that are not prose', () => {
    const { system } = buildPrompt({ ...PROMPT_INPUT, language: 'zh-CN' });
    expect(system).toMatch(/Keep these in English exactly as given/);
    expect(system).toMatch(/hunk aliases/);
    expect(system).toMatch(/"importance"/);
  });

  it('defaults to English when no language is passed', () => {
    expect(buildPrompt(PROMPT_INPUT).system).toBe(buildPrompt({ ...PROMPT_INPUT, language: 'en' }).system);
  });
});

describe('cache key', () => {
  // Without the language in the key, asking for a translation is answered with
  // the untranslated entry that was already there.
  it('separates walkthroughs written in different languages', () => {
    expect(keyFor('zh-CN')).not.toBe(keyFor('en'));
  });

  it('is stable for the same language', () => {
    expect(keyFor('zh-CN')).toBe(keyFor('zh-CN'));
  });
});

describe('generating in a language', () => {
  beforeEach(() => {
    fs.rmSync(path.join(TEMP_DATA_DIR, 'walkthroughs'), { recursive: true, force: true });
    describeSmallModel.mockResolvedValue({
      providerID: 'anthropic',
      modelID: 'claude-haiku-4-5',
      source: 'config',
      inputCharBudget: 1_000_000,
      inputTokenCap: null,
      structuredOutput: true,
    });
    getDiff.mockImplementation(async (_dir, options) => (options?.staged ? '' : PATCH));
    generateSmallModelText.mockReset();
    generateSmallModelText.mockResolvedValue({ text: RESPONSE });
  });

  afterAll(() => {
    fs.rmSync(TEMP_DATA_DIR, { recursive: true, force: true });
  });

  it('sends the instruction and records the language with the result', async () => {
    const result = await generateWalkthrough({ directory: '/repo', source: SOURCE, language: 'zh-CN' }, deps);

    expect(generateSmallModelText.mock.calls[0][0].system).toMatch(/Write all prose in Simplified Chinese/);
    expect(result.language).toBe('zh-CN');
  });

  it('does not serve one language from the other language cache entry', async () => {
    await generateWalkthrough({ directory: '/repo', source: SOURCE, language: 'zh-CN' }, deps);
    generateSmallModelText.mockClear();

    const english = await generateWalkthrough({ directory: '/repo', source: SOURCE, language: 'en' }, deps);

    expect(english.fromCache).toBeFalsy();
    expect(generateSmallModelText).toHaveBeenCalledTimes(1);
    expect(english.language).toBe('en');
  });

  // Switching away and back must not cost a second generation: the earlier
  // walkthrough is still addressed by its own key.
  it('returns the earlier language from cache when it is asked for again', async () => {
    await generateWalkthrough({ directory: '/repo', source: SOURCE, language: 'zh-CN' }, deps);
    await generateWalkthrough({ directory: '/repo', source: SOURCE, language: 'en' }, deps);
    generateSmallModelText.mockClear();

    const back = await generateWalkthrough({ directory: '/repo', source: SOURCE, language: 'zh-CN' }, deps);

    expect(back.fromCache).toBe(true);
    expect(back.language).toBe('zh-CN');
    expect(generateSmallModelText).not.toHaveBeenCalled();
  });

  // The pointer only knows what was generated here last. After a language
  // switch that is the answer to a different question, and reading it instead
  // left the panel showing English while the picker said Chinese — with the
  // Chinese walkthrough sitting unused in the cache.
  it('reads back the walkthrough written in the language being asked for', async () => {
    await generateWalkthrough({ directory: '/repo', source: SOURCE, language: 'zh-CN' }, deps);
    await generateWalkthrough({ directory: '/repo', source: SOURCE, language: 'en' }, deps);
    generateSmallModelText.mockClear();

    const chinese = await getWalkthrough({ directory: '/repo', source: SOURCE, language: 'zh-CN' }, deps);

    expect(chinese.language).toBe('zh-CN');
    expect(chinese.walkthrough).toBeTruthy();
    expect(generateSmallModelText).not.toHaveBeenCalled();
  });

  it('switches back and forth without generating anything', async () => {
    await generateWalkthrough({ directory: '/repo', source: SOURCE, language: 'zh-CN' }, deps);
    await generateWalkthrough({ directory: '/repo', source: SOURCE, language: 'en' }, deps);
    generateSmallModelText.mockClear();

    expect((await getWalkthrough({ directory: '/repo', source: SOURCE, language: 'zh-CN' }, deps)).language).toBe('zh-CN');
    expect((await getWalkthrough({ directory: '/repo', source: SOURCE, language: 'en' }, deps)).language).toBe('en');
    expect((await getWalkthrough({ directory: '/repo', source: SOURCE, language: 'zh-CN' }, deps)).language).toBe('zh-CN');
    expect(generateSmallModelText).not.toHaveBeenCalled();
  });

  // Falling back is still right: an English review beats an empty panel, and
  // the response says which language it is in so the panel can be honest.
  it('falls back to the last walkthrough when none exists in that language', async () => {
    await generateWalkthrough({ directory: '/repo', source: SOURCE, language: 'en' }, deps);

    const chinese = await getWalkthrough({ directory: '/repo', source: SOURCE, language: 'zh-CN' }, deps);

    expect(chinese.walkthrough).toBeTruthy();
    expect(chinese.language).toBe('en');
  });

  it('treats an unknown language as English rather than failing the request', async () => {
    const result = await generateWalkthrough({ directory: '/repo', source: SOURCE, language: 'de' }, deps);

    expect(result.language).toBe('en');
    expect(generateSmallModelText.mock.calls[0][0].system).not.toMatch(/Write all prose/);
  });
});
