import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePlacement } from '@ohpichamber/agent-contract';
import { SETTINGS_SEARCH_ITEMS, shortcutSearchItemId, type SettingsSearchItem } from '@/lib/settings/search';
import { ompLayoutSettingIds } from '@/components/sections/ohpichamber/ompSettingsLayout';
import { getCustomizableShortcutActions } from '@/lib/shortcuts';
import type { SettingsPageSlug } from '@/lib/settings/metadata';

/**
 * Rule A: the settings search index and the `data-settings-item` anchors agree
 * in both directions.
 *
 * A search result scrolls to `[data-settings-item="<id>"]` on `result.page`, so
 * every registry id must resolve to an anchor on its page, and every anchor a
 * user can highlight should be reachable through search. The pair is checked
 * statically because the two sides drift independently: anchors live in JSX,
 * the index in `lib/settings/search.ts`.
 *
 * Dynamic namespaces are claimed once instead of per row: `OmpRowControl`
 * writes `omp.${setting.id}` from server-delivered placements,
 * `omp.modelRoles.${role}` covers every model role, `shortcuts.action.*` comes
 * from `shortcutSearchItemId`, and the integrations cards interpolate provider
 * and guest ids. Allowlists carry the rest with a reason so an unindexed or
 * unanchored id is always a deliberate decision.
 */

const SECTIONS_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const COMPONENTS_ROOT = SECTIONS_ROOT;

interface Anchor {
  readonly id: string;
  readonly file: string;
  /** `namespace` marks a static-prefix template covering every id beneath it. */
  readonly namespace?: boolean;
  /** `mid` marks a template with a static tail (`a.${x}.b`) — no prefix claim. */
  readonly mid?: boolean;
}

function walk(directory: string, files: string[] = []): string[] {
  for (const entry of readdirSync(directory)) {
    const full = join(directory, entry);
    if (statSync(full).isDirectory()) {
      if (entry === 'node_modules') continue;
      walk(full, files);
    } else if (/\.tsx$/.test(entry) && !/\.test\.tsx$/.test(entry)) {
      files.push(full);
    }
  }
  return files;
}

/** Every literal id an attribute can write, plus template namespaces. Scans run
 * on comment-stripped source so commented-out JSX never contributes anchors. */
function collectAnchorsFromSources(sources: ReadonlyArray<{ readonly file: string; readonly source: string }>): Anchor[] {
  const anchors: Anchor[] = [];
  const ATTRIBUTE = /(?:settingsItem|data-settings-item)\s*=\s*(?:"([^"]*)"|\{`([^`]*)`\}|\{'([^']*)'\}|\{([^{}]+)\})/g;
  // `const settingsItem = `a.${x}`` assigned to a variable that flows into an
  // attribute: the variable's template claims its static prefix namespace.
  const CONST_NAMESPACE = /(?:settingsItem|itemAnchor|anchor)\s*=\s*`([a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+)\.\$\{/g;
  for (const { file, source } of sources) {
    const stripped = stripComments(source);
    for (const match of stripped.matchAll(ATTRIBUTE)) {
      const literal = match[1] ?? match[3];
      const template = match[2];
      const expr = match[4];
      if (literal !== undefined) {
        anchors.push({ id: literal, file });
        continue;
      }
      if (template !== undefined) {
        // `a.${x}` claims the `a.` namespace; `a.${x}.b` keeps a static tail
        // that only concrete resolution could name, so it claims nothing.
        const head = template.split('${')[0];
        const tail = template.slice(template.lastIndexOf('}') + 1);
        if (head.length > 0 && tail.length === 0) {
          anchors.push({ id: head, file, namespace: true });
        } else if (head.length > 0 && tail.length > 0) {
          anchors.push({ id: template, file, mid: true });
        }
        continue;
      }
      if (expr === undefined) continue;
      // Ternary literals: `cond ? 'a.b' : 'c.d'` writes both literals; a bare
      // identifier or call is dynamic and handled through the allowlists.
      const literals = [...expr.matchAll(/'([a-z][a-z0-9-]*(?:\.[a-z0-9-]+)+)'/g)].map((m) => m[1]);
      for (const id of literals) {
        anchors.push({ id, file });
      }
      // A member read (`definition.settingsItem`) stamps the anchors of the
      // row entries the receiver is bound to — nothing broader, so a read no
      // binding selects stays a gap.
      const member = expr.trim().match(/^([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)$/);
      if (member) {
        for (const id of collectRenderedRowAnchors(stripped, member[1]!, member[2]!)) {
          anchors.push({ id, file });
        }
      }
    }
    for (const match of stripped.matchAll(CONST_NAMESPACE)) {
      anchors.push({ id: `${match[1]}.`, file, namespace: true });
    }
    // `settingsItemPrefix="a."` declares the namespace a sortable list writes.
    for (const match of stripped.matchAll(/settingsItemPrefix\s*=\s*"([^"]+)"/g)) {
      anchors.push({ id: match[1], file, namespace: true });
    }
  }
  return anchors;
}

// --- member-read resolution ---------------------------------------------------
//
// A row component fed a table entry (`<Row settingsItem={definition.settingsItem} />`)
// hides its literal anchors from the attribute scan. The resolver below binds the
// read to the entries the receiver can actually hold, using the same rule as
// `collectRenderedRowAnchors` in `scripts/lib/upstream-gaps/audit-settings.mjs`:
// iteration over the table, an index read, a keyed find, or a file-local lookup
// factory called with a literal key — nothing else.

/** Blank out line and block comments, keeping string literals and line breaks. */
function stripComments(source: string): string {
  let out = '';
  let index = 0;
  while (index < source.length) {
    const char = source[index]!;
    const next = source[index + 1];
    if (char === "'" || char === '"' || char === '`') {
      const end = skipString(source, index);
      out += source.slice(index, end);
      index = end;
    } else if (char === '/' && next === '/') {
      while (index < source.length && source[index] !== '\n') {
        out += ' ';
        index++;
      }
    } else if (char === '/' && next === '*') {
      const close = source.indexOf('*/', index + 2);
      const end = close === -1 ? source.length : close + 2;
      out += source.slice(index, end).replace(/[^\n]/g, ' ');
      index = end;
    } else {
      out += char;
      index++;
    }
  }
  return out;
}

