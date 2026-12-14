import type { GhosttyCell, GhosttyColor, GhosttyRow, GhosttySnapshot } from './core';
import type { GhosttyRuntime } from './runtime';
import { assertSuccess, GHOSTTY_SUCCESS, type GhosttyHandles } from './coreHandles';

const RENDER_DATA = {
  cols: 1,
  rows: 2,
  dirty: 3,
  rowIterator: 4,
  background: 5,
  foreground: 6,
  cursor: 7,
  cursorHasValue: 8,
  cursorStyle: 10,
  cursorVisible: 11,
  cursorBlinking: 12,
  cursorInViewport: 14,
  cursorX: 15,
  cursorY: 16,
} as const;

const ROW_DATA = {
  dirty: 1,
  raw: 2,
  cells: 3,
} as const;

const CELL_DATA = {
  raw: 1,
  style: 2,
  graphemesLength: 3,
  graphemes: 4,
  background: 5,
  foreground: 6,
  selected: 7,
} as const;

const RAW_CELL_DATA = {
  wide: 3,
} as const;

export const GHOSTTY_CELL_WIDE = {
  narrow: 0,
  wide: 1,
  spacerTail: 2,
  spacerHead: 3,
} as const;

function blend(foreground: GhosttyColor, background: GhosttyColor): GhosttyColor {
  const channel = (front: number, back: number) => Math.floor((front * 155 + back * 100) / 255);
  return {
    r: channel(foreground.r, background.r),
    g: channel(foreground.g, background.g),
    b: channel(foreground.b, background.b),
  };
}

export function ghosttyCellText(codepointView: DataView, graphemeLength: number): string {
  if (graphemeLength === 1) return String.fromCodePoint(codepointView.getUint32(0, true));
  const CHUNK_SIZE = 4_096;
  let text = '';
  for (let start = 0; start < graphemeLength; start += CHUNK_SIZE) {
    const count = Math.min(CHUNK_SIZE, graphemeLength - start);
    const codes = new Array<number>(count);
    for (let index = 0; index < count; index += 1) {
      codes[index] = codepointView.getUint32((start + index) * 4, true);
    }
    text += String.fromCodePoint(...codes);
  }
  return text;
}

type SnapshotHandles = Pick<GhosttyHandles,
  'runtime' | 'terminal' | 'scratch' | 'renderState'
  | 'rowIteratorSlot' | 'rowCellsSlot' | 'style' | 'graphemes' | 'graphemeCapacity'
>;

export class GhosttySnapshotReader {
  private readonly runtime: GhosttyRuntime;
  private rows: GhosttyRow[] = [];

  constructor(private readonly handles: SnapshotHandles) {
    this.runtime = handles.runtime;
  }

  reset(): void {
    this.rows = [];
  }

  snapshot(): GhosttySnapshot {
    assertSuccess(
      'ghostty_render_state_update',
      this.runtime.call('ghostty_render_state_update', this.handles.renderState, this.handles.terminal),
    );
    const cols = this.getU16(RENDER_DATA.cols);
    const rowCount = this.getU16(RENDER_DATA.rows);
    const dirty = this.getU32(RENDER_DATA.dirty);
    const foreground = this.getColor(RENDER_DATA.foreground, { r: 229, g: 231, b: 235 });
    const background = this.getColor(RENDER_DATA.background, { r: 0, g: 0, b: 0 });
    const cursorHasValue = this.getBool(RENDER_DATA.cursorHasValue);
    const cursor = cursorHasValue ? this.getColor(RENDER_DATA.cursor, foreground) : foreground;
    const cursorInViewport = this.getBool(RENDER_DATA.cursorInViewport);
    const cursorVisible = this.getBool(RENDER_DATA.cursorVisible) && cursorInViewport;
    const cursorX = cursorInViewport ? this.getU16(RENDER_DATA.cursorX) : -1;
    const cursorY = cursorInViewport ? this.getU16(RENDER_DATA.cursorY) : -1;

    if (this.rows.length !== rowCount || this.rows.some((row) => row.cells.length !== cols)) {
      this.rows = Array.from({ length: rowCount }, () => ({
        cells: Array.from({ length: cols }, () => this.emptyCell(foreground, background)),
        text: '',
        isWrapContinuation: false,
        wrapsToNext: false,
      }));
    }

    const dirtyRows = new Set<number>();
    if (dirty !== 0) {
      assertSuccess(
        'ghostty_render_state_get(row iterator)',
        this.runtime.call(
          'ghostty_render_state_get',
          this.handles.renderState,
          RENDER_DATA.rowIterator,
          this.handles.rowIteratorSlot,
        ),
      );
      const iterator = this.runtime.readPointer(this.handles.rowIteratorSlot);
      let rowIndex = 0;
      while (
        rowIndex < rowCount &&
        this.runtime.call('ghostty_render_state_row_iterator_next', iterator) !== 0
      ) {
        const rowDirty = dirty === 2 || this.getRowBool(iterator, ROW_DATA.dirty);
        if (rowDirty) {
          this.rows[rowIndex] = this.readRow(iterator, cols, foreground, background);
          dirtyRows.add(rowIndex);
          this.runtime.bytes(this.handles.scratch, 1)[0] = 0;
          this.runtime.call('ghostty_render_state_row_set', iterator, 0, this.handles.scratch);
        }
        rowIndex += 1;
      }
      this.runtime.view(this.handles.scratch, 4).setUint32(0, 0, true);
      this.runtime.call('ghostty_render_state_set', this.handles.renderState, 0, this.handles.scratch);
    }

    return {
      cols,
      rows: rowCount,
      foreground,
      background,
      cursor,
      cursorX,
      cursorY,
      cursorVisible,
      cursorBlinking: this.getBool(RENDER_DATA.cursorBlinking),
      cursorStyle: this.getU32(RENDER_DATA.cursorStyle),
      dirtyRows,
      rowData: this.rows,
    };
  }

