import type { TerminalReplaySize } from '@/lib/api/types';
import {
  GhosttyTerminalCore,
  type GhosttySnapshot,
  type GhosttyTheme,
} from './core';
import {
  measureGhosttyCell,
  renderGhosttySnapshot,
  terminalGridSize,
  type GhosttyCellMetrics,
} from './renderer';
import { observeTerminalViewport } from './hiddenBitmap';
import {
  ensureTerminalSymbolsFont,
  loadTerminalFontFamily,
  terminalFontFamily,
  terminalFontSize,
  type GhosttyTerminalFont,
} from './surfaceFonts';
import {
  CONTENT_PADDING,
  shouldBlinkTerminalCursor,
  terminalContentOriginY,
  type GhosttySelectionPosition,
} from './surfaceGrid';
import { SurfaceInput } from './surfaceInput';
import { SurfacePointer } from './surfacePointer';
import { SurfaceScrollbar } from './surfaceScrollbar';

export { DEFAULT_TERMINAL_FONT_FAMILY, loadTerminalFontFamily, terminalFontSize, type GhosttyTerminalFont } from './surfaceFonts';
export {
  shouldBlinkTerminalCursor,
  terminalContentOriginY,
  terminalGridCellAt,
  terminalLinkAtPositionWithRange,
  type GhosttyGridPoint,
  type GhosttySelectionPosition,
  type TerminalLinkWithRange,
} from './surfaceGrid';
export { TerminalPasteArbiter } from './surfaceInput';
export {
  encodeMacLineShortcut,
  isTerminalCopyShortcut,
  isTerminalMacAppShortcut,
  isTerminalPasteShortcut,
  isTerminalZoomShortcut,
  terminalViewportScrollShortcut,
  type TerminalViewportScroll,
} from './surfaceKeys';
export {
  advanceTerminalSelectionClickSequence,
  isTerminalLinkPointerGesture,
  resolveTerminalMouseData,
  terminalWheelArrowData,
  terminalWheelDeltaRows,
  type TerminalMouseDataResolution,
  type TerminalSelectionClickSequence,
  type TerminalWheelRows,
} from './surfaceMouse';
export { terminalScrollbarGeometry, terminalScrollbarOffsetAtPointer, type TerminalScrollbarGeometry } from './surfaceScrollbar';

const CURSOR_BLINK_INTERVAL_MS = 500;

export interface GhosttyTerminalSurfaceOptions {
  readonly theme: GhosttyTheme;
  readonly font?: GhosttyTerminalFont;
  readonly visible?: boolean;
  readonly labels: { readonly input: string; readonly scrollbar: string };
  readonly handleTouchPointer?: boolean;
  readonly onData: (data: string) => void;
  readonly onReply: (data: string) => void;
  readonly onResize: (cols: number, rows: number) => void;
  readonly onSelectionChange?: () => void;
  readonly onMiddleClickPaste?: () => void;
  readonly beforeKey?: (event: KeyboardEvent) => boolean;
  readonly onLinkActivate?: (text: string, event: MouseEvent) => void;
  readonly onContextMenu?: (event: MouseEvent) => void;
}

export class GhosttyTerminalSurface {
  readonly canvas: HTMLCanvasElement;
  readonly input: HTMLTextAreaElement;
  readonly preedit: HTMLDivElement;
  readonly scrollbar: HTMLDivElement;
  cols = 1;
  rows = 1;