/** Index just past the string literal that opens at `start`. */
function skipString(source: string, start: number): number {
  const quote = source[start];
  let index = start + 1;
  while (index < source.length) {
    if (source[index] === '\\') { index += 2; continue; }
    if (source[index] === quote) return index + 1;
    index++;
  }
  return source.length;
}

/** Find the index of the closer matching the opener at `startIndex`. */
function findMatchingDelimiter(source: string, startIndex: number, openChar: string, closeChar: string): number {
  let depth = 0;
  let index = startIndex;
  while (index < source.length) {
    const char = source[index]!;
    if (char === "'" || char === '"' || char === '`') {
      const quote = char;
      index++;
      while (index < source.length) {
        if (source[index] === '\\') { index += 2; continue; }
        if (source[index] === quote) { index++; break; }
        if (quote === '`' && source[index] === '$' && source[index + 1] === '{') {
          const endExpr = findMatchingDelimiter(source, index + 1, '{', '}');
          index = endExpr + 1;
          continue;
        }
        index++;
      }
      continue;
    }
    if (char === openChar) depth++;
    else if (char === closeChar) {
      depth--;
      if (depth === 0) return index;
    }
    index++;
  }
  return -1;
}

/** Top-level entries of a bracketed body, split on `separators` outside every nested pair. */
function splitTopLevelEntries(inner: string, separators: readonly string[]): Array<{ text: string }> {
  const entries: Array<{ text: string }> = [];
  let start = 0;
  let brace = 0;
  let paren = 0;
  let bracket = 0;
  let index = 0;
  while (index < inner.length) {
    const char = inner[index]!;
    if (char === "'" || char === '"' || char === '`') {
      const quote = char;
      index++;
      while (index < inner.length) {
        if (inner[index] === '\\') { index += 2; continue; }
        if (inner[index] === quote) { index++; break; }
        if (quote === '`' && inner[index] === '$' && inner[index + 1] === '{') {
          const endExpr = findMatchingDelimiter(inner, index + 1, '{', '}');
          index = endExpr >= 0 ? endExpr + 1 : index + 2;
          continue;
        }
        index++;
      }
      continue;
    }
    if (char === '{') brace++;
    else if (char === '}') brace--;
    else if (char === '(') paren++;
    else if (char === ')') paren--;
    else if (char === '[') bracket++;
    else if (char === ']') bracket--;
    else if (brace === 0 && paren === 0 && bracket === 0 && separators.includes(char)) {
      const chunk = inner.slice(start, index);
      if (chunk.trim()) entries.push({ text: chunk });
      start = index + 1;
    }
    index++;
  }
  const tail = inner.slice(start);
  if (tail.trim()) entries.push({ text: tail });
  return entries;
}