  private readRow(
    iterator: number,
    cols: number,
    defaultForeground: GhosttyColor,
    defaultBackground: GhosttyColor,
  ): GhosttyRow {
    assertSuccess(
      'ghostty_render_state_row_get(raw)',
      this.runtime.call('ghostty_render_state_row_get', iterator, ROW_DATA.raw, this.handles.scratch),
    );
    const rawRow = this.runtime.view(this.handles.scratch, 8).getBigUint64(0, true);
    this.runtime.bytes(this.handles.scratch + 8, 1)[0] = 0;
    assertSuccess(
      'ghostty_row_get(wrap continuation)',
      this.runtime.call('ghostty_row_get', rawRow, 2, this.handles.scratch + 8),
    );
    const isWrapContinuation = this.runtime.bytes(this.handles.scratch + 8, 1)[0] !== 0;
    this.runtime.bytes(this.handles.scratch + 8, 1)[0] = 0;
    assertSuccess(
      'ghostty_row_get(wrap)',
      this.runtime.call('ghostty_row_get', rawRow, 1, this.handles.scratch + 8),
    );
    const wrapsToNext = this.runtime.bytes(this.handles.scratch + 8, 1)[0] !== 0;

    assertSuccess(
      'ghostty_render_state_row_get(cells)',
      this.runtime.call(
        'ghostty_render_state_row_get',
        iterator,
        ROW_DATA.cells,
        this.handles.rowCellsSlot,
      ),
    );
    const cellsIterator = this.runtime.readPointer(this.handles.rowCellsSlot);
    const { size: styleSize, fields: styleFields } = this.runtime.layout('GhosttyStyle');
    const cells: GhosttyCell[] = [];
    while (
      cells.length < cols &&
      this.runtime.call('ghostty_render_state_row_cells_next', cellsIterator) !== 0
    ) {
      let foreground = this.getCellColor(cellsIterator, CELL_DATA.foreground, defaultForeground);
      let background = this.getCellColor(cellsIterator, CELL_DATA.background, defaultBackground);
      this.runtime.bytes(this.handles.style, styleSize).fill(0);
      this.runtime.setField(this.handles.style, 'GhosttyStyle', 'size', styleSize);
      this.runtime.call(
        'ghostty_render_state_row_cells_get',
        cellsIterator,
        CELL_DATA.style,
        this.handles.style,
      );
      const graphemeLength = this.getCellU32(cellsIterator, CELL_DATA.graphemesLength);
      let text = '';
      if (graphemeLength > 0) {
        const bufferSize = graphemeLength * 4;
        if (bufferSize > this.handles.graphemeCapacity) {
          const capacity = Math.max(bufferSize, this.handles.graphemeCapacity * 2);
          const buffer = this.runtime.alloc(capacity);
          this.runtime.free(this.handles.graphemes, this.handles.graphemeCapacity);
          this.handles.graphemes = buffer;
          this.handles.graphemeCapacity = capacity;
        }
        if (
          this.runtime.call(
            'ghostty_render_state_row_cells_get',
            cellsIterator,
            CELL_DATA.graphemes,
            this.handles.graphemes,
          ) === GHOSTTY_SUCCESS
        ) {
          const codepointView = this.runtime.view(this.handles.graphemes, bufferSize);
          text = ghosttyCellText(codepointView, graphemeLength);
        }
      }
      let wide = 0;
      if (text.length === 0 && cells.at(-1)?.text.length) {
        assertSuccess(
          'ghostty_render_state_row_cells_get(raw)',
          this.runtime.call(
            'ghostty_render_state_row_cells_get',
            cellsIterator,
            CELL_DATA.raw,
            this.handles.scratch,
          ),
        );
        const rawCell = this.runtime.view(this.handles.scratch, 8).getBigUint64(0, true);
        this.runtime.view(this.handles.scratch + 8, 4).setUint32(0, 0, true);
        assertSuccess(
          'ghostty_cell_get(wide)',
          this.runtime.call('ghostty_cell_get', rawCell, RAW_CELL_DATA.wide, this.handles.scratch + 8),
        );
        wide = this.runtime.view(this.handles.scratch + 8, 4).getUint32(0, true);
      }
      const selected = this.getCellBool(cellsIterator, CELL_DATA.selected);
      const styleView = this.runtime.view(this.handles.style, styleSize);
      if (styleView.getUint8(styleFields.inverse!.offset) !== 0) {
        [foreground, background] = [background, foreground];
      }
      if (styleView.getUint8(styleFields.faint!.offset) !== 0) {
        foreground = blend(foreground, background);
      }
      cells.push({
        text,
        wide,
        foreground,
        background,
        bold: styleView.getUint8(styleFields.bold!.offset) !== 0,
        italic: styleView.getUint8(styleFields.italic!.offset) !== 0,
        invisible: styleView.getUint8(styleFields.invisible!.offset) !== 0,
        strikethrough: styleView.getUint8(styleFields.strikethrough!.offset) !== 0,
        overline: styleView.getUint8(styleFields.overline!.offset) !== 0,
        underline: styleView.getInt32(styleFields.underline!.offset, true) !== 0,
        selected,
      });
    }
    while (cells.length < cols) cells.push(this.emptyCell(defaultForeground, defaultBackground));
    return {
      cells,
      text: cells
        .map((cell) => cell.text || ' ')
        .join('')
        .trimEnd(),
      isWrapContinuation,
      wrapsToNext,
    };
  }