  private readonly mount: HTMLElement;
  private readonly context: CanvasRenderingContext2D;
  private readonly core: GhosttyTerminalCore;
  private readonly options: GhosttyTerminalSurfaceOptions;
  private visible: boolean;
  private hasSize = false;
  private metrics: GhosttyCellMetrics;
  private fontFamily: string;
  private requestedFontFamily: string | undefined;
  private fontSize: number;
  private fontEpoch = 0;
  private pendingFontEpoch: number | null = null;
  private readonly viewportObserver: ReturnType<typeof observeTerminalViewport>;
  private readonly scroller: SurfaceScrollbar;
  private readonly pointer: SurfacePointer;
  private readonly keyboard: SurfaceInput;
  private snapshot: GhosttySnapshot | null = null;
  private frame = 0;
  private cursorTimer: number | null = null;
  private cursorOn = true;
  private renderedCursorY: number | null = null;
  private forceFullRender = true;
  private scrollbarDirty = true;
  private disposed = false;
  private resizeNotifyTimer: number | null = null;
  private originY = CONTENT_PADDING;
  private mountHeight = 0;
  private focused = false;
  private resizeNotified = false;
  private canvasConfigured = false;
  private theme: GhosttyTheme;
  private dprMedia: MediaQueryList | null = null;
  private readonly reducedMotionMedia = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  private inputLeft = -1;
  private inputTop = -1;

  private constructor(
    mount: HTMLElement,
    canvas: HTMLCanvasElement,
    input: HTMLTextAreaElement,
    preedit: HTMLDivElement,
    scrollbar: HTMLDivElement,
    scrollbarThumb: HTMLDivElement,
    context: CanvasRenderingContext2D,
    core: GhosttyTerminalCore,
    metrics: GhosttyCellMetrics,
    fontFamily: string,
    options: GhosttyTerminalSurfaceOptions,
  ) {
    this.mount = mount;
    this.canvas = canvas;
    this.input = input;
    this.preedit = preedit;
    this.scrollbar = scrollbar;
    this.context = context;
    this.core = core;
    this.metrics = metrics;
    this.options = options;
    this.visible = options.visible ?? true;
    this.theme = options.theme;
    this.fontFamily = fontFamily;
    this.requestedFontFamily = options.font?.family;
    this.fontSize = terminalFontSize(options.font?.size);
    this.scroller = new SurfaceScrollbar(scrollbar, scrollbarThumb, core, () => this.refresh());
    this.pointer = GhosttyTerminalSurface.connectPointer(this);
    this.stylePreedit();
    this.keyboard = new SurfaceInput(input, core, options, this.pointer, this.scroller, (focused) => {
      this.focused = focused;
      this.cursorOn = true;
      this.requestRender();
    }, (text) => this.showPreedit(text));
    this.viewportObserver = observeTerminalViewport(mount, canvas, () => this.visible, () => this.fit());
    this.watchDevicePixelRatio();
    this.reducedMotionMedia?.addEventListener('change', this.onReducedMotionChange);
    document.fonts.addEventListener('loadingdone', this.onFontsLoaded);
  }

  private static connectPointer(surface: GhosttyTerminalSurface): SurfacePointer {
    return new SurfacePointer(surface.canvas, surface.core, surface.options, {
      get metrics() { return surface.metrics; },
      get originY() { return surface.originY; },
      get cols() { return surface.cols; },
      get rows() { return surface.rows; },
      get snapshot() { return surface.snapshot; },
      focus: () => surface.focus(),
      scrollViewport: (delta) => surface.scroller.scrollViewport(delta),
      clearPrimedCopy: () => surface.keyboard.clearPrimedCopy(),
      invalidate: () => {
        surface.forceFullRender = true;
        surface.requestRender();
      },
    });
  }