const ROW_IDENT = '[A-Za-z_$][\\w$]*';

/**
 * The `property` values of the table entries a `receiver.property` read can
 * reach, entry by entry: the table an iteration binds the receiver to, plus
 * every `const receiver = EXPR` / `receiver={EXPR}` binding whose expression
 * is an index read, a keyed find, a file-local lookup factory called with a
 * literal key, or an iteration variable. A read that resolves to nothing
 * yields no anchors — the gap stays reported.
 */
function collectRenderedRowAnchors(source: string, receiver: string, property: string): Set<string> {
  const tables = new Map<string, string[]>();
  for (const decl of source.matchAll(new RegExp(`\\bconst\\s+(${ROW_IDENT})\\s*(?::[^=\\n]+)?=\\s*\\[`, 'g'))) {
    const bracket = decl.index! + decl[0].lastIndexOf('[');
    const close = findMatchingDelimiter(source, bracket, '[', ']');
    if (close <= bracket) continue;
    const entries: string[] = [];
    for (const entry of splitTopLevelEntries(source.slice(bracket + 1, close), [','])) {
      const text = entry.text.trim();
      if (!text.startsWith('{')) continue;
      const end = findMatchingDelimiter(text, 0, '{', '}');
      if (end > 0) entries.push(text.slice(0, end + 1));
    }
    tables.set(decl[1]!, entries);
  }
  const valueOf = (entry: string, name: string): string | undefined =>
    entry.match(new RegExp(`\\b${name}\\s*:\\s*(['"])([^'"]*)\\1`))?.[2];
  const entriesWhere = (table: string, keyProp: string, value: string): string[] =>
    (tables.get(table) ?? []).filter((entry) => valueOf(entry, keyProp) === value);

  const factories = new Map<string, { table: string; keyProp: string }>();
  for (const find of source.matchAll(new RegExp(`\\b(${ROW_IDENT})\\s*\\.\\s*find\\s*\\(\\s*\\(?\\s*(${ROW_IDENT})\\s*\\)?\\s*=>\\s*\\2\\s*\\.\\s*(${ROW_IDENT})\\s*===\\s*(${ROW_IDENT})\\s*\\)`, 'g'))) {
    const [, table, , keyProp, param] = find;
    if (!tables.has(table!)) continue;
    const before = source.slice(0, find.index);
    const heads = [...before.matchAll(new RegExp(`(?:\\bconst\\s+(${ROW_IDENT})\\s*=\\s*\\(\\s*${param}\\b|\\bfunction\\s+(${ROW_IDENT})\\s*\\(\\s*${param}\\b)`, 'g'))];
    const head = heads.at(-1);
    if (head) factories.set(head[1] ?? head[2]!, { table: table!, keyProp: keyProp! });
  }

  const iteratedTable = (variable: string): string | null => {
    for (const iter of source.matchAll(new RegExp(`\\b(${ROW_IDENT})\\s*\\.\\s*(?:map|forEach|flatMap)\\s*\\(\\s*\\(?\\s*${variable}\\b`, 'g'))) {
      if (tables.has(iter[1]!)) return iter[1]!;
    }
    for (const iter of source.matchAll(new RegExp(`\\bfor\\s*\\(\\s*(?:const|let)\\s+${variable}\\s+of\\s+(${ROW_IDENT})\\s*\\)`, 'g'))) {
      if (tables.has(iter[1]!)) return iter[1]!;
    }
    return null;
  };
  const resolve = (expr: string): string[] => {
    const text = expr.trim();
    let match = text.match(new RegExp(`^(${ROW_IDENT})\\s*\\[\\s*(\\d+)\\s*\\]$`));
    if (match && tables.has(match[1]!)) return tables.get(match[1]!)!.slice(Number(match[2]), Number(match[2]) + 1);
    match = text.match(new RegExp(`^(${ROW_IDENT})\\s*\\.\\s*find\\s*\\(\\s*\\(?\\s*(${ROW_IDENT})\\s*\\)?\\s*=>\\s*\\2\\s*\\.\\s*(${ROW_IDENT})\\s*===\\s*(['"])([^'"]*)\\4\\s*\\)$`));
    if (match) return entriesWhere(match[1]!, match[3]!, match[5]!);
    match = text.match(new RegExp(`^(${ROW_IDENT})\\s*\\(\\s*(['"])([^'"]*)\\2\\s*\\)$`));
    if (match && factories.has(match[1]!)) {
      const { table, keyProp } = factories.get(match[1]!)!;
      return entriesWhere(table, keyProp, match[3]!);
    }
    if (new RegExp(`^${ROW_IDENT}$`).test(text)) {
      const table = iteratedTable(text);
      if (table) return tables.get(table)!;
    }
    return [];
  };

  const reached: string[] = [];
  const ownTable = iteratedTable(receiver);
  if (ownTable) reached.push(...tables.get(ownTable)!);
  for (const bind of source.matchAll(new RegExp(`\\b(?:const|let)\\s+${receiver}\\s*=\\s*([^;\\n]+)`, 'g'))) {
    reached.push(...resolve(bind[1]!));
  }
  for (const attr of source.matchAll(new RegExp(`\\s${receiver}\\s*=\\s*\\{`, 'g'))) {
    const open = attr.index! + attr[0].length - 1;
    const close = findMatchingDelimiter(source, open, '{', '}');
    if (close > open) reached.push(...resolve(source.slice(open + 1, close)));
  }
  const ids = new Set<string>();
  for (const entry of reached) {
    const value = valueOf(entry, property);
    if (value && value.includes('.')) ids.add(value);
  }
  return ids;
}

