import { type GhosttyKeyboardLayoutMap, loadGhosttyKeyboardLayoutMap } from './keyCodes';
import { GhosttyRuntime, loadGhosttyRuntime } from './runtime';
import { GhosttyHandles, GHOSTTY_SUCCESS, assertSuccess } from './coreHandles';
import { GhosttyInput, type GhosttyKeyInput, type GhosttyMouseInput } from './coreInput';
import { GhosttySelection, type GhosttyPointInput, type GhosttySelectionRange } from './coreSelection';
import { GhosttySnapshotReader } from './coreSnapshot';

export type { GhosttyMouseInput } from './coreInput';
export type { GhosttyPointInput, GhosttySelectionRange } from './coreSelection';
export { GHOSTTY_CELL_WIDE, ghosttyCellText } from './coreSnapshot';

const encoder = new TextEncoder();

export interface GhosttyColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface GhosttyTheme {
  readonly foreground: GhosttyColor;
  readonly background: GhosttyColor;
  readonly cursor: GhosttyColor;
  readonly palette?: readonly GhosttyColor[];
  readonly selectionBackground?: string;
}

const PALETTE_SIZE = 256;

export function ghosttyPaletteBytes(ansi: readonly GhosttyColor[]): Uint8Array {
  const bytes = new Uint8Array(PALETTE_SIZE * 3);
  const put = (index: number, color: GhosttyColor) => {
    bytes[index * 3] = color.r;
    bytes[index * 3 + 1] = color.g;
    bytes[index * 3 + 2] = color.b;
  };
  const cubeLevels = [0, 95, 135, 175, 215, 255];
  for (let index = 16; index < 232; index += 1) {
    const value = index - 16;
    put(index, {
      r: cubeLevels[Math.floor(value / 36) % 6] ?? 0,
      g: cubeLevels[Math.floor(value / 6) % 6] ?? 0,
      b: cubeLevels[value % 6] ?? 0,
    });
  }
  for (let index = 232; index < PALETTE_SIZE; index += 1) {
    const gray = 8 + (index - 232) * 10;
    put(index, { r: gray, g: gray, b: gray });
  }
  ansi.slice(0, 16).forEach((color, index) => put(index, color));
  return bytes;
}

export interface GhosttyCell {
  readonly text: string;
  readonly wide: number;
  readonly foreground: GhosttyColor;
  readonly background: GhosttyColor;
  readonly bold: boolean;
  readonly italic: boolean;
  readonly invisible: boolean;
  readonly strikethrough: boolean;
  readonly overline: boolean;
  readonly underline: boolean;
  readonly selected: boolean;
}

export interface GhosttyRow {
  readonly cells: readonly GhosttyCell[];
  readonly text: string;
  readonly isWrapContinuation: boolean;
  readonly wrapsToNext: boolean;
}

export interface GhosttySnapshot {
  readonly cols: number;
  readonly rows: number;
  readonly foreground: GhosttyColor;
  readonly background: GhosttyColor;
  readonly cursor: GhosttyColor;
  readonly cursorX: number;
  readonly cursorY: number;
  readonly cursorVisible: boolean;
  readonly cursorBlinking: boolean;
  readonly cursorStyle: number;
  readonly dirtyRows: ReadonlySet<number>;
  readonly rowData: readonly GhosttyRow[];
}

export interface GhosttyScrollbar {
  readonly total: number;
  readonly offset: number;
  readonly len: number;
}

export class GhosttyTerminalCore {
  private readonly runtime: GhosttyRuntime;
  private readonly handles: GhosttyHandles;
  private readonly input: GhosttyInput;
  private readonly selection: GhosttySelection;
  private readonly reader: GhosttySnapshotReader;
  private disposed = false;
  private keyboardLayoutMap: GhosttyKeyboardLayoutMap | undefined;

  private constructor(runtime: GhosttyRuntime) {
    this.runtime = runtime;
    this.handles = new GhosttyHandles(runtime);
    this.input = new GhosttyInput(this.handles);
    this.selection = new GhosttySelection(this.handles);
    this.reader = new GhosttySnapshotReader(this.handles);
    void loadGhosttyKeyboardLayoutMap().then((layoutMap) => {
      if (!this.disposed) this.keyboardLayoutMap = layoutMap;
    });
  }

  static async create(
    cols: number,
    rows: number,
    cellWidth: number,
    cellHeight: number,
    theme: GhosttyTheme,
    onPtyData: (data: string) => void,
  ): Promise<GhosttyTerminalCore> {
    const core = new GhosttyTerminalCore(await loadGhosttyRuntime());
    try {
      core.handles.initialize(cols, rows, onPtyData);
      core.setTheme(theme);
      core.resize(cols, rows, cellWidth, cellHeight);
      return core;
    } catch (error) {
      core.dispose();
      throw error;
    }
  }

