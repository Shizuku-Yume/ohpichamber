import type { GhosttyTerminalCore } from './core';
import type { GhosttyTerminalSurfaceOptions } from './surface';
import type { SurfacePointer } from './surfacePointer';
import type { SurfaceScrollbar } from './surfaceScrollbar';
import {
  encodeMacLineShortcut,
  isMacPlatform,
  isTerminalAltGraphText,
  isTerminalCompositionCommitInput,
  isTerminalCompositionKey,
  isTerminalCopyShortcut,
  isTerminalMacAppShortcut,
  isTerminalPasteShortcut,
  isTerminalZoomShortcut,
  terminalViewportScrollShortcut,
} from './surfaceKeys';

function primeTerminalCopyInput(
  input: Pick<HTMLTextAreaElement, 'value' | 'select'>,
  selection: string,
): void {
  input.value = selection;
  input.select();
}

function clearPrimedTerminalCopyInput(
  input: Pick<HTMLTextAreaElement, 'value'>,
  primedSelection: string,
  restingValue: string,
): void {
  if (primedSelection.length === 0 || input.value !== primedSelection) return;
  input.value = restingValue;
}

function terminalRestingInputValue(userAgent: string): string {
  return /Android/i.test(userAgent) ? ' ' : '';
}

interface TerminalCopyEventResult {
  readonly preventDefault: boolean;
  readonly claimWriteFallback: boolean;
}

function applyTerminalCopyEvent(
  selection: string,
  clipboardData: { setData: (type: string, data: string) => void } | null | undefined,
): TerminalCopyEventResult {
  if (selection.length === 0 || !clipboardData) {
    return { preventDefault: false, claimWriteFallback: false };
  }
  clipboardData.setData('text/plain', selection);
  return { preventDefault: true, claimWriteFallback: true };
}

const SHORTCUT_PASTE_ECHO_MS = 1000;

export class TerminalPasteArbiter {
  private token = 0;
  private owedNativePastes = 0;
  private lastShortcutReadAt = 0;

  beginRead(): number {
    return ++this.token;
  }

  settleRead(token: number, owesNativePaste: boolean, now: number): boolean {
    if (this.token !== token) return false;
    this.token += 1;
    if (owesNativePaste) {
      this.expireOwedPastes(now);
      this.owedNativePastes += 1;
      this.lastShortcutReadAt = now;
    }
    return true;
  }

  settleNativePaste(now: number): boolean {
    this.token += 1;
    this.expireOwedPastes(now);
    if (this.owedNativePastes === 0) return true;
    this.owedNativePastes -= 1;
    return false;
  }

  private expireOwedPastes(now: number): void {
    if (now - this.lastShortcutReadAt > SHORTCUT_PASTE_ECHO_MS) this.owedNativePastes = 0;
  }
}

export class SurfaceInput {
  private disposed = false;
  private compositionInputToSuppress: string | null = null;
  private compositionSuppressionTimer: number | null = null;
  private composing = false;
  private readonly suppressedKeyCodes = new Set<string>();
  private readonly pasteArbiter = new TerminalPasteArbiter();
  private copyShortcutToken = 0;
  private clearSelectionAfterCopy = false;
  private primedCopySelection = '';
  private readonly restingInputValue = terminalRestingInputValue(navigator.userAgent);

  constructor(
    private readonly input: HTMLTextAreaElement,
    private readonly core: GhosttyTerminalCore,
    private readonly options: GhosttyTerminalSurfaceOptions,
    private readonly pointer: SurfacePointer,
    private readonly scroller: SurfaceScrollbar,
    private readonly onFocusChange: (focused: boolean) => void,
    private readonly showPreedit: (text: string) => void,
  ) {
    this.resetInput();
    this.input.addEventListener('keydown', this.onKeyDown);
    this.input.addEventListener('keyup', this.onKeyUp);
    this.input.addEventListener('focus', this.onFocus);
    this.input.addEventListener('blur', this.onBlur);
    this.input.addEventListener('input', this.onInput);
    this.input.addEventListener('paste', this.onPaste);
    this.input.addEventListener('copy', this.onCopyEvent);
    this.input.addEventListener('compositionstart', this.onCompositionStart);
    this.input.addEventListener('compositionupdate', this.onCompositionUpdate);
    this.input.addEventListener('compositionend', this.onCompositionEnd);
  }

  dispose(): void {
    this.disposed = true;
    this.clearCompositionInputSuppression();
    this.input.removeEventListener('keydown', this.onKeyDown);
    this.input.removeEventListener('keyup', this.onKeyUp);
    this.input.removeEventListener('focus', this.onFocus);
    this.input.removeEventListener('blur', this.onBlur);
    this.input.removeEventListener('input', this.onInput);
    this.input.removeEventListener('paste', this.onPaste);
    this.input.removeEventListener('copy', this.onCopyEvent);
    this.input.removeEventListener('compositionstart', this.onCompositionStart);
    this.input.removeEventListener('compositionupdate', this.onCompositionUpdate);
    this.input.removeEventListener('compositionend', this.onCompositionEnd);
  }