function collectAnchors(): Anchor[] {
  const sources = walk(COMPONENTS_ROOT).map((fullPath) => ({
    file: relative(COMPONENTS_ROOT, fullPath).split(sep).join('/'),
    source: readFileSync(fullPath, 'utf8'),
  }));
  return collectAnchorsFromSources(sources);
}
/**
 * The Settings page slug that renders each file. `sections/<dir>` maps
 * one-to-one except `ohpichamber/*`, whose components are split across the
 * OhPiChamber sub-pages by `OhPiChamberPage` and `SettingsView`.
 */
const OHPICHAMBER_FILE_PAGE = new Map<string, SettingsPageSlug>(Object.entries({
  'ChatSettings.tsx': 'chat',
  'MessageSearchSettings.tsx': 'chat',
  'TranscriptCorrectionRow.tsx': 'chat',
  'DefaultsSettings.tsx': 'sessions',
  'ModelCompactionSettings.tsx': 'sessions',
  'RetryFallbackChains.tsx': 'sessions',
  'SessionGoalCheckerField.tsx': 'sessions',
  'SessionWarmingCheckbox.tsx': 'sessions',
  'SessionWarmingField.tsx': 'sessions',
  'PermissionDefaultModeField.tsx': 'sessions',
  'SessionRetentionSettings.tsx': 'sessions',
  'MergedWorktreeCleanupSettings.tsx': 'sessions',
  'SessionWorkSettings.tsx': 'sessions',
  'SessionCostSettings.tsx': 'sessions',
  'GeneralWorkspaceSettings.tsx': 'general',
  'MobileWorkspaceTabsSettings.tsx': 'general',
  'AppLinkSecuritySettings.tsx': 'general',
  'PasskeySettings.tsx': 'general',
  'DesktopAppSettings.tsx': 'general',
  'DesktopNetworkSettings.tsx': 'general',
  'DesktopQuakeModeSettings.tsx': 'general',
  'EnvironmentVariablesSettings.tsx': 'general',
  'MobileAppSettings.tsx': 'general',
  'OhPiChamberToolsSettings.tsx': 'general',
  'OhPiChamberVisualSettings.tsx': 'appearance',
  'ThemeAppearancePicker.tsx': 'appearance',
  'ThemeImportButton.tsx': 'appearance',
  'GitSettings.tsx': 'git',
  'NotificationSettings.tsx': 'notifications',
  'VoiceSettings.tsx': 'voice',
  'TranscriptionPromptField.tsx': 'voice',
  'TunnelSettings.tsx': 'tunnel',
  'KeyboardShortcutsSettings.tsx': 'shortcuts',
  'OmpSettingsPage.tsx': 'omp',
  'AboutSettings.tsx': 'about',
  'OmpCommandRow.tsx': 'about',
}));

const SECTION_DIR_PAGE = new Map<string, SettingsPageSlug>(Object.entries({
  'agents': 'agents',
  'behavior': 'behavior',
  'commands': 'commands',
  'extensions': 'extensions',
  'git-identities': 'git',
  'integrations': 'integrations',
  'magic-prompts': 'magic-prompts',
  'mcp': 'mcp',
  'memory': 'memory',
  'model-roles': 'model-roles',
  'plugins': 'plugins',
  'projects': 'projects',
  'providers': 'providers',
  'remote-instances': 'remote-instances',
  'skills': 'skills.installed',
  'snippets': 'snippets',
  'tools': 'tools',
  'usage': 'usage',
  'websearch': 'web-search',
}));

