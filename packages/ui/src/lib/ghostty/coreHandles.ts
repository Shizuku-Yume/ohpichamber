import type { GhosttyRuntime } from './runtime';

export const GHOSTTY_SUCCESS = 0;
const GHOSTTY_OUT_OF_SPACE = -3;
const MAX_SCROLLBACK_ROWS = 10_000;

export function assertSuccess(operation: string, result: number): void {
  if (result !== GHOSTTY_SUCCESS) throw new Error(`${operation} failed with result ${result}`);
}

const decoder = new TextDecoder();

export function readGhosttyString(
  runtime: GhosttyRuntime,
  encode: (output: number, size: number, written: number) => number,
): string {
  const written = runtime.call('ghostty_wasm_alloc_usize');
  try {
    if (encode(0, 0, written) !== GHOSTTY_OUT_OF_SPACE) return '';
    const size = runtime.view(written, 4).getUint32(0, true);
    if (size === 0) return '';
    const output = runtime.alloc(size);
    try {
      if (encode(output, size, written) !== GHOSTTY_SUCCESS) return '';
      const length = runtime.view(written, 4).getUint32(0, true);
      return decoder.decode(runtime.bytes(output, length));
    } finally {
      runtime.free(output, size);
    }
  } finally {
    runtime.call('ghostty_wasm_free_usize', written);
  }
}

export class GhosttyHandles {
  private terminalSlot = 0;
  terminal = 0;
  private renderStateSlot = 0;
  renderState = 0;
  rowIteratorSlot = 0;
  rowCellsSlot = 0;
  private keyEncoderSlot = 0;
  keyEncoder = 0;
  private keyEventSlot = 0;
  keyEvent = 0;
  private mouseEncoderSlot = 0;
  mouseEncoder = 0;
  private mouseEventSlot = 0;
  mouseEvent = 0;
  ptyWriterId = 0;
  ptyWriter: ((data: string) => void) | null = null;
  scratch = 0;
  graphemes = 0;
  graphemeCapacity = 0;
  style = 0;
  scrollbar = 0;

  constructor(readonly runtime: GhosttyRuntime) {}

  initialize(cols: number, rows: number, onPtyData: (data: string) => void): void {
    const optionsSize = this.runtime.layout('GhosttyTerminalOptions').size;
    const options = this.runtime.alloc(optionsSize);
    this.runtime.setField(options, 'GhosttyTerminalOptions', 'cols', cols);
    this.runtime.setField(options, 'GhosttyTerminalOptions', 'rows', rows);
    this.runtime.setField(options, 'GhosttyTerminalOptions', 'max_scrollback', MAX_SCROLLBACK_ROWS);
    this.terminalSlot = this.runtime.allocOpaque();
    const terminalResult = this.runtime.call('ghostty_terminal_new', 0, this.terminalSlot, options);
    this.runtime.free(options, optionsSize);
    assertSuccess('ghostty_terminal_new', terminalResult);
    this.terminal = this.runtime.readPointer(this.terminalSlot);
    this.applyDefaultCursorBlink();
    this.ptyWriter = onPtyData;
    this.ptyWriterId = this.runtime.attachPtyWriter(this.terminal, onPtyData);

    this.renderStateSlot = this.runtime.allocOpaque();
    assertSuccess(
      'ghostty_render_state_new',
      this.runtime.call('ghostty_render_state_new', 0, this.renderStateSlot),
    );
    this.renderState = this.runtime.readPointer(this.renderStateSlot);

    this.rowIteratorSlot = this.runtime.allocOpaque();
    assertSuccess(
      'ghostty_render_state_row_iterator_new',
      this.runtime.call('ghostty_render_state_row_iterator_new', 0, this.rowIteratorSlot),
    );
    this.rowCellsSlot = this.runtime.allocOpaque();
    assertSuccess(
      'ghostty_render_state_row_cells_new',
      this.runtime.call('ghostty_render_state_row_cells_new', 0, this.rowCellsSlot),
    );

    this.keyEncoderSlot = this.runtime.allocOpaque();
    assertSuccess(
      'ghostty_key_encoder_new',
      this.runtime.call('ghostty_key_encoder_new', 0, this.keyEncoderSlot),
    );
    this.keyEncoder = this.runtime.readPointer(this.keyEncoderSlot);
    this.keyEventSlot = this.runtime.allocOpaque();
    assertSuccess(
      'ghostty_key_event_new',
      this.runtime.call('ghostty_key_event_new', 0, this.keyEventSlot),
    );
    this.keyEvent = this.runtime.readPointer(this.keyEventSlot);

    this.mouseEncoderSlot = this.runtime.allocOpaque();
    assertSuccess(
      'ghostty_mouse_encoder_new',
      this.runtime.call('ghostty_mouse_encoder_new', 0, this.mouseEncoderSlot),
    );
    this.mouseEncoder = this.runtime.readPointer(this.mouseEncoderSlot);
    this.mouseEventSlot = this.runtime.allocOpaque();
    assertSuccess(
      'ghostty_mouse_event_new',
      this.runtime.call('ghostty_mouse_event_new', 0, this.mouseEventSlot),
    );
    this.mouseEvent = this.runtime.readPointer(this.mouseEventSlot);

    this.scratch = this.runtime.alloc(16);
    const styleSize = this.runtime.layout('GhosttyStyle').size;
    this.style = this.runtime.alloc(styleSize);
    this.runtime.setField(this.style, 'GhosttyStyle', 'size', styleSize);
    this.scrollbar = this.runtime.alloc(this.runtime.layout('GhosttyTerminalScrollbar').size);
  }