  private getU16(data: number): number {
    this.runtime.bytes(this.handles.scratch, 2).fill(0);
    assertSuccess(
      'ghostty_render_state_get',
      this.runtime.call('ghostty_render_state_get', this.handles.renderState, data, this.handles.scratch),
    );
    return this.runtime.view(this.handles.scratch, 2).getUint16(0, true);
  }

  private getU32(data: number): number {
    this.runtime.bytes(this.handles.scratch, 4).fill(0);
    assertSuccess(
      'ghostty_render_state_get',
      this.runtime.call('ghostty_render_state_get', this.handles.renderState, data, this.handles.scratch),
    );
    return this.runtime.view(this.handles.scratch, 4).getUint32(0, true);
  }

  private getBool(data: number): boolean {
    this.runtime.bytes(this.handles.scratch, 1)[0] = 0;
    assertSuccess(
      'ghostty_render_state_get',
      this.runtime.call('ghostty_render_state_get', this.handles.renderState, data, this.handles.scratch),
    );
    return this.runtime.bytes(this.handles.scratch, 1)[0] !== 0;
  }

  private getColor(data: number, fallback: GhosttyColor): GhosttyColor {
    this.runtime.bytes(this.handles.scratch, 3).fill(0);
    const result = this.runtime.call(
      'ghostty_render_state_get',
      this.handles.renderState,
      data,
      this.handles.scratch,
    );
    return result === GHOSTTY_SUCCESS ? this.readColor(this.handles.scratch) : fallback;
  }

  private getRowBool(iterator: number, data: number): boolean {
    this.runtime.bytes(this.handles.scratch, 1)[0] = 0;
    return (
      this.runtime.call('ghostty_render_state_row_get', iterator, data, this.handles.scratch) ===
        GHOSTTY_SUCCESS && this.runtime.bytes(this.handles.scratch, 1)[0] !== 0
    );
  }

  private getCellU32(iterator: number, data: number): number {
    this.runtime.bytes(this.handles.scratch, 4).fill(0);
    const result = this.runtime.call(
      'ghostty_render_state_row_cells_get',
      iterator,
      data,
      this.handles.scratch,
    );
    return result === GHOSTTY_SUCCESS ? this.runtime.view(this.handles.scratch, 4).getUint32(0, true) : 0;
  }

  private getCellBool(iterator: number, data: number): boolean {
    this.runtime.bytes(this.handles.scratch, 1)[0] = 0;
    return (
      this.runtime.call('ghostty_render_state_row_cells_get', iterator, data, this.handles.scratch) ===
        GHOSTTY_SUCCESS && this.runtime.bytes(this.handles.scratch, 1)[0] !== 0
    );
  }

  private getCellColor(iterator: number, data: number, fallback: GhosttyColor): GhosttyColor {
    this.runtime.bytes(this.handles.scratch, 3).fill(0);
    const result = this.runtime.call(
      'ghostty_render_state_row_cells_get',
      iterator,
      data,
      this.handles.scratch,
    );
    return result === GHOSTTY_SUCCESS ? this.readColor(this.handles.scratch) : fallback;
  }

  private readColor(pointer: number): GhosttyColor {
    const bytes = this.runtime.bytes(pointer, 3);
    return { r: bytes[0] ?? 0, g: bytes[1] ?? 0, b: bytes[2] ?? 0 };
  }

  private emptyCell(foreground: GhosttyColor, background: GhosttyColor): GhosttyCell {
    return {
      text: '',
      wide: 0,
      foreground,
      background,
      bold: false,
      italic: false,
      invisible: false,
      strikethrough: false,
      overline: false,
      underline: false,
      selected: false,
    };
  }
}