function pageForFile(file: string): SettingsPageSlug | null {
  const parts = file.split('/');
  if (parts[0] !== 'sections') return null;
  if (parts[1] === 'ohpichamber') return OHPICHAMBER_FILE_PAGE.get(parts[parts.length - 1]) ?? null;
  if (parts[1] === 'shared') return null; // shared primitives anchor via call-site literals
  if (parts[1] === 'skills' && parts[2] === 'catalog') return 'skills.catalog';
  return SECTION_DIR_PAGE.get(parts[1]) ?? null;
}

/**
 * Anchors that stay unindexed on purpose. A trailing-`.` key is a namespace
 * prefix covering every id beneath it.
 */
const UNINDEXED_ANCHORS = new Map(Object.entries({
  // Dynamic rows: the anchor interpolates a server- or entity-supplied id, so
  // no stable registry entry can name it (registry rule: no dynamic entities).
  'integrations.extensions.': 'per-extension catalog card: `integrations.extensions.${definition.guestId}`',
  'integrations.channels.': 'per-channel card: `integrations.channels.${channel.providerId}`',
  'integrations.source-control.': 'per-provider card: `integrations.source-control.${descriptor.id}` beyond the indexed github/gitlab ids',
  'layout.mobile-workspace-tabs.': 'per-tab row: `${settingsItemPrefix}${item.id}` in SettingsSortableVisibilityList',
  'plugins.fileName': 'filename field inside the add-plugin draft dialog; the indexed `plugins.spec` target already lands the user in that dialog',
}));

/** Anchors that are not settings a user searches for, with the reason. */
const NON_SETTING_ANCHORS = new Map(Object.entries({
  'web-search.outcome': 'transient mutation-status callout, not a control',
  'projects.close': 'panel close button, not a setting',
}));

// `prepareSettingsSearchTarget` (SettingsView) redirects a create-style result
// to the field its fresh draft renders, so the registry id legitimately has no
// anchor of its own.
const SEARCH_TARGET_REDIRECTS = new Map(Object.entries({
  'agents.create': 'agents.name',
  'commands.create': 'commands.name',
  'mcp.create': 'mcp.server',
  'snippets.create': 'snippets.content',
  'skills.create': 'skills.basic-information',
  'plugins.create': 'plugins.spec',
  'extensions.gitIdentity': 'extensions.add',
  'integrations.third-party.opencode-claude': 'integrations.extensions',
}));

/**
 * Registry ids whose highlight target is written by a runtime-interpolated
 * template (`a.${providerId}.b`) or an expression the static scan cannot bind
 * to one file. Each entry names the mechanism that writes its anchor.
 */
const UNANCHORED_SEARCH_ITEMS = new Map(Object.entries({
  'integrations.linear': 'tracker card anchor is `integrations.${providerId}`; provider ids are runtime-registered',
  'integrations.linear.add-workspace': '`integrations.${providerId}.add-workspace` on the linear tracker card',
  'integrations.linear.mapping': '`integrations.${providerId}.mapping` on the linear tracker card',
  'integrations.linear.session-comments': '`integrations.${providerId}.session-comments` on the linear tracker card',
  'integrations.extensions.excalidraw': '`integrations.extensions.${guestId}` catalog card for guestId excalidraw',
  'integrations.source-control.github': '`integrations.source-control.${descriptor.id}` card; provider ids are runtime-registered',
  'integrations.source-control.gitlab': '`integrations.source-control.${descriptor.id}` card; provider ids are runtime-registered',
  'integrations.source-control.github.connect': '`${settingsItem}.connect` inside the github source-control card',
  'integrations.source-control.gitlab.connect': '`${settingsItem}.connect` inside the gitlab source-control card',
  'behavior.files.rules-md': '`itemAnchor` expression picks rules-md on the global scope in BehaviorSidebar',
  'behavior.files.system-md': '`itemAnchor` expression picks system-md on the global scope in BehaviorSidebar',
}));

const OMP_PLACEMENT_PAGE_MAP = new Map<string, SettingsPageSlug>([
  ['general', 'general'],
  ['chat', 'chat'],
  ['sessions', 'sessions'],
  ['behavior', 'behavior'],
  ['agents', 'agents'],
  ['commands', 'commands'],
  ['skills', 'skills.installed'],
  ['memory', 'memory'],
  ['tools', 'tools'],
  ['usage', 'usage'],
  ['omp', 'omp'],
  ['providers', 'providers'],
  ['voice', 'voice'],
]);

