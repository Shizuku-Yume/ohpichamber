import type { GhosttyRuntime } from './runtime';
import { assertSuccess, GHOSTTY_SUCCESS, readGhosttyString, type GhosttyHandles } from './coreHandles';

const SELECTION_FORMAT_OPTIONS_SIZE = 16;

export interface GhosttySelectionRange {
  readonly viewport: {
    readonly start: { readonly x: number; readonly y: number };
    readonly end: { readonly x: number; readonly y: number };
  };
  readonly screen: {
    readonly start: { readonly x: number; readonly y: number };
    readonly end: { readonly x: number; readonly y: number };
  };
}

export interface GhosttyPointInput {
  readonly x: number;
  readonly y: number;
  readonly tag?: 1 | 2;
}

type SelectionHandles = Pick<GhosttyHandles, 'runtime' | 'terminal'>;

export class GhosttySelection {
  private readonly runtime: GhosttyRuntime;

  constructor(private readonly handles: SelectionHandles) {
    this.runtime = handles.runtime;
  }

  setSelection(anchor: GhosttyPointInput, end: GhosttyPointInput): void {
    const selectionLayout = this.runtime.layout('GhosttySelection');
    const gridRefSize = this.runtime.layout('GhosttyGridRef').size;
    const selection = this.runtime.alloc(selectionLayout.size);
    let start = 0;
    let endRef = 0;
    try {
      this.runtime.setField(selection, 'GhosttySelection', 'size', selectionLayout.size);
      start = this.gridRef(anchor.x, anchor.y, anchor.tag ?? 1);
      endRef = this.gridRef(end.x, end.y, end.tag ?? 1);
      const startField = selectionLayout.fields.start!;
      const endField = selectionLayout.fields.end!;
      this.runtime
        .bytes(selection + startField.offset, startField.size)
        .set(this.runtime.bytes(start, startField.size));
      this.runtime
        .bytes(selection + endField.offset, endField.size)
        .set(this.runtime.bytes(endRef, endField.size));
      this.runtime.call('ghostty_terminal_set', this.handles.terminal, 21, selection);
    } finally {
      this.runtime.free(start, gridRefSize);
      this.runtime.free(endRef, gridRefSize);
      this.runtime.free(selection, selectionLayout.size);
    }
  }

  selectAll(): void {
    const layout = this.runtime.layout('GhosttySelection');
    const selection = this.runtime.alloc(layout.size);
    this.runtime.setField(selection, 'GhosttySelection', 'size', layout.size);
    if (
      this.runtime.call('ghostty_terminal_select_all', this.handles.terminal, selection) === GHOSTTY_SUCCESS
    ) {
      this.runtime.call('ghostty_terminal_set', this.handles.terminal, 21, selection);
    }
    this.runtime.free(selection, layout.size);
  }

  selectWord(col: number, row: number): GhosttySelectionRange | null {
    return this.selectAt(
      'GhosttyTerminalSelectWordOptions',
      'ghostty_terminal_select_word',
      col,
      row,
    );
  }

  selectLine(col: number, row: number): GhosttySelectionRange | null {
    return this.selectAt(
      'GhosttyTerminalSelectLineOptions',
      'ghostty_terminal_select_line',
      col,
      row,
    );
  }

  hyperlinkAt(col: number, row: number): string | null {
    const ref = this.gridRef(col, row);
    try {
      return readGhosttyString(this.runtime, (output, size, written) =>
        this.runtime.call('ghostty_grid_ref_hyperlink_uri', ref, output, size, written),
      ) || null;
    } finally {
      this.runtime.free(ref, this.runtime.layout('GhosttyGridRef').size);
    }
  }

  clearSelection(): void {
    this.runtime.call('ghostty_terminal_set', this.handles.terminal, 21, 0);
  }

  selectionText(): string {
    const options = this.runtime.alloc(SELECTION_FORMAT_OPTIONS_SIZE);
    const optionsView = this.runtime.view(options, SELECTION_FORMAT_OPTIONS_SIZE);
    optionsView.setUint32(0, SELECTION_FORMAT_OPTIONS_SIZE, true);
    optionsView.setUint32(4, 0, true);
    optionsView.setUint8(8, 1);
    optionsView.setUint8(9, 1);
    optionsView.setUint32(12, 0, true);
    try {
      return readGhosttyString(this.runtime, (output, size, written) =>
        this.runtime.call('ghostty_terminal_selection_format_buf', this.handles.terminal, options, output, size, written),
      );
    } finally {
      this.runtime.free(options, SELECTION_FORMAT_OPTIONS_SIZE);
    }
  }

