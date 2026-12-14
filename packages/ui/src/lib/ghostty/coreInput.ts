import {
  type GhosttyKeyboardLayoutMap,
  ghosttyConsumedMods,
  ghosttyKeyForCode,
  ghosttyUnshiftedCodepoint,
} from './keyCodes';
import type { GhosttyRuntime } from './runtime';
import { GHOSTTY_SUCCESS, readGhosttyString, type GhosttyHandles } from './coreHandles';

const encoder = new TextEncoder();

export type GhosttyKeyInput = Pick<KeyboardEvent,
  'key' | 'code' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'isComposing' | 'repeat' | 'getModifierState'>;

export interface GhosttyMouseInput {
  readonly action: 'press' | 'release' | 'motion';
  readonly button: number | null;
  readonly mods: number;
  readonly x: number;
  readonly y: number;
  readonly screenWidth: number;
  readonly screenHeight: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly paddingLeft: number;
  readonly paddingRight: number;
  readonly paddingTop: number;
  readonly paddingBottom: number;
  readonly anyButtonPressed: boolean;
}

type InputHandles = Pick<GhosttyHandles,
  'runtime' | 'terminal' | 'scratch' | 'keyEncoder' | 'keyEvent' | 'mouseEncoder' | 'mouseEvent'
>;

export class GhosttyInput {
  private readonly runtime: GhosttyRuntime;

  constructor(private readonly handles: InputHandles) {
    this.runtime = handles.runtime;
  }

  encodeKey(event: GhosttyKeyInput, platform: string, action: 'press' | 'release', layoutMap: GhosttyKeyboardLayoutMap | undefined): string {
    this.runtime.call('ghostty_key_encoder_setopt_from_terminal', this.handles.keyEncoder, this.handles.terminal);
    this.runtime.call(
      'ghostty_key_event_set_action',
      this.handles.keyEvent,
      action === 'release' ? 0 : event.repeat ? 2 : 1,
    );
    this.runtime.call('ghostty_key_event_set_key', this.handles.keyEvent, ghosttyKeyForCode(event.code));
    const mods =
      (event.shiftKey ? 1 : 0) |
      (event.ctrlKey ? 1 << 1 : 0) |
      (event.altKey ? 1 << 2 : 0) |
      (event.metaKey ? 1 << 3 : 0) |
      (event.getModifierState('CapsLock') ? 1 << 4 : 0) |
      (event.getModifierState('NumLock') ? 1 << 5 : 0);
    this.runtime.call('ghostty_key_event_set_mods', this.handles.keyEvent, mods);
    this.runtime.call(
      'ghostty_key_event_set_consumed_mods',
      this.handles.keyEvent,
      ghosttyConsumedMods(event, layoutMap, /mac/i.test(platform)),
    );
    this.runtime.call('ghostty_key_event_set_composing', this.handles.keyEvent, event.isComposing ? 1 : 0);
    this.runtime.call(
      'ghostty_key_event_set_unshifted_codepoint',
      this.handles.keyEvent,
      ghosttyUnshiftedCodepoint(event, layoutMap),
    );

    const text = event.key.length === 1 ? event.key : '';
    const textBytes = encoder.encode(text);
    const textPointer = textBytes.length === 0 ? 0 : this.runtime.alloc(textBytes.length);
    if (textPointer !== 0) this.runtime.bytes(textPointer, textBytes.length).set(textBytes);
    this.runtime.call('ghostty_key_event_set_utf8', this.handles.keyEvent, textPointer, textBytes.length);

    try {
      return readGhosttyString(this.runtime, (output, size, written) =>
        this.runtime.call('ghostty_key_encoder_encode', this.handles.keyEncoder, this.handles.keyEvent, output, size, written),
      );
    } finally {
      this.runtime.free(textPointer, textBytes.length);
    }
  }

  encodePaste(data: string): string {
    const input = encoder.encode(data);
    if (input.length === 0) return '';
    const inputPointer = this.runtime.alloc(input.length);
    this.runtime.bytes(inputPointer, input.length).set(input);
    this.runtime.bytes(this.handles.scratch, 1)[0] = 0;
    const bracketed =
      this.runtime.call('ghostty_terminal_mode_get', this.handles.terminal, 2004, this.handles.scratch) ===
        GHOSTTY_SUCCESS && this.runtime.bytes(this.handles.scratch, 1)[0] !== 0;
    try {
      return readGhosttyString(this.runtime, (output, size, written) =>
        this.runtime.call('ghostty_paste_encode', inputPointer, input.length, bracketed ? 1 : 0, output, size, written),
      );
    } finally {
      this.runtime.free(inputPointer, input.length);
    }
  }

  encodeMouse(input: GhosttyMouseInput): string {
    this.runtime.call(
      'ghostty_mouse_encoder_setopt_from_terminal',
      this.handles.mouseEncoder,
      this.handles.terminal,
    );

    const sizeLayout = this.runtime.layout('GhosttyMouseEncoderSize');
    const size = this.runtime.alloc(sizeLayout.size);
    for (const [field, value] of [
      ['size', sizeLayout.size],
      ['screen_width', input.screenWidth],
      ['screen_height', input.screenHeight],
      ['cell_width', input.cellWidth],
      ['cell_height', input.cellHeight],
      ['padding_top', input.paddingTop],
      ['padding_bottom', input.paddingBottom],
      ['padding_right', input.paddingRight],
      ['padding_left', input.paddingLeft],
    ] as const) {
      this.runtime.setField(size, 'GhosttyMouseEncoderSize', field, Math.max(0, Math.round(value)));
    }
    this.runtime.call('ghostty_mouse_encoder_setopt', this.handles.mouseEncoder, 2, size);
    this.runtime.free(size, sizeLayout.size);

    this.runtime.bytes(this.handles.scratch, 1)[0] = input.anyButtonPressed ? 1 : 0;
    this.runtime.call('ghostty_mouse_encoder_setopt', this.handles.mouseEncoder, 3, this.handles.scratch);
    this.runtime.bytes(this.handles.scratch, 1)[0] = 1;
    this.runtime.call('ghostty_mouse_encoder_setopt', this.handles.mouseEncoder, 4, this.handles.scratch);

    this.runtime.call(
      'ghostty_mouse_event_set_action',
      this.handles.mouseEvent,
      input.action === 'press' ? 0 : input.action === 'release' ? 1 : 2,
    );
    if (input.button === null) {
      this.runtime.call('ghostty_mouse_event_clear_button', this.handles.mouseEvent);
    } else {
      this.runtime.call('ghostty_mouse_event_set_button', this.handles.mouseEvent, input.button);
    }
    this.runtime.call('ghostty_mouse_event_set_mods', this.handles.mouseEvent, input.mods);
    const positionLayout = this.runtime.layout('GhosttyMousePosition');
    const position = this.runtime.alloc(positionLayout.size);
    const positionView = this.runtime.view(position, positionLayout.size);
    positionView.setFloat32(positionLayout.fields.x!.offset, input.x, true);
    positionView.setFloat32(positionLayout.fields.y!.offset, input.y, true);
    this.runtime.call('ghostty_mouse_event_set_position', this.handles.mouseEvent, position);
    this.runtime.free(position, positionLayout.size);

    return readGhosttyString(this.runtime, (output, size, written) =>
      this.runtime.call('ghostty_mouse_encoder_encode', this.handles.mouseEncoder, this.handles.mouseEvent, output, size, written),
    );
  }
}