  static async create(
    mount: HTMLElement,
    options: GhosttyTerminalSurfaceOptions,
  ): Promise<GhosttyTerminalSurface> {
    const canvas = document.createElement('canvas');
    canvas.className = 'oc-terminal-canvas';
    canvas.setAttribute('aria-hidden', 'true');

    const input = document.createElement('textarea');
    input.className = 'oc-terminal-input';
    input.setAttribute('aria-label', options.labels.input);
    input.setAttribute('autocorrect', 'off');
    input.autocapitalize = 'off';
    input.autocomplete = 'off';
    input.spellcheck = false;

    const preedit = document.createElement('div');
    preedit.className = 'oc-terminal-preedit';
    preedit.setAttribute('aria-hidden', 'true');
    preedit.hidden = true;

    const scrollbar = document.createElement('div');
    scrollbar.className = 'oc-terminal-scrollbar';
    scrollbar.setAttribute('role', 'scrollbar');
    scrollbar.setAttribute('aria-label', options.labels.scrollbar);
    scrollbar.setAttribute('aria-orientation', 'vertical');
    scrollbar.tabIndex = -1;
    scrollbar.hidden = true;
    const scrollbarThumb = document.createElement('div');
    scrollbarThumb.className = 'oc-terminal-scrollbar-thumb';
    scrollbar.append(scrollbarThumb);
    mount.replaceChildren(canvas, input, preedit, scrollbar);
    const initialRatio = window.devicePixelRatio || 1;
    if (options.visible === false) {
      canvas.width = 0;
    } else if (mount.clientWidth > 0 && mount.clientHeight > 0) {
      canvas.width = Math.max(1, Math.round(mount.clientWidth * initialRatio));
      canvas.height = Math.max(1, Math.round(mount.clientHeight * initialRatio));
    }

    const context = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
    if (!context) throw new Error('Canvas 2D is unavailable');
    context.fillStyle = `rgb(${options.theme.background.r}, ${options.theme.background.g}, ${options.theme.background.b})`;
    context.fillRect(0, 0, canvas.width, canvas.height);
    const fontSize = terminalFontSize(options.font?.size);
    try {
      await ensureTerminalSymbolsFont();
    } catch {
      // Metrics fall back to whichever faces are already available.
    }
    const fontFamily = await loadTerminalFontFamily(options.font?.family, fontSize);
    const metrics = measureGhosttyCell(context, fontSize, fontFamily);
    const grid = terminalGridSize(mount.clientWidth, mount.clientHeight, metrics, CONTENT_PADDING);
    const core = await GhosttyTerminalCore.create(
      grid.cols,
      grid.rows,
      metrics.width,
      metrics.height,
      options.theme,
      options.onReply,
    );
    const surface = new GhosttyTerminalSurface(
      mount,
      canvas,
      input,
      preedit,
      scrollbar,
      scrollbarThumb,
      context,
      core,
      metrics,
      fontFamily,
      options,
    );
    surface.fit();
    return surface;
  }

  setVisible(visible: boolean): void {
    if (this.disposed || this.visible === visible) return;
    this.visible = visible;
    this.cursorOn = true;
    this.forceFullRender = true;
    this.scrollbarDirty = true;
    if (!visible) {
      this.cancelRender();
      this.pointer.setSelectionAutoscroll(0);
      this.viewportObserver.recheck();
      return;
    }
    this.fit();
  }

  write(data: string): void {
    if (this.disposed) return;
    this.core.write(data);
    this.pointer.synchronizeMouseTrackingState();
    this.cursorOn = true;
    this.scrollbarDirty = true;
    this.requestRender();
  }

  /**
   * Replays shell output at each historical PTY size before fitting the view.
   */
  resetAndWrite(data: string, sizes: readonly TerminalReplaySize[] = []): void {
    if (this.disposed) return;
    this.pointer.resetMouseMotion();
    let cols = this.cols;
    let rows = this.rows;
    const resize = (size: { readonly cols: number; readonly rows: number }) => {
      if (size.cols === cols && size.rows === rows) return;
      this.core.resize(size.cols, size.rows, this.metrics.width, this.metrics.height);
      cols = size.cols;
      rows = size.rows;
    };
    try {
      const firstSize = sizes[0]?.offset === 0 ? sizes[0] : undefined;
      if (firstSize) resize(firstSize);
      this.core.resetAndReplay(() => {
        let offset = 0;
        for (const size of sizes) {
          if (size.offset > offset) this.core.write(data.slice(offset, size.offset));
          resize(size);
          offset = size.offset;
        }
        this.core.write(data.slice(offset));
      });
    } finally {
      resize({ cols: this.cols, rows: this.rows });
    }
    this.pointer.synchronizeMouseTrackingState();
    this.cursorOn = true;
    this.forceFullRender = true;
    this.scrollbarDirty = true;
    this.requestRender();
  }

  setTheme(theme: GhosttyTheme): void {
    if (this.disposed) return;
    this.theme = theme;
    this.core.setTheme(theme);
    this.stylePreedit();
    this.forceFullRender = true;
    this.requestRender();
  }

