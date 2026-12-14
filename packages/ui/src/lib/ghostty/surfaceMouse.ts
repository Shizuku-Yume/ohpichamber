import { isMacPlatform } from './surfaceKeys';

const SELECTION_MULTI_CLICK_INTERVAL_MS = 500;

export function shouldReportTerminalMouse(
  tracking: boolean,
  event: Pick<MouseEvent, 'ctrlKey' | 'metaKey' | 'shiftKey'>,
): boolean {
  return tracking && !event.shiftKey && !event.ctrlKey && !event.metaKey;
}

export type TerminalMouseAction = 'press' | 'release' | 'motion';

export interface TerminalMouseDataResolution {
  readonly send: boolean;
  readonly nextMotionData: string;
}

interface TerminalMouseTrackingState {
  readonly tracking: boolean;
  readonly motionData: string;
}

export interface TerminalWheelRows {
  readonly rows: number;
  readonly remainder: number;
}

export function resolveTerminalMouseData(
  action: TerminalMouseAction,
  data: string,
  previousMotionData: string,
): TerminalMouseDataResolution {
  const nextMotionData = action === 'motion' ? data : '';
  return {
    send: data.length > 0 && (action !== 'motion' || data !== previousMotionData),
    nextMotionData,
  };
}

export function resolveTerminalMouseTrackingState(
  previousTracking: boolean,
  tracking: boolean,
  motionData: string,
): TerminalMouseTrackingState {
  return {
    tracking,
    motionData: previousTracking === tracking ? motionData : '',
  };
}

export function terminalWheelDeltaRows(
  event: Pick<WheelEvent, 'deltaY' | 'deltaMode'>,
  cellHeight: number,
  viewportRows: number,
  remainder: number,
): TerminalWheelRows {
  // external: https://developer.mozilla.org/en-US/docs/Web/API/WheelEvent/deltaMode 0 is pixels, 1 lines, 2 pages.
  const pixels =
    event.deltaMode === 1
      ? event.deltaY * cellHeight
      : event.deltaMode === 2
        ? event.deltaY * viewportRows * cellHeight
        : event.deltaY;
  const total = remainder + pixels / cellHeight;
  const rows = Math.trunc(total);
  return { rows, remainder: total - rows };
}

export function terminalWheelArrowData(rows: number, applicationCursorKeys: boolean): string {
  if (rows === 0) return '';
  const sequence =
    rows < 0
      ? applicationCursorKeys
        ? '\u001bOA'
        : '\u001b[A'
      : applicationCursorKeys
        ? '\u001bOB'
        : '\u001b[B';
  return sequence.repeat(Math.abs(rows));
}

export function isTerminalLinkPointerGesture(
  event: Pick<MouseEvent, 'ctrlKey' | 'metaKey'>,
  platform = navigator.platform,
): boolean {
  return isMacPlatform(platform)
    ? event.metaKey && !event.ctrlKey
    : event.ctrlKey && !event.metaKey;
}

export function ghosttyMouseButton(button: number): number | null {
  switch (button) {
    case 0:
      return 1;
    case 1:
      return 3;
    case 2:
      return 2;
    case 3:
      return 4;
    case 4:
      return 5;
    default:
      return null;
  }
}

export interface TerminalSelectionClickSequence {
  readonly count: number;
  readonly time: number;
  readonly x: number;
  readonly y: number;
}

export function advanceTerminalSelectionClickSequence(
  previous: TerminalSelectionClickSequence | null,
  event: Pick<PointerEvent, 'clientX' | 'clientY' | 'timeStamp'>,
): TerminalSelectionClickSequence {
  const repeats =
    previous !== null &&
    event.timeStamp - previous.time <= SELECTION_MULTI_CLICK_INTERVAL_MS &&
    Math.hypot(event.clientX - previous.x, event.clientY - previous.y) <= 4;
  return {
    count: repeats ? (previous.count >= 3 ? 1 : previous.count + 1) : 1,
    time: event.timeStamp,
    x: event.clientX,
    y: event.clientY,
  };
}
