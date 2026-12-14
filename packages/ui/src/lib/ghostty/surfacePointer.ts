import type { GhosttyTerminalCore, GhosttySnapshot } from './core';
import type { GhosttyCellMetrics } from './renderer';
import type { GhosttyTerminalSurfaceOptions } from './surface';
import {
  CONTENT_PADDING,
  terminalGridCellAt,
  terminalLinkAtPositionWithRange,
  type GhosttyGridPoint,
  type GhosttySelectionPosition,
  type TerminalLinkWithRange,
} from './surfaceGrid';
import {
  advanceTerminalSelectionClickSequence,
  ghosttyMouseButton,
  isTerminalLinkPointerGesture,
  resolveTerminalMouseData,
  resolveTerminalMouseTrackingState,
  shouldReportTerminalMouse,
  terminalWheelArrowData,
  terminalWheelDeltaRows,
  type TerminalMouseAction,
  type TerminalSelectionClickSequence,
} from './surfaceMouse';

const TOUCH_MOUSE_COMPAT_WINDOW_MS = 1000;
const MIDDLE_CLICK_PASTE_WINDOW_MS = 1000;

interface PointerHost {
  readonly metrics: GhosttyCellMetrics;
  readonly originY: number;
  readonly cols: number;
  readonly rows: number;
  readonly snapshot: GhosttySnapshot | null;
  focus(): void;
  scrollViewport(rows: number): void;
  clearPrimedCopy(): void;
  invalidate(): void;
}