  async setFont(font: GhosttyTerminalFont): Promise<void> {
    if (this.disposed) return;
    const fontSize = terminalFontSize(font.size);
    const epoch = ++this.fontEpoch;
    this.pendingFontEpoch = epoch;
    const fontFamily = await loadTerminalFontFamily(font.family, fontSize);
    if (this.disposed || epoch !== this.fontEpoch) return;
    this.pendingFontEpoch = null;
    this.fontFamily = fontFamily;
    this.requestedFontFamily = font.family;
    this.fontSize = fontSize;
    this.applyFontMetrics();
  }

  private applyFontMetrics(): void {
    this.metrics = measureGhosttyCell(this.context, this.fontSize, this.fontFamily);
    this.core.resize(this.cols, this.rows, this.metrics.width, this.metrics.height);
    this.stylePreedit();
    this.inputLeft = -1;
    this.inputTop = -1;
    this.forceFullRender = true;
    this.scrollbarDirty = true;
    this.fit();
    this.requestRender();
  }

  private readonly onReducedMotionChange = () => {
    if (this.disposed) return;
    this.cursorOn = true;
    this.requestRender();
  };

  private readonly onFontsLoaded = () => {
    if (this.disposed) return;
    if (this.pendingFontEpoch !== null) return;
    const fontFamily = terminalFontFamily(this.requestedFontFamily);
    if (fontFamily !== this.fontFamily) {
      this.fontFamily = fontFamily;
      this.applyFontMetrics();
      return;
    }
    const metrics = measureGhosttyCell(this.context, this.fontSize, this.fontFamily);
    if (
      metrics.width === this.metrics.width &&
      metrics.height === this.metrics.height &&
      metrics.baseline === this.metrics.baseline
    ) {
      return;
    }
    this.applyFontMetrics();
  };

  fit(): boolean {
    if (this.disposed || !this.visible) return false;
    const width = this.mount.clientWidth;
    const height = this.mount.clientHeight;
    if (width <= 0 || height <= 0) {
      this.hasSize = false;
      this.forceFullRender = true;
      this.cancelRender();
      return false;
    }
    this.hasSize = true;
    const ratio = window.devicePixelRatio || 1;
    const pixelWidth = Math.max(1, Math.round(width * ratio));
    const pixelHeight = Math.max(1, Math.round(height * ratio));
    let shouldRender = false;
    if (
      this.canvas.width !== pixelWidth ||
      this.canvas.height !== pixelHeight ||
      !this.canvasConfigured
    ) {
      this.canvas.width = pixelWidth;
      this.canvas.height = pixelHeight;
      this.context.setTransform(ratio, 0, 0, ratio, 0, 0);
      this.canvasConfigured = true;
      this.forceFullRender = true;
      this.scrollbarDirty = true;
      shouldRender = true;
    }
    const grid = terminalGridSize(width, height, this.metrics, CONTENT_PADDING);
    this.mountHeight = height;
    if (grid.cols !== this.cols || grid.rows !== this.rows || !this.resizeNotified) {
      this.cols = grid.cols;
      this.rows = grid.rows;
      this.core.resize(grid.cols, grid.rows, this.metrics.width, this.metrics.height);
      this.notifyResize();
      this.forceFullRender = true;
      this.scrollbarDirty = true;
      shouldRender = true;
    }
    if (shouldRender || this.forceFullRender) this.renderFrame();
    return true;
  }

  private notifyResize(): void {
    this.resizeNotified = true;
    if (this.resizeNotifyTimer !== null) window.clearTimeout(this.resizeNotifyTimer);
    this.resizeNotifyTimer = window.setTimeout(() => {
      this.resizeNotifyTimer = null;
      if (!this.disposed) this.options.onResize(this.cols, this.rows);
    }, 150);
  }

  focus(): void {
    if (this.disposed || !this.visible) return;
    this.input.focus({ preventScroll: true });
  }

  pasteFromClipboard(readText: () => Promise<string>, isCurrent?: () => boolean): Promise<void> {
    return this.keyboard.pasteFromClipboard(readText, isCurrent);
  }