  viewportPointToScreen(col: number, row: number): { x: number; y: number } | null {
    return this.convertPoint(col, row, 1, 2);
  }

  screenPointToViewport(col: number, row: number): { x: number; y: number } | null {
    return this.convertPoint(col, row, 2, 1);
  }

  private convertPoint(
    col: number,
    row: number,
    fromTag: 1 | 2,
    toTag: 1 | 2,
  ): { x: number; y: number } | null {
    const ref = this.gridRef(col, row, fromTag);
    const point = this.pointFromGridRef(ref, toTag);
    this.runtime.free(ref, this.runtime.layout('GhosttyGridRef').size);
    return point;
  }

  private gridRef(col: number, row: number, tag: 1 | 2 = 1): number {
    const pointLayout = this.runtime.layout('GhosttyPoint');
    const point = this.runtime.alloc(pointLayout.size);
    this.runtime.setField(point, 'GhosttyPoint', 'tag', tag);
    const pointValue = pointLayout.fields.value!;
    const valueOffset = pointValue.offset;
    const view = this.runtime.view(point + valueOffset, pointValue.size);
    view.setUint16(0, Math.max(0, col), true);
    view.setUint32(4, Math.max(0, row), true);
    const gridRefSize = this.runtime.layout('GhosttyGridRef').size;
    const gridRef = this.runtime.alloc(gridRefSize);
    this.runtime.setField(gridRef, 'GhosttyGridRef', 'size', gridRefSize);
    const result = this.runtime.call('ghostty_terminal_grid_ref', this.handles.terminal, point, gridRef);
    this.runtime.free(point, pointLayout.size);
    if (result !== GHOSTTY_SUCCESS) {
      this.runtime.free(gridRef, gridRefSize);
      assertSuccess('ghostty_terminal_grid_ref', result);
    }
    return gridRef;
  }

  private selectAt(
    optionsName: 'GhosttyTerminalSelectWordOptions' | 'GhosttyTerminalSelectLineOptions',
    operation: 'ghostty_terminal_select_word' | 'ghostty_terminal_select_line',
    col: number,
    row: number,
  ): GhosttySelectionRange | null {
    const optionsLayout = this.runtime.layout(optionsName);
    const selectionLayout = this.runtime.layout('GhosttySelection');
    const options = this.runtime.alloc(optionsLayout.size);
    let ref = 0;
    let selection = 0;
    let range: GhosttySelectionRange | null = null;
    try {
      this.runtime.setField(options, optionsName, 'size', optionsLayout.size);
      ref = this.gridRef(col, row);
      const refField = optionsLayout.fields.ref!;
      this.runtime
        .bytes(options + refField.offset, refField.size)
        .set(this.runtime.bytes(ref, refField.size));
      selection = this.runtime.alloc(selectionLayout.size);
      this.runtime.setField(selection, 'GhosttySelection', 'size', selectionLayout.size);
      const result = this.runtime.call(operation, this.handles.terminal, options, selection);
      if (result === GHOSTTY_SUCCESS) {
        const start = selection + selectionLayout.fields.start!.offset;
        const end = selection + selectionLayout.fields.end!.offset;
        const viewportStart = this.pointFromGridRef(start, 1);
        const viewportEnd = this.pointFromGridRef(end, 1);
        const screenStart = this.pointFromGridRef(start, 2);
        const screenEnd = this.pointFromGridRef(end, 2);
        if (viewportStart && viewportEnd && screenStart && screenEnd) {
          range = {
            viewport: { start: viewportStart, end: viewportEnd },
            screen: { start: screenStart, end: screenEnd },
          };
        }
        this.runtime.call('ghostty_terminal_set', this.handles.terminal, 21, selection);
      }
    } finally {
      this.runtime.free(selection, selectionLayout.size);
      this.runtime.free(ref, this.runtime.layout('GhosttyGridRef').size);
      this.runtime.free(options, optionsLayout.size);
    }
    return range;
  }

  private pointFromGridRef(ref: number, tag: 1 | 2): { x: number; y: number } | null {
    const coordinateLayout = this.runtime.layout('GhosttyPointCoordinate');
    const coordinate = this.runtime.alloc(coordinateLayout.size);
    const result = this.runtime.call(
      'ghostty_terminal_point_from_grid_ref',
      this.handles.terminal,
      ref,
      tag,
      coordinate,
    );
    const point =
      result === GHOSTTY_SUCCESS
        ? {
            x: this.runtime.readField(coordinate, 'GhosttyPointCoordinate', 'x'),
            y: this.runtime.readField(coordinate, 'GhosttyPointCoordinate', 'y'),
          }
        : null;
    this.runtime.free(coordinate, coordinateLayout.size);
    return point;
  }
}