function readOmpPageSettingOwners(): Map<string, SettingsPageSlug> {
  const settingsUiPath = join(COMPONENTS_ROOT, '../../../../packages/agent-service/src/worker/settings-ui.ts');
  const source = readFileSync(settingsUiPath, 'utf8');
  const match = source.match(/const RAW_PLACEMENTS: Readonly<Record<string, string>> = \{([\s\S]*?)\n\};/);
  if (!match) throw new Error('RAW_PLACEMENTS not found in settings-ui.ts');
  const owners = new Map<string, SettingsPageSlug>();
  for (const rawLine of match[1].split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('//')) continue;
    const entry = line.match(/^'([^']+)':\s*'([^']+)',?(?:\s*\/\/.*)?$/);
    if (!entry) throw new Error(`Unparseable RAW_PLACEMENTS entry: ${line}`);
    const placement = parsePlacement(entry[2]);
    if (placement.type !== 'page') continue;
    const pageSlug = OMP_PLACEMENT_PAGE_MAP.get(placement.page);
    if (!pageSlug) throw new Error(`Unmapped OMP settings page "${placement.page}" for "${entry[1]}"`);
    owners.set(entry[1], pageSlug);
  }
  return owners;
}

const OMP_LAYOUT_IDS = new Set(ompLayoutSettingIds());
const OMP_PAGE_OWNERS = readOmpPageSettingOwners();
const SHORTCUT_IDS = new Set(getCustomizableShortcutActions().map((action) => shortcutSearchItemId(action.id)));

/** Anchor id -> covered, when it lands inside a dynamic namespace. */
function isDynamicAnchor(id: string): boolean {
  return (
    id.startsWith('shortcuts.action.') ||
    id.startsWith('integrations.source-control.') ||
    id.startsWith('integrations.extensions.') ||
    id.startsWith('integrations.channels.') ||
    /^integrations\.[^.]+\.(mapping|session-comments|add-workspace)$/.test(id) ||
    id.startsWith('layout.mobile-workspace-tabs.')
  );
}

function registryCovered(
  id: string,
  searchItems: readonly SettingsSearchItem[],
  ompLayoutIds: ReadonlySet<string>,
): boolean {
  return (
    searchItems.some((item) => item.id === id) ||
    (id.startsWith('omp.') && ompLayoutIds.has(id.slice('omp.'.length))) ||
    SHORTCUT_IDS.has(id)
  );
}

/** Forward Rule A: every static anchor must be indexed, dynamic, or allowlisted. */
function findUnindexedAnchors(
  anchors: readonly Anchor[],
  searchItems: readonly SettingsSearchItem[],
  ompLayoutIds: ReadonlySet<string> = OMP_LAYOUT_IDS,
): string[] {
  const offenders: string[] = [];
  for (const anchor of anchors) {
    if (anchor.namespace === true || anchor.mid === true) continue;
    if (registryCovered(anchor.id, searchItems, ompLayoutIds)) continue;
    if (isDynamicAnchor(anchor.id)) continue;
    if (UNINDEXED_ANCHORS.get(anchor.id) !== undefined || NON_SETTING_ANCHORS.get(anchor.id) !== undefined) continue;
    offenders.push(`${anchor.id} (${anchor.file})`);
  }
  return [...new Set(offenders)].sort();
}