  hasSelection(): boolean {
    return this.pointer.hasSelection();
  }

  getSelection(): string {
    return this.pointer.getSelection();
  }

  getSelectionPosition(): GhosttySelectionPosition | null {
    return this.pointer.getSelectionPosition();
  }

  getSelectionEndClientRect(): { readonly right: number; readonly bottom: number } | null {
    return this.pointer.getSelectionEndClientRect();
  }

  clearSelection(): void {
    this.pointer.clearSelection();
  }

  scrollToBottom(): void {
    this.core.scrollToBottom();
    this.forceFullRender = true;
    this.scrollbarDirty = true;
    this.requestRender();
  }

  isAtBottom(): boolean {
    return this.core.isViewportActive();
  }

  refresh(): void {
    if (this.disposed) return;
    this.forceFullRender = true;
    this.scrollbarDirty = true;
    this.requestRender();
  }

  scrollLines(deltaRows: number): void {
    if (this.disposed) return;
    this.scroller.scrollViewport(deltaRows);
  }

  selectWordAt(clientX: number, clientY: number): boolean {
    return this.pointer.selectWordAt(clientX, clientY);
  }

  extendSelectionTo(clientX: number, clientY: number): void {
    this.pointer.extendSelectionTo(clientX, clientY);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.viewportObserver.disconnect();
    document.fonts.removeEventListener('loadingdone', this.onFontsLoaded);
    this.dprMedia?.removeEventListener('change', this.onDevicePixelRatioChange);
    this.dprMedia = null;
    this.reducedMotionMedia?.removeEventListener('change', this.onReducedMotionChange);
    this.pointer.dispose();
    this.keyboard.dispose();
    this.scroller.dispose();
    if (this.resizeNotifyTimer !== null) {
      window.clearTimeout(this.resizeNotifyTimer);
      this.resizeNotifyTimer = null;
      this.options.onResize(this.cols, this.rows);
    }
    this.cancelRender();
    this.core.dispose();
    if (
      this.canvas.parentElement === this.mount ||
      this.input.parentElement === this.mount ||
      this.preedit.parentElement === this.mount ||
      this.scrollbar.parentElement === this.mount
    ) {
      this.canvas.remove();
      this.input.remove();
      this.preedit.remove();
      this.scrollbar.remove();
    }
  }

  private readonly onDevicePixelRatioChange = () => {
    this.watchDevicePixelRatio();
    this.fit();
  };

  private watchDevicePixelRatio(): void {
    this.dprMedia?.removeEventListener('change', this.onDevicePixelRatioChange);
    this.dprMedia = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    this.dprMedia.addEventListener('change', this.onDevicePixelRatioChange);
  }

  private requestRender(): void {
    if (this.disposed || !this.visible || !this.hasSize || this.frame !== 0) return;
    this.frame = window.requestAnimationFrame(() => {
      this.frame = 0;
      this.renderFrame();
    });
  }

  private cancelRender(): void {
    if (this.frame !== 0) {
      window.cancelAnimationFrame(this.frame);
      this.frame = 0;
    }
    if (this.cursorTimer !== null) {
      window.clearTimeout(this.cursorTimer);
      this.cursorTimer = null;
    }
  }