  write(data: string | Uint8Array): void {
    this.ensureActive();
    const bytes = data instanceof Uint8Array ? data : encoder.encode(data);
    if (bytes.length === 0) return;
    const pointer = this.runtime.alloc(bytes.length);
    this.runtime.bytes(pointer, bytes.length).set(bytes);
    this.runtime.call('ghostty_terminal_vt_write', this.handles.terminal, pointer, bytes.length);
    this.runtime.free(pointer, bytes.length);
  }

  resetAndWrite(data: string): void {
    this.resetAndReplay(() => this.write(data));
  }

  resetAndReplay(replay: () => void): void {
    this.ensureActive();
    this.runtime.call('ghostty_terminal_reset', this.handles.terminal);
    this.handles.applyDefaultCursorBlink();
    this.reader.reset();
    const writer = this.handles.ptyWriter;
    if (this.handles.ptyWriterId !== 0) {
      this.runtime.detachPtyWriter(this.handles.terminal, this.handles.ptyWriterId);
      this.handles.ptyWriterId = 0;
    }
    try {
      replay();
    } finally {
      if (writer !== null && !this.disposed) {
        this.handles.ptyWriterId = this.runtime.attachPtyWriter(this.handles.terminal, writer);
      }
    }
  }

  resize(cols: number, rows: number, cellWidth: number, cellHeight: number): void {
    this.ensureActive();
    assertSuccess(
      'ghostty_terminal_resize',
      this.runtime.call(
        'ghostty_terminal_resize',
        this.handles.terminal,
        Math.max(1, Math.min(65_535, cols)),
        Math.max(1, Math.min(65_535, rows)),
        Math.max(1, Math.round(cellWidth)),
        Math.max(1, Math.round(cellHeight)),
      ),
    );
  }

  setTheme(theme: GhosttyTheme): void {
    this.ensureActive();
    const color = this.runtime.alloc(3);
    for (const [option, value] of [
      [11, theme.foreground],
      [12, theme.background],
      [13, theme.cursor],
    ] as const) {
      this.runtime.bytes(color, 3).set([value.r, value.g, value.b]);
      this.runtime.call('ghostty_terminal_set', this.handles.terminal, option, color);
    }
    this.runtime.free(color, 3);
    if (theme.palette === undefined) {
      this.runtime.call('ghostty_terminal_set', this.handles.terminal, 14, 0);
      return;
    }
    const palette = ghosttyPaletteBytes(theme.palette);
    const pointer = this.runtime.alloc(palette.length);
    this.runtime.bytes(pointer, palette.length).set(palette);
    this.runtime.call('ghostty_terminal_set', this.handles.terminal, 14, pointer);
    this.runtime.free(pointer, palette.length);
  }

  scroll(deltaRows: number): void {
    this.ensureActive();
    const layout = this.runtime.layout('GhosttyTerminalScrollViewport');
    const scroll = this.runtime.alloc(layout.size);
    this.runtime.setField(scroll, 'GhosttyTerminalScrollViewport', 'tag', 2);
    const value = layout.fields.value!;
    this.runtime.view(scroll + value.offset, value.size).setInt32(0, deltaRows, true);
    this.runtime.call('ghostty_terminal_scroll_viewport', this.handles.terminal, scroll);
    this.runtime.free(scroll, layout.size);
  }

  scrollToBottom(): void {
    this.ensureActive();
    const layout = this.runtime.layout('GhosttyTerminalScrollViewport');
    const scroll = this.runtime.alloc(layout.size);
    this.runtime.setField(scroll, 'GhosttyTerminalScrollViewport', 'tag', 1);
    this.runtime.call('ghostty_terminal_scroll_viewport', this.handles.terminal, scroll);
    this.runtime.free(scroll, layout.size);
  }

  isViewportActive(): boolean {
    this.ensureActive();
    this.runtime.bytes(this.handles.scratch, 1)[0] = 0;
    return (
      this.runtime.call('ghostty_terminal_get', this.handles.terminal, 32, this.handles.scratch) ===
        GHOSTTY_SUCCESS && this.runtime.bytes(this.handles.scratch, 1)[0] !== 0
    );
  }

  scrollbarState(): GhosttyScrollbar | null {
    this.ensureActive();
    const layout = this.runtime.layout('GhosttyTerminalScrollbar');
    this.runtime.bytes(this.handles.scrollbar, layout.size).fill(0);
    if (
      this.runtime.call('ghostty_terminal_get', this.handles.terminal, 9, this.handles.scrollbar) !==
      GHOSTTY_SUCCESS
    ) {
      return null;
    }
    return {
      total: this.runtime.readField(this.handles.scrollbar, 'GhosttyTerminalScrollbar', 'total'),
      offset: this.runtime.readField(this.handles.scrollbar, 'GhosttyTerminalScrollbar', 'offset'),
      len: this.runtime.readField(this.handles.scrollbar, 'GhosttyTerminalScrollbar', 'len'),
    };
  }