  async pasteFromClipboard(
    readText: () => Promise<string>,
    isCurrent: () => boolean = () => true,
  ): Promise<void> {
    const token = this.pasteArbiter.beginRead();
    const text = await readText();
    if (this.disposed || !isCurrent()) return;
    if (!this.pasteArbiter.settleRead(token, false, performance.now())) return;
    if (text.length === 0) return;
    const encoded = this.core.encodePaste(text);
    if (encoded.length > 0) this.options.onData(encoded);
  }

  private readonly onKeyDown = (event: KeyboardEvent) => {
    this.pointer.cancelMiddleClickPaste();
    this.restoreRestingCaret();
    this.pointer.updateLinkModifier(event);
    if (isTerminalAltGraphText(event) || this.options.beforeKey?.(event) === false) {
      this.suppressedKeyCodes.add(event.code);
      return;
    }
    if (isTerminalCopyShortcut(event) && this.pointer.hasSelection()) {
      const selection = this.pointer.getSelection();
      this.primeCopy(selection);
      if (event.shiftKey) {
        event.preventDefault();
        document.execCommand('copy');
      } else {
        this.clearSelectionAfterCopy = !event.shiftKey && !isMacPlatform(navigator.platform);
        const clipboard = navigator.clipboard;
        if (clipboard) {
          const token = ++this.copyShortcutToken;
          void Promise.resolve().then(() => {
            if (this.disposed || this.copyShortcutToken !== token) return;
            void clipboard.writeText(selection).then(
              () => {
                if (this.disposed || this.copyShortcutToken !== token) return;
                if (this.clearSelectionAfterCopy) {
                  this.clearSelectionAfterCopy = false;
                  this.pointer.clearSelection();
                }
              },
              () => {
                if (this.copyShortcutToken === token) {
                  this.clearSelectionAfterCopy = false;
                }
              },
            );
          });
        }
      }
      this.suppressedKeyCodes.add(event.code);
      return;
    }
    if (isTerminalPasteShortcut(event)) {
      this.suppressedKeyCodes.add(event.code);
      const clipboard = navigator.clipboard;
      if (clipboard) {
        const token = this.pasteArbiter.beginRead();
        void clipboard.readText().then(
          (text) => {
            if (this.disposed) return;
            if (!this.pasteArbiter.settleRead(token, text.length > 0, performance.now())) return;
            if (text.length > 0) this.options.onData(this.core.encodePaste(text));
          },
          () => {
            // Clipboard read denied; the native paste event remains the path.
          },
        );
      }
      return;
    }
    const compositionKey = isTerminalCompositionKey(event, this.composing);
    const lineShortcut = compositionKey ? null : encodeMacLineShortcut(event, navigator.platform);
    const viewportScroll = compositionKey ? null : terminalViewportScrollShortcut(event, navigator.platform);
    const shellShortcut = (lineShortcut !== null || viewportScroll !== null) && this.core.supportsShellShortcuts();
    if (lineShortcut !== null && shellShortcut) {
      this.suppressedKeyCodes.add(event.code);
      event.preventDefault();
      event.stopPropagation();
      this.options.onData(lineShortcut);
      return;
    }
    if (viewportScroll !== null && shellShortcut) {
      const state = this.scroller.readScrollbarState();
      if (state !== null) {
        const page = Math.max(1, state.len);
        this.scroller.scrollViewport({
          top: -state.offset,
          bottom: state.total - state.len - state.offset,
          'page-up': -page,
          'page-down': page,
        }[viewportScroll]);
      }
      this.suppressedKeyCodes.add(event.code);
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (isTerminalMacAppShortcut(event) || isTerminalZoomShortcut(event)) {
      this.suppressedKeyCodes.add(event.code);
      return;
    }
    if (compositionKey) return;
    this.clearPrimedCopy();
    const wordShortcut = this.core.encodeMacWordShortcut(event, navigator.platform);
    const data = wordShortcut ?? this.core.encodeKey(event, navigator.platform);
    if (data.length === 0) return;
    if (wordShortcut !== null) this.suppressedKeyCodes.add(event.code);
    else this.suppressedKeyCodes.delete(event.code);
    event.preventDefault();
    event.stopPropagation();
    this.options.onData(data);
  };

  private readonly onKeyUp = (event: KeyboardEvent) => {
    this.pointer.updateLinkModifier(event);
    if (this.suppressedKeyCodes.delete(event.code)) return;
    if (isTerminalCompositionKey(event, this.composing)) {
      return;
    }
    const data = this.core.encodeKey(event, navigator.platform, 'release');
    if (data.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    this.options.onData(data);
  };

  private readonly onFocus = () => {
    this.onFocusChange(true);
  };

  private readonly onBlur = () => {
    this.pointer.clearLinkModifier();
    this.onFocusChange(false);
  };

  private primeCopy(selection: string): void {
    if (this.composing) return;
    this.primedCopySelection = selection;
    if (selection.length === 0) {
      this.resetInput();
      return;
    }
    primeTerminalCopyInput(this.input, selection);
  }

  clearPrimedCopy(): void {
    clearPrimedTerminalCopyInput(this.input, this.primedCopySelection, this.restingInputValue);
    this.primedCopySelection = '';
  }

  private resetInput(): void {
    this.input.value = this.restingInputValue;
    const end = this.restingInputValue.length;
    if (end > 0) this.input.setSelectionRange(end, end);
  }

  private restoreRestingCaret(): void {
    const end = this.restingInputValue.length;
    if (end === 0 || this.input.value !== this.restingInputValue) return;
    if (this.input.selectionStart !== end || this.input.selectionEnd !== end) {
      this.input.setSelectionRange(end, end);
    }
  }

  private typedInput(): string {
    const value = this.input.value;
    const resting = this.restingInputValue;
    if (resting.length === 0) return value;
    const caret = this.input.selectionEnd;
    if (caret < value.length && value.slice(caret) === resting) return value.slice(0, caret);
    if (value.startsWith(resting)) return value.slice(resting.length);
    return value;
  }

  private readonly onCopyEvent = (event: ClipboardEvent) => {
    const fieldText = this.input.value === this.restingInputValue ? '' : this.input.value;
    const selection = this.pointer.hasSelection() ? this.pointer.getSelection() : fieldText;
    this.primeCopy(selection);
    const result = applyTerminalCopyEvent(selection, event.clipboardData);
    if (result.preventDefault) event.preventDefault();
    if (result.claimWriteFallback) {
      this.copyShortcutToken += 1;
      if (this.clearSelectionAfterCopy) {
        this.clearSelectionAfterCopy = false;
        this.pointer.clearSelection();
      }
    }
  };

  private readonly onPaste = (event: ClipboardEvent) => {
    event.preventDefault();
    if (this.pointer.consumesNativePaste(event.timeStamp)) return;
    const data = event.clipboardData?.getData('text/plain') ?? '';
    if (data.length === 0) return;
    if (!this.pasteArbiter.settleNativePaste(performance.now())) return;
    this.options.onData(this.core.encodePaste(data));
  };

  private readonly onCompositionStart = () => {
    this.clearPrimedCopy();
    this.clearCompositionInputSuppression();
    this.composing = true;
  };

  private readonly onCompositionUpdate = (event: CompositionEvent) => {
    this.showPreedit(event.data);
  };

  private readonly onCompositionEnd = (event: CompositionEvent) => {
    this.composing = false;
    this.showPreedit('');
    const data = this.typedInput() || event.data;
    if (data.length > 0) this.options.onData(data);
    this.resetInput();
    this.compositionInputToSuppress = data;
    this.compositionSuppressionTimer = window.setTimeout(() => {
      this.compositionInputToSuppress = null;
      this.compositionSuppressionTimer = null;
    }, 100);
  };

  private readonly onInput = (event: Event) => {
    // SAFETY: registered for the textarea's "input" event, which is dispatched as an InputEvent.
    const inputEvent = event as InputEvent;
    if (this.composing || inputEvent.isComposing) return;
    if (this.restingInputValue.length > 0 && inputEvent.inputType === 'deleteContentBackward') {
      this.clearCompositionInputSuppression();
      this.resetInput();
      this.sendBackspace();
      return;
    }
    const data = this.typedInput() || inputEvent.data || '';
    if (data === this.compositionInputToSuppress && isTerminalCompositionCommitInput(inputEvent)) {
      this.clearCompositionInputSuppression();
      this.resetInput();
      return;
    }
    this.clearCompositionInputSuppression();
    if (data.length > 0) this.options.onData(data);
    this.resetInput();
  };

  private sendBackspace(): void {
    const key = new KeyboardEvent('keydown', { key: 'Backspace', code: 'Backspace' });
    const data = this.core.encodeKey(key, navigator.platform)
      + this.core.encodeKey(key, navigator.platform, 'release');
    if (data.length > 0) this.options.onData(data);
  }

  private clearCompositionInputSuppression(): void {
    if (this.compositionSuppressionTimer !== null) {
      window.clearTimeout(this.compositionSuppressionTimer);
      this.compositionSuppressionTimer = null;
    }
    this.compositionInputToSuppress = null;
  }

}