  private renderFrame(): void {
    if (this.disposed || !this.visible) return;
    if (this.frame !== 0) {
      window.cancelAnimationFrame(this.frame);
      this.frame = 0;
    }
    if (this.mount.clientWidth === 0 || this.mount.clientHeight === 0) {
      this.hasSize = false;
      this.forceFullRender = true;
      this.cancelRender();
      return;
    }
    this.snapshot = this.core.snapshot();
    if (!this.blinkEnabled()) this.cursorOn = true;
    const scrollState = this.scroller.readScrollbarState();
    const anchorBottom = scrollState !== null && scrollState.total > scrollState.len;
    const nextOriginY = terminalContentOriginY(
      this.mountHeight,
      CONTENT_PADDING,
      this.rows,
      this.metrics.height,
      anchorBottom,
    );
    if (nextOriginY !== this.originY) {
      this.originY = nextOriginY;
      this.forceFullRender = true;
    }
    this.pointer.refreshHoveredLink();
    renderGhosttySnapshot({
      context: this.context,
      snapshot: this.snapshot,
      metrics: this.metrics,
      fontSize: this.fontSize,
      fontFamily: this.fontFamily,
      padding: CONTENT_PADDING,
      originY: this.originY,
      forceFull: this.forceFullRender,
      cursorOn: this.cursorOn,
      previousCursorY: this.renderedCursorY,
      focused: this.focused,
      hoveredLinkRange: this.pointer.hoveredRange,
      selectionBackground: this.theme.selectionBackground,
    });
    this.positionInput();
    this.positionPreedit();
    this.renderedCursorY =
      this.cursorOn && this.snapshot.cursorVisible && this.snapshot.cursorY >= 0
        ? this.snapshot.cursorY
        : null;
    if (this.scrollbarDirty) {
      this.scrollbarDirty = false;
      this.scroller.updateScrollbar(this.mount.clientHeight);
    }
    this.forceFullRender = false;
    this.scheduleCursorBlink();
  }

  private scheduleCursorBlink(): void {
    if (this.cursorTimer !== null) window.clearTimeout(this.cursorTimer);
    this.cursorTimer = null;
    if (!this.blinkEnabled()) return;
    this.cursorTimer = window.setTimeout(() => {
      this.cursorTimer = null;
      this.cursorOn = !this.cursorOn;
      this.requestRender();
    }, CURSOR_BLINK_INTERVAL_MS);
  }

  private blinkEnabled(): boolean {
    const snapshot = this.snapshot;
    if (!snapshot || !this.visible || !this.hasSize) return false;
    return shouldBlinkTerminalCursor({
      focused: this.focused,
      cursorBlinking: snapshot.cursorBlinking,
      cursorVisible: snapshot.cursorVisible,
      reducedMotion: this.reducedMotionMedia?.matches ?? false,
    });
  }

  private positionInput(): void {
    const snapshot = this.snapshot;
    if (!snapshot || !snapshot.cursorVisible || snapshot.cursorX < 0 || snapshot.cursorY < 0) {
      return;
    }
    const left = CONTENT_PADDING + snapshot.cursorX * this.metrics.width;
    const top = this.originY + snapshot.cursorY * this.metrics.height;
    if (left === this.inputLeft && top === this.inputTop) return;
    this.inputLeft = left;
    this.inputTop = top;
    this.input.style.left = `${left}px`;
    this.input.style.top = `${top}px`;
    this.input.style.height = `${this.metrics.height}px`;
  }

  private stylePreedit(): void {
    const { foreground, background } = this.theme;
    const { style } = this.preedit;
    style.font = `${this.fontSize}px ${this.fontFamily}`;
    style.lineHeight = `${this.metrics.height}px`;
    style.color = `rgb(${foreground.r}, ${foreground.g}, ${foreground.b})`;
    style.backgroundColor = `rgb(${background.r}, ${background.g}, ${background.b})`;
  }

  private showPreedit(text: string): void {
    this.preedit.textContent = text;
    this.preedit.hidden = text.length === 0;
    this.positionPreedit();
  }

  private positionPreedit(): void {
    if (this.preedit.hidden) return;
    const cursorX = this.snapshot?.cursorX ?? -1;
    const cursorY = this.snapshot?.cursorY ?? -1;
    const onScreen = cursorX >= 0 && cursorY >= 0;
    this.preedit.style.visibility = onScreen ? '' : 'hidden';
    if (!onScreen) return;
    const cursorLeft = CONTENT_PADDING + cursorX * this.metrics.width;
    const maxLeft = this.mount.clientWidth - CONTENT_PADDING - this.preedit.offsetWidth;
    const left = Math.max(CONTENT_PADDING, Math.min(cursorLeft, maxLeft));
    this.preedit.style.left = `${Math.floor(left)}px`;
    this.preedit.style.top = `${this.originY + cursorY * this.metrics.height}px`;
    this.preedit.scrollLeft = this.preedit.scrollWidth;
  }

}