  isMouseTracking(): boolean {
    this.ensureActive();
    this.runtime.bytes(this.handles.scratch, 1)[0] = 0;
    return (
      this.runtime.call('ghostty_terminal_get', this.handles.terminal, 11, this.handles.scratch) ===
        GHOSTTY_SUCCESS && this.runtime.bytes(this.handles.scratch, 1)[0] !== 0
    );
  }

  isMouseAnyEventTracking(): boolean {
    this.ensureActive();
    this.runtime.bytes(this.handles.scratch, 1)[0] = 0;
    return (
      this.runtime.call('ghostty_terminal_mode_get', this.handles.terminal, 1003, this.handles.scratch) ===
        GHOSTTY_SUCCESS && this.runtime.bytes(this.handles.scratch, 1)[0] !== 0
    );
  }

  isAlternateScreen(): boolean {
    this.ensureActive();
    this.runtime.bytes(this.handles.scratch, 4).fill(0);
    return (
      this.runtime.call('ghostty_terminal_get', this.handles.terminal, 6, this.handles.scratch) ===
        GHOSTTY_SUCCESS && this.runtime.view(this.handles.scratch, 4).getUint32(0, true) === 1
    );
  }

  isApplicationCursorKeys(): boolean {
    this.ensureActive();
    this.runtime.bytes(this.handles.scratch, 1)[0] = 0;
    return (
      this.runtime.call('ghostty_terminal_mode_get', this.handles.terminal, 1, this.handles.scratch) ===
        GHOSTTY_SUCCESS && this.runtime.bytes(this.handles.scratch, 1)[0] !== 0
    );
  }

  supportsShellShortcuts(): boolean {
    this.ensureActive();
    if (this.isAlternateScreen()) return false;
    return this.runtime.call('ghostty_terminal_get', this.handles.terminal, 8, this.handles.scratch) === GHOSTTY_SUCCESS
      && this.runtime.bytes(this.handles.scratch, 1)[0] === 0;
  }

  encodeMacWordShortcut(event: GhosttyKeyInput, platform: string): string | null {
    this.ensureActive();
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return null;
    let data: string;
    switch (event.key) {
      case 'ArrowLeft': data = '\x1bb'; break;
      case 'ArrowRight': data = '\x1bf'; break;
      case 'Backspace': data = '\x17'; break;
      default: return null;
    }
    if (!/mac/i.test(platform) || !this.supportsShellShortcuts()) return null;
    return data;
  }

  encodeKey(event: GhosttyKeyInput, platform: string, action: 'press' | 'release' = 'press'): string {
    this.ensureActive();
    return this.input.encodeKey(event, platform, action, this.keyboardLayoutMap);
  }

  encodePaste(data: string): string {
    this.ensureActive();
    return this.input.encodePaste(data);
  }

  encodeMouse(input: GhosttyMouseInput): string {
    this.ensureActive();
    return this.input.encodeMouse(input);
  }

  setSelection(anchor: GhosttyPointInput, end: GhosttyPointInput): void {
    this.ensureActive();
    this.selection.setSelection(anchor, end);
  }

  selectAll(): void {
    this.ensureActive();
    this.selection.selectAll();
  }

  selectWord(col: number, row: number): GhosttySelectionRange | null {
    this.ensureActive();
    return this.selection.selectWord(col, row);
  }

  selectLine(col: number, row: number): GhosttySelectionRange | null {
    this.ensureActive();
    return this.selection.selectLine(col, row);
  }

  hyperlinkAt(col: number, row: number): string | null {
    this.ensureActive();
    return this.selection.hyperlinkAt(col, row);
  }

  clearSelection(): void {
    this.ensureActive();
    this.selection.clearSelection();
  }

  snapshot(): GhosttySnapshot {
    this.ensureActive();
    return this.reader.snapshot();
  }

  selectionText(): string {
    this.ensureActive();
    return this.selection.selectionText();
  }

  viewportPointToScreen(col: number, row: number): { x: number; y: number } | null {
    this.ensureActive();
    return this.selection.viewportPointToScreen(col, row);
  }

  screenPointToViewport(col: number, row: number): { x: number; y: number } | null {
    this.ensureActive();
    return this.selection.screenPointToViewport(col, row);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.handles.dispose();
  }

  private ensureActive(): void {
    if (this.disposed) throw new Error('libghostty-vt terminal has been disposed');
  }
}

export function ghosttyColorsEqual(left: GhosttyColor, right: GhosttyColor): boolean {
  return left.r === right.r && left.g === right.g && left.b === right.b;
}