/** Reverse Rule A: every registry item must resolve to an anchor (or OMP owner) on its declared page. */
function findBrokenSearchItems(
  anchors: readonly Anchor[],
  searchItems: readonly SettingsSearchItem[],
  ompLayoutIds: ReadonlySet<string> = OMP_LAYOUT_IDS,
  ompPageOwners: ReadonlyMap<string, SettingsPageSlug> = OMP_PAGE_OWNERS,
): string[] {
  const anchorsByPage = new Map<string, Set<string>>();
  const namespacesByPage = new Map<string, string[]>();
  for (const anchor of anchors) {
    const page = pageForFile(anchor.file);
    if (page === null) continue;
    if (anchor.namespace === true) {
      if (!namespacesByPage.has(page)) namespacesByPage.set(page, []);
      namespacesByPage.get(page)!.push(anchor.id);
      continue;
    }
    if (anchor.mid === true) continue;
    if (!anchorsByPage.has(page)) anchorsByPage.set(page, new Set());
    anchorsByPage.get(page)!.add(anchor.id);
  }
  const hasAnchor = (id: string, page: string): boolean => {
    if (anchorsByPage.get(page)?.has(id)) return true;
    return (namespacesByPage.get(page) ?? []).some((ns) => id.startsWith(ns));
  };
  const offenders: string[] = [];
  for (const item of searchItems) {
    const target = SEARCH_TARGET_REDIRECTS.get(item.id) ?? item.id;
    if (hasAnchor(target, item.page)) continue;
    if (item.id.startsWith('shortcuts.action.')) continue;
    if (item.id.startsWith('omp.')) {
      const settingId = item.id.slice('omp.'.length);
      if (ompLayoutIds.has(settingId)) {
        if (item.page !== 'omp') offenders.push(`${item.id} -> omp (got page ${item.page})`);
        continue;
      }
      const expectedPage = ompPageOwners.get(settingId);
      if (expectedPage !== undefined) {
        if (item.page !== expectedPage) offenders.push(`${item.id} -> ${expectedPage} (got page ${item.page})`);
        continue;
      }
      offenders.push(`${item.id} -> ${target} (page ${item.page})`);
      continue;
    }
    if (UNANCHORED_SEARCH_ITEMS.get(item.id) !== undefined) continue;
    offenders.push(`${item.id} -> ${target} (page ${item.page})`);
  }
  return [...new Set(offenders)].sort();
}

/** Every `page:section` OMP setting rendered by a page must be indexed on that page. */
function findMissingOmpPageSearchItems(
  ompPageOwners: ReadonlyMap<string, SettingsPageSlug>,
  searchItems: readonly SettingsSearchItem[],
): string[] {
  const byId = new Map(searchItems.map((item) => [item.id, item]));
  const offenders: string[] = [];
  for (const [settingId, expectedPage] of ompPageOwners) {
    const item = byId.get(`omp.${settingId}`);
    if (!item) {
      offenders.push(`omp.${settingId} missing from SETTINGS_SEARCH_ITEMS (expected page ${expectedPage})`);
    } else if (item.page !== expectedPage) {
      offenders.push(`omp.${settingId} on page ${item.page} (expected ${expectedPage})`);
    }
  }
  return offenders.sort();
}