  applyDefaultCursorBlink(): void {
    const blink = this.runtime.alloc(1);
    this.runtime.bytes(blink, 1)[0] = 1;
    this.runtime.call('ghostty_terminal_set', this.terminal, 23, blink);
    this.runtime.free(blink, 1);
  }

  dispose(): void {
    if (this.mouseEvent) this.runtime.call('ghostty_mouse_event_free', this.mouseEvent);
    if (this.mouseEncoder) this.runtime.call('ghostty_mouse_encoder_free', this.mouseEncoder);
    if (this.keyEvent) this.runtime.call('ghostty_key_event_free', this.keyEvent);
    if (this.keyEncoder) this.runtime.call('ghostty_key_encoder_free', this.keyEncoder);
    if (this.rowCellsSlot) {
      const cells = this.runtime.readPointer(this.rowCellsSlot);
      if (cells) this.runtime.call('ghostty_render_state_row_cells_free', cells);
    }
    if (this.rowIteratorSlot) {
      const iterator = this.runtime.readPointer(this.rowIteratorSlot);
      if (iterator) this.runtime.call('ghostty_render_state_row_iterator_free', iterator);
    }
    if (this.renderState) this.runtime.call('ghostty_render_state_free', this.renderState);
    if (this.terminal) {
      if (this.ptyWriterId) this.runtime.detachPtyWriter(this.terminal, this.ptyWriterId);
      this.runtime.call('ghostty_terminal_free', this.terminal);
    }
    if (this.style) this.runtime.free(this.style, this.runtime.layout('GhosttyStyle').size);
    if (this.scrollbar) {
      this.runtime.free(this.scrollbar, this.runtime.layout('GhosttyTerminalScrollbar').size);
    }
    if (this.scratch) this.runtime.free(this.scratch, 16);
    if (this.graphemes) this.runtime.free(this.graphemes, this.graphemeCapacity);
    for (const slot of [
      this.mouseEventSlot,
      this.mouseEncoderSlot,
      this.keyEventSlot,
      this.keyEncoderSlot,
      this.rowCellsSlot,
      this.rowIteratorSlot,
      this.renderStateSlot,
      this.terminalSlot,
    ]) {
      this.runtime.freeOpaque(slot);
    }
  }
}