export class SurfacePointer {
  private disposed = false;
  private selectionEnd: { x: number; y: number } | null = null;
  private selectionAnchorScreen: { x: number; y: number } | null = null;
  private selectionEndScreen: { x: number; y: number } | null = null;
  private selectionMode: 'cell' | 'word' | 'line' = 'cell';
  private selectionBase: {
    start: { x: number; y: number };
    end: { x: number; y: number };
  } | null = null;
  private selectionScrollTimer: number | null = null;
  private selectionScrollDelta = 0;
  private selectionPointer: { x: number; y: number } | null = null;
  private mouseReportingPointerId: number | null = null;
  private mouseReportingButton: number | null = null;
  private linkActivationPointerId: number | null = null;
  private hoveredLink: TerminalLinkWithRange | null = null;
  private hoverPointer: { x: number; y: number } | null = null;
  private linkModifierActive = false;
  private selectionClickSequence: TerminalSelectionClickSequence | null = null;
  private selectionMoved = false;
  private middleClickPasteAt: number | null = null;
  private wheelRemainder = 0;
  private lastMouseMotionData = '';
  private mouseAnyEventTracking = false;
  private lastTouchPointerAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly core: GhosttyTerminalCore,
    private readonly options: GhosttyTerminalSurfaceOptions,
    private readonly host: PointerHost,
  ) {
    this.mouseAnyEventTracking = core.isMouseAnyEventTracking();
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerleave', this.onPointerLeave);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerUp);
    this.canvas.addEventListener('wheel', this.onWheel, { passive: false });
    this.canvas.addEventListener('mousedown', this.onMouseDown);
    this.canvas.addEventListener('contextmenu', this.onContextMenu);
  }

  dispose(): void {
    this.disposed = true;
    this.setSelectionAutoscroll(0);
    this.canvas.removeEventListener('pointerdown', this.onPointerDown);
    this.canvas.removeEventListener('pointermove', this.onPointerMove);
    this.canvas.removeEventListener('pointerleave', this.onPointerLeave);
    this.canvas.removeEventListener('pointerup', this.onPointerUp);
    this.canvas.removeEventListener('pointercancel', this.onPointerUp);
    this.canvas.removeEventListener('wheel', this.onWheel);
    this.canvas.removeEventListener('mousedown', this.onMouseDown);
    this.canvas.removeEventListener('contextmenu', this.onContextMenu);
  }

  resetMouseMotion(): void {
    this.lastMouseMotionData = '';
  }

  get hoveredRange() {
    return this.hoveredLink?.range ?? null;
  }

  clearLinkModifier(): void {
    this.linkModifierActive = false;
    this.refreshHoveredLink();
  }

  cancelMiddleClickPaste(): void {
    this.middleClickPasteAt = null;
  }

  consumesNativePaste(timeStamp: number): boolean {
    const press = this.middleClickPasteAt;
    this.middleClickPasteAt = null;
    return press !== null && timeStamp >= press && timeStamp - press <= MIDDLE_CLICK_PASTE_WINDOW_MS;
  }

  hasSelection(): boolean {
    return this.core.selectionText().length > 0;
  }

  getSelection(): string {
    return this.core.selectionText();
  }

  getSelectionPosition(): GhosttySelectionPosition | null {
    if (!this.selectionAnchorScreen || !this.selectionEndScreen || !this.hasSelection())
      return null;
    const before =
      this.selectionAnchorScreen.y < this.selectionEndScreen.y ||
      (this.selectionAnchorScreen.y === this.selectionEndScreen.y &&
        this.selectionAnchorScreen.x <= this.selectionEndScreen.x);
    return before
      ? { start: this.selectionAnchorScreen, end: this.selectionEndScreen }
      : { start: this.selectionEndScreen, end: this.selectionAnchorScreen };
  }

  getSelectionEndClientRect(): { readonly right: number; readonly bottom: number } | null {
    const position = this.getSelectionPosition();
    if (!position) return null;
    const viewportEnd = this.core.screenPointToViewport(position.end.x, position.end.y);
    if (!viewportEnd) return null;
    const bounds = this.canvas.getBoundingClientRect();
    return {
      right: bounds.left + CONTENT_PADDING + (viewportEnd.x + 1) * this.host.metrics.width,
      bottom: bounds.top + this.host.originY + (viewportEnd.y + 1) * this.host.metrics.height,
    };
  }

  clearSelection(): void {
    this.host.clearPrimedCopy();
    this.core.clearSelection();
    this.selectionEnd = null;
    this.selectionAnchorScreen = null;
    this.selectionEndScreen = null;
    this.selectionMode = 'cell';
    this.selectionBase = null;
    this.setSelectionAutoscroll(0);
    this.options.onSelectionChange?.();
    this.host.invalidate();
  }

  selectWordAt(clientX: number, clientY: number): boolean {
    if (this.disposed) return false;
    const cell = this.cellAt(clientX, clientY);
    const range = this.core.selectWord(cell.x, cell.y);
    if (!range) return false;
    this.selectionMode = 'word';
    this.selectionMoved = false;
    this.selectionBase = range.screen;
    this.selectionEnd = range.viewport.end;
    this.selectionAnchorScreen = range.screen.start;
    this.selectionEndScreen = range.screen.end;
    this.options.onSelectionChange?.();
    this.host.invalidate();
    return true;
  }

  extendSelectionTo(clientX: number, clientY: number): void {
    if (this.disposed || this.selectionAnchorScreen === null) return;
    const cell = this.cellAt(clientX, clientY);
    if (cell.x === this.selectionEnd?.x && cell.y === this.selectionEnd.y) return;
    this.extendSelectionToPoint(clientX, clientY);
  }

  private ignoresTouchPointer(event: PointerEvent): boolean {
    if (event.pointerType !== 'touch' || this.options.handleTouchPointer !== false) return false;
    this.lastTouchPointerAt = event.timeStamp;
    return true;
  }

  private readonly onPointerDown = (event: PointerEvent) => {
    if (this.ignoresTouchPointer(event)) return;
    const mouseTracking = this.core.isMouseTracking();
    const onMiddleClickPaste = this.options.onMiddleClickPaste;
    const middleClick = event.button === 1;
    const shiftBypassesMouse = middleClick && event.shiftKey;
    const reportsMouse = shouldReportTerminalMouse(mouseTracking, event);
    const suppressesNativeMiddleClickPaste = Boolean(onMiddleClickPaste)
      && middleClick
      && !event.ctrlKey
      && !event.metaKey;
    const pastesPrimary = suppressesNativeMiddleClickPaste
      && (!mouseTracking || shiftBypassesMouse);
    this.middleClickPasteAt = suppressesNativeMiddleClickPaste ? event.timeStamp : null;
    this.host.focus();
    if (pastesPrimary) {
      event.preventDefault();
      event.stopPropagation();
      this.canvas.setPointerCapture(event.pointerId);
      onMiddleClickPaste?.();
      return;
    }
    if (reportsMouse) {
      const button = ghosttyMouseButton(event.button);
      if (button === null) return;
      event.preventDefault();
      event.stopPropagation();
      this.clearHoveredLink('default');
      this.mouseReportingPointerId = event.pointerId;
      this.mouseReportingButton = button;
      this.sendMouse('press', button, event);
      this.canvas.setPointerCapture(event.pointerId);
      return;
    }
    if (event.button !== 0) return;
    if (isTerminalLinkPointerGesture(event)) {
      event.preventDefault();
      event.stopPropagation();
      this.linkActivationPointerId = event.pointerId;
      this.canvas.setPointerCapture(event.pointerId);
      return;
    }
    this.clearHoveredLink();
    const cell = this.cellAt(event.clientX, event.clientY);
    this.selectionMoved = false;
    this.selectionClickSequence = advanceTerminalSelectionClickSequence(
      this.selectionClickSequence,
      event,
    );
    const clickCount = this.selectionClickSequence.count;
    this.selectionMode = clickCount >= 3 ? 'line' : clickCount === 2 ? 'word' : 'cell';
    const range =
      this.selectionMode === 'line'
        ? this.core.selectLine(cell.x, cell.y)
        : this.selectionMode === 'word'
          ? this.core.selectWord(cell.x, cell.y)
          : null;
    if (range) {
      this.selectionBase = range.screen;
      this.selectionEnd = range.viewport.end;
      this.selectionAnchorScreen = range.screen.start;
      this.selectionEndScreen = range.screen.end;
      this.options.onSelectionChange?.();
    } else {
      this.selectionMode = 'cell';
      this.selectionBase = null;
      this.selectionEnd = cell;
      const screen = this.core.viewportPointToScreen(cell.x, cell.y);
      this.selectionAnchorScreen = screen;
      this.selectionEndScreen = screen;
      if (screen) {
        this.core.setSelection({ ...screen, tag: 2 }, { ...screen, tag: 2 });
      } else {
        this.core.setSelection(cell, cell);
      }
    }
    this.canvas.setPointerCapture(event.pointerId);
    this.host.invalidate();
  };

  private readonly onPointerMove = (event: PointerEvent) => {
    if (this.ignoresTouchPointer(event)) return;
    if (this.linkActivationPointerId === event.pointerId) return;
    const anyEventTracking = this.synchronizeMouseTrackingState();
    if (
      this.mouseReportingPointerId === event.pointerId ||
      shouldReportTerminalMouse(anyEventTracking, event)
    ) {
      event.preventDefault();
      this.hoverPointer = { x: event.clientX, y: event.clientY };
      this.linkModifierActive = isTerminalLinkPointerGesture(event);
      this.setHoveredLink(null);
      this.canvas.style.cursor = 'default';
      this.sendMouse('motion', this.buttonFromButtons(event.buttons), event);
      return;
    }
    this.lastMouseMotionData = '';
    if (!(event.buttons & 1) || !this.selectionAnchorScreen || !this.canvas.hasPointerCapture(event.pointerId)) {
      this.updateHoverCursor(event);
      return;
    }
    this.clearHoveredLink();
    this.selectionPointer = { x: event.clientX, y: event.clientY };
    const bounds = this.canvas.getBoundingClientRect();
    this.setSelectionAutoscroll(
      event.clientY < bounds.top ? -1 : event.clientY > bounds.bottom ? 1 : 0,
    );
    const cell = this.cellAt(event.clientX, event.clientY);
    if (cell.x === this.selectionEnd?.x && cell.y === this.selectionEnd.y) return;
    this.extendSelectionToPoint(event.clientX, event.clientY);
  };

  private extendSelectionToPoint(clientX: number, clientY: number): void {
    const anchorScreen = this.selectionAnchorScreen;
    if (anchorScreen === null) return;
    const cell = this.cellAt(clientX, clientY);
    this.selectionMoved = true;
    this.selectionEnd = cell;
    const range =
      this.selectionMode === 'line'
        ? this.core.selectLine(cell.x, cell.y)
        : this.selectionMode === 'word'
          ? this.core.selectWord(cell.x, cell.y)
          : null;
    const cellScreen = this.core.viewportPointToScreen(cell.x, cell.y);
    if (cellScreen === null) return;
    const base = this.selectionBase;
    const beforeBase =
      base !== null &&
      (cellScreen.y < base.start.y ||
        (cellScreen.y === base.start.y && cellScreen.x < base.start.x));
    const anchor = base === null ? anchorScreen : beforeBase ? base.end : base.start;
    const end = range === null ? cellScreen : beforeBase ? range.screen.start : range.screen.end;
    this.selectionAnchorScreen = anchor;
    this.selectionEndScreen = end;
    this.core.setSelection({ ...anchor, tag: 2 }, { ...end, tag: 2 });
    this.options.onSelectionChange?.();
    this.host.invalidate();
  }

  setSelectionAutoscroll(delta: number): void {
    this.selectionScrollDelta = delta;
    if (delta === 0) {
      if (this.selectionScrollTimer !== null) {
        window.clearInterval(this.selectionScrollTimer);
        this.selectionScrollTimer = null;
      }
      return;
    }
    if (this.selectionScrollTimer !== null) return;
    this.selectionScrollTimer = window.setInterval(() => {
      if (this.disposed || this.selectionScrollDelta === 0) return;
      this.host.scrollViewport(this.selectionScrollDelta);
      const pointer = this.selectionPointer;
      if (pointer) this.extendSelectionToPoint(pointer.x, pointer.y);
    }, 80);
  }

  private updateHoverCursor(event: PointerEvent): void {
    this.hoverPointer = { x: event.clientX, y: event.clientY };
    this.linkModifierActive = isTerminalLinkPointerGesture(event);
    this.refreshHoveredLink();
  }

  updateLinkModifier(event: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey'>): void {
    const active = isTerminalLinkPointerGesture(event);
    if (active === this.linkModifierActive) return;
    this.linkModifierActive = active;
    this.refreshHoveredLink();
  }

  private readonly onPointerLeave = () => {
    this.lastMouseMotionData = '';
    this.clearHoveredLink();
  };

  private clearHoveredLink(cursor = ''): void {
    this.hoverPointer = null;
    this.setHoveredLink(null);
    this.canvas.style.cursor = cursor;
  }

  refreshHoveredLink(): void {
    const pointer = this.hoverPointer;
    const link = pointer && this.linkModifierActive ? this.linkAt(pointer.x, pointer.y) : null;
    this.setHoveredLink(link);
  }

  private setHoveredLink(link: TerminalLinkWithRange | null): void {
    const previous = this.hoveredLink;
    const unchanged =
      previous?.text === link?.text &&
      previous?.range.start.x === link?.range.start.x &&
      previous?.range.start.y === link?.range.start.y &&
      previous?.range.end.x === link?.range.end.x &&
      previous?.range.end.y === link?.range.end.y;
    this.canvas.style.cursor = link ? 'pointer' : '';
    if (unchanged) return;
    this.hoveredLink = link;
    this.host.invalidate();
  }

  private readonly onPointerUp = (event: PointerEvent) => {
    if (this.ignoresTouchPointer(event)) return;
    if (event.type === 'pointercancel') {
      this.middleClickPasteAt = null;
    } else if (event.button === 1 && this.middleClickPasteAt !== null) {
      this.middleClickPasteAt = event.timeStamp;
    }
    this.setSelectionAutoscroll(0);
    if (this.linkActivationPointerId === event.pointerId) {
      event.preventDefault();
      event.stopPropagation();
      this.linkActivationPointerId = null;
      if (this.canvas.hasPointerCapture(event.pointerId)) {
        this.canvas.releasePointerCapture(event.pointerId);
      }
      if (event.type !== 'pointercancel') {
        const link = this.linkAt(event.clientX, event.clientY);
        if (link) this.options.onLinkActivate?.(link.text, event);
      }
      return;
    }
    if (this.mouseReportingPointerId === event.pointerId) {
      event.preventDefault();
      event.stopPropagation();
      this.sendMouse('release', this.mouseReportingButton, event);
      this.mouseReportingPointerId = null;
      this.mouseReportingButton = null;
      if (this.canvas.hasPointerCapture(event.pointerId)) {
        this.canvas.releasePointerCapture(event.pointerId);
      }
      if (event.type === 'pointercancel') {
        this.clearHoveredLink();
      } else {
        this.hoverPointer = { x: event.clientX, y: event.clientY };
        this.linkModifierActive = isTerminalLinkPointerGesture(event);
        this.refreshHoveredLink();
      }
      return;
    }
    if (this.canvas.hasPointerCapture(event.pointerId)) {
      this.canvas.releasePointerCapture(event.pointerId);
    }
    if (event.button !== 0) return;
    if (!this.selectionMoved && this.selectionMode === 'cell') {
      this.clearSelection();
    }
    this.options.onSelectionChange?.();
  };

  private readonly onWheel = (event: WheelEvent) => {
    if (event.deltaY === 0) return;
    event.preventDefault();
    const delta = terminalWheelDeltaRows(
      event,
      this.host.metrics.height,
      this.host.rows,
      this.wheelRemainder,
    );
    this.wheelRemainder = delta.remainder;
    if (delta.rows === 0) return;
    const magnitude = Math.abs(delta.rows);
    if (shouldReportTerminalMouse(this.core.isMouseTracking(), event)) {
      const button = delta.rows < 0 ? 4 : 5;
      for (let index = 0; index < magnitude; index += 1) {
        this.sendMouse('press', button, event);
      }
      return;
    }
    if (this.core.isAlternateScreen()) {
      this.options.onData(terminalWheelArrowData(delta.rows, this.core.isApplicationCursorKeys()));
      return;
    }
    this.host.scrollViewport(delta.rows);
  };

  private readonly onMouseDown = (event: MouseEvent) => {
    const linuxMiddlePaste = event.button === 1 && /linux/i.test(navigator.platform);
    if (event.button === 0 || linuxMiddlePaste) event.preventDefault();
    if (event.timeStamp - this.lastTouchPointerAt < TOUCH_MOUSE_COMPAT_WINDOW_MS) return;
    this.host.focus();
  };

  private readonly onContextMenu = (event: MouseEvent) => {
    if (shouldReportTerminalMouse(this.core.isMouseTracking(), event)) {
      event.preventDefault();
      return;
    }
    this.options.onContextMenu?.(event);
  };

  private cellAt(clientX: number, clientY: number): GhosttyGridPoint {
    const bounds = this.canvas.getBoundingClientRect();
    return {
      x: Math.max(
        0,
        Math.min(
          this.host.cols - 1,
          Math.floor((clientX - bounds.left - CONTENT_PADDING) / this.host.metrics.width),
        ),
      ),
      y: Math.max(
        0,
        Math.min(
          this.host.rows - 1,
          Math.floor((clientY - bounds.top - this.host.originY) / this.host.metrics.height),
        ),
      ),
    };
  }

  private linkAt(clientX: number, clientY: number): TerminalLinkWithRange | null {
    if (!this.host.snapshot) return null;
    const cell = terminalGridCellAt({
      bounds: this.canvas.getBoundingClientRect(),
      clientX,
      clientY,
      cols: this.host.cols,
      rows: this.host.rows,
      metrics: this.host.metrics,
      padding: CONTENT_PADDING,
      originY: this.host.originY,
    });
    if (!cell) return null;
    const explicitHyperlink = this.core.hyperlinkAt(cell.x, cell.y);
    if (explicitHyperlink) {
      const start = { ...cell };
      const end = { ...cell };
      while (true) {
        const previous =
          start.x > 0
            ? { x: start.x - 1, y: start.y }
            : start.y > 0 && this.host.snapshot.rowData[start.y]?.isWrapContinuation
              ? { x: this.host.cols - 1, y: start.y - 1 }
              : null;
        if (!previous || this.core.hyperlinkAt(previous.x, previous.y) !== explicitHyperlink) break;
        start.x = previous.x;
        start.y = previous.y;
      }
      while (true) {
        const next =
          end.x + 1 < this.host.cols
            ? { x: end.x + 1, y: end.y }
            : end.y + 1 < this.host.rows && this.host.snapshot.rowData[end.y]?.wrapsToNext
              ? { x: 0, y: end.y + 1 }
              : null;
        if (!next || this.core.hyperlinkAt(next.x, next.y) !== explicitHyperlink) break;
        end.x = next.x;
        end.y = next.y;
      }
      return {
        text: explicitHyperlink,
        range: { start, end },
      };
    }
    return terminalLinkAtPositionWithRange(this.host.snapshot.rowData, cell.y, cell.x);
  }

  private sendMouse(action: TerminalMouseAction, button: number | null, event: MouseEvent): void {
    const bounds = this.canvas.getBoundingClientRect();
    const data = this.core.encodeMouse({
      action,
      button,
      mods:
        (event.shiftKey ? 1 : 0) |
        (event.ctrlKey ? 1 << 1 : 0) |
        (event.altKey ? 1 << 2 : 0) |
        (event.metaKey ? 1 << 3 : 0),
      x: Math.max(0, event.clientX - bounds.left),
      y: Math.max(0, event.clientY - bounds.top),
      screenWidth: bounds.width,
      screenHeight: bounds.height,
      cellWidth: this.host.metrics.width,
      cellHeight: this.host.metrics.height,
      paddingLeft: CONTENT_PADDING,
      paddingRight: CONTENT_PADDING,
      paddingTop: this.host.originY,
      paddingBottom: Math.max(0, bounds.height - this.host.originY - this.host.rows * this.host.metrics.height),
      anyButtonPressed: event.buttons !== 0,
    });
    const resolution = resolveTerminalMouseData(action, data, this.lastMouseMotionData);
    this.lastMouseMotionData = resolution.nextMotionData;
    if (resolution.send) this.options.onData(data);
  }

  synchronizeMouseTrackingState(): boolean {
    const tracking = this.core.isMouseAnyEventTracking();
    const state = resolveTerminalMouseTrackingState(
      this.mouseAnyEventTracking,
      tracking,
      this.lastMouseMotionData,
    );
    this.mouseAnyEventTracking = state.tracking;
    this.lastMouseMotionData = state.motionData;
    return tracking;
  }

  private buttonFromButtons(buttons: number): number | null {
    if ((buttons & 1) !== 0) return 1;
    if ((buttons & 4) !== 0) return 3;
    if ((buttons & 2) !== 0) return 2;
    if ((buttons & 8) !== 0) return 4;
    if ((buttons & 16) !== 0) return 5;
    return null;
  }
}