describe('settings search anchors', () => {
  const anchors = collectAnchors().filter((a) => a.file.startsWith('sections/'));

  test('every anchor is either indexed or allowlisted', () => {
    expect(findUnindexedAnchors(anchors, SETTINGS_SEARCH_ITEMS)).toEqual([]);
  });

  test('every registry item resolves to an anchor on its page', () => {
    expect(findBrokenSearchItems(anchors, SETTINGS_SEARCH_ITEMS)).toEqual([]);
  });

  test('every page-placed OMP setting is indexed on its owning page', () => {
    expect(findMissingOmpPageSearchItems(OMP_PAGE_OWNERS, SETTINGS_SEARCH_ITEMS)).toEqual([]);
  });

  test('allowlists name anchors and entries that still exist, with reasons', () => {
    const anchorIds = new Set(anchors.map((a) => a.id));
    const registryIds = new Set(SETTINGS_SEARCH_ITEMS.map((item) => item.id));
    for (const [id, reason] of UNINDEXED_ANCHORS) {
      expect(reason.length > 0, `UNINDEXED_ANCHORS ${id} needs a reason`).toBe(true);
      const live = anchorIds.has(id)
        || [...anchorIds].some((a) => a.startsWith(id) || (a.endsWith('.') && id.startsWith(a)));
      expect(live, `UNINDEXED_ANCHORS ${id} stale`).toBe(true);
    }
    for (const [id, reason] of NON_SETTING_ANCHORS) {
      expect(anchorIds.has(id), `NON_SETTING_ANCHORS ${id} stale`).toBe(true);
      expect(reason.length > 0, `NON_SETTING_ANCHORS ${id} needs a reason`).toBe(true);
    }
    for (const [id, reason] of UNANCHORED_SEARCH_ITEMS) {
      expect(registryIds.has(id), `UNANCHORED_SEARCH_ITEMS ${id} no longer in registry — remove the allowlist row`).toBe(true);
      expect(reason.length > 0, `UNANCHORED_SEARCH_ITEMS ${id} needs a reason`).toBe(true);
    }
    for (const [id, target] of SEARCH_TARGET_REDIRECTS) {
      expect(registryIds.has(id), `redirect ${id} no longer in registry`).toBe(true);
      expect(anchorIds.has(target), `redirect target ${target} has no anchor`).toBe(true);
    }
  });

  describe('synthetic probes (Rule A rejects drift)', () => {
    test('an unindexed settingsItem anchor in TSX is rejected by the forward check', () => {
      const injected = collectAnchorsFromSources([
        { file: 'agents/AgentsPage.tsx', source: '<SettingsFieldRow settingsItem="probe.unindexed-anchor" />' },
      ]);
      expect(findUnindexedAnchors(injected, SETTINGS_SEARCH_ITEMS)).toEqual([
        'probe.unindexed-anchor (agents/AgentsPage.tsx)',
      ]);
    });

    test('a member-read anchor resolves through a lookup factory, but only for rows a binding selects', () => {
      const source = [
        'const ROWS = [',
        "  { key: 'rendered', settingsItem: 'probe.rendered-row' },",
        "  { key: 'orphan', settingsItem: 'probe.orphan-row' },",
        '];',
        'const rowFor = (key) => ROWS.find((row) => row.key === key);',
        "const view = <Row settingsItem={definition.settingsItem} />;",
        "const rendered = <Row definition={rowFor('rendered')} />;",
      ].join('\n');
      const injected = collectAnchorsFromSources([{ file: 'agents/AgentsPage.tsx', source }]);
      expect(injected.map((anchor) => anchor.id)).toEqual(['probe.rendered-row']);
      expect(findUnindexedAnchors(injected, SETTINGS_SEARCH_ITEMS)).toEqual([
        'probe.rendered-row (agents/AgentsPage.tsx)',
      ]);
    });

    test('a commented-out table row or binding is not a rendered member-read anchor', () => {
      const source = [
        'const ROWS = [',
        "  { key: 'rendered', settingsItem: 'probe.rendered-row' },",
        "  { key: 'retired', settingsItem: 'probe.retired-row' },",
        '];',
        "/* const OLD = [{ key: 'old', settingsItem: 'probe.old-row' }]; */",
        'const rowFor = (key) => ROWS.find((row) => row.key === key);',
        "const view = <Row settingsItem={definition.settingsItem} />;",
        "const rendered = <Row definition={rowFor('rendered')} />;",
        "// const retired = <Row definition={rowFor('retired')} />;",
        '// const definition = OLD[0];',
      ].join('\n');
      const injected = collectAnchorsFromSources([{ file: 'agents/AgentsPage.tsx', source }]);
      expect(injected.map((anchor) => anchor.id)).toEqual(['probe.rendered-row']);
    });

    test('commented-out anchors are not collected, live anchors and anchors after strings are', () => {
      const source = [
        '// <X settingsItem="probe.commented-line" />',
        '/* <X settingsItem="probe.commented-block" /> */',
        '/*',
        '  <X settingsItem="probe.commented-multiline" />',
        '  const settingsItem = `probe.commented-ns.${x}`;',
        '  <List settingsItemPrefix="probe.commented-prefix." />',
        '*/',
        'const url = "https://example.com/a"; // probe: string before live anchor',
        'const live = <X settingsItem="probe.live-anchor" />;',
        'const afterString = <X href="https://example.com/a" settingsItem="probe.after-string" />;',
      ].join('\n');
      const injected = collectAnchorsFromSources([{ file: 'agents/AgentsPage.tsx', source }]);
      expect(injected.map((anchor) => anchor.id).sort()).toEqual([
        'probe.after-string',
        'probe.live-anchor',
      ]);
    });

    test('a registry item on the wrong page is rejected by the reverse check', () => {
      const wrongPageItem: SettingsSearchItem = {
        id: 'agents.name',
        page: 'chat',
        titleKey: 'settings.agents.page.field.agentName',
      };
      expect(findBrokenSearchItems(anchors, [wrongPageItem])).toEqual([
        'agents.name -> agents.name (page chat)',
      ]);

      const wrongOmpPageItem: SettingsSearchItem = {
        id: 'omp.autoResume',
        page: 'chat',
        titleKey: 'settings.omp.items.autoResume.label',
      };
      expect(findBrokenSearchItems(anchors, [wrongOmpPageItem])).toEqual([
        'omp.autoResume -> sessions (got page chat)',
      ]);
    });

    test('a registry item without an anchor is rejected by the reverse check', () => {
      const unanchoredItem: SettingsSearchItem = {
        id: 'probe.no-such-anchor',
        page: 'agents',
        titleKey: 'settings.agents.page.field.agentName',
      };
      expect(findBrokenSearchItems(anchors, [unanchoredItem])).toEqual([
        'probe.no-such-anchor -> probe.no-such-anchor (page agents)',
      ]);
    });
  });
});
