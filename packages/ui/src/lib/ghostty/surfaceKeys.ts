export const isMacPlatform = (platform: string): boolean => /mac|iphone|ipad|ipod/i.test(platform);

export function isTerminalCopyShortcut(
  event: Pick<KeyboardEvent, 'ctrlKey' | 'key' | 'metaKey' | 'shiftKey'>,
  platform = navigator.platform,
) {
  if (event.key.toLowerCase() !== 'c') return false;
  return isMacPlatform(platform) ? event.metaKey : event.ctrlKey;
}

export function isTerminalPasteShortcut(
  event: Pick<KeyboardEvent, 'ctrlKey' | 'key' | 'metaKey' | 'shiftKey'>,
  platform = navigator.platform,
) {
  const key = event.key.toLowerCase();
  if (key === 'insert' && !isMacPlatform(platform)) {
    return event.shiftKey && !event.ctrlKey && !event.metaKey;
  }
  if (key !== 'v') return false;
  return isMacPlatform(platform) ? event.metaKey : event.ctrlKey && event.shiftKey;
}

export function isTerminalMacAppShortcut(
  event: Pick<KeyboardEvent, 'ctrlKey' | 'metaKey'>,
  platform = navigator.platform,
) {
  return isMacPlatform(platform) && event.metaKey && !event.ctrlKey;
}

export function isTerminalZoomShortcut(
  event: Pick<KeyboardEvent, 'altKey' | 'code' | 'ctrlKey' | 'metaKey' | 'shiftKey'>,
  platform = navigator.platform,
) {
  if (isMacPlatform(platform) || event.altKey || event.shiftKey) return false;
  if (event.code !== 'Equal' && event.code !== 'Minus' && event.code !== 'Digit0') return false;
  return event.ctrlKey && !event.metaKey;
}

type MacTextEditingEvent = Pick<KeyboardEvent, 'altKey' | 'ctrlKey' | 'isComposing' | 'key' | 'metaKey' | 'shiftKey'>;

export function encodeMacLineShortcut(event: MacTextEditingEvent, platform = navigator.platform): string | null {
  if (!isMacPlatform(platform) || !event.metaKey || event.altKey || event.ctrlKey || event.shiftKey || event.isComposing) return null;
  switch (event.key) {
    case 'Backspace': return '\x15';
    case 'ArrowLeft': return '\x01';
    case 'ArrowRight': return '\x05';
    default: return null;
  }
}

export type TerminalViewportScroll = 'top' | 'bottom' | 'page-up' | 'page-down';

const viewportScrollFor = (key: string): TerminalViewportScroll | null => {
  switch (key) {
    case 'Home': return 'top';
    case 'End': return 'bottom';
    case 'PageUp': return 'page-up';
    case 'PageDown': return 'page-down';
    default: return null;
  }
};

export function terminalViewportScrollShortcut(
  event: MacTextEditingEvent,
  platform = navigator.platform,
): TerminalViewportScroll | null {
  const scroll = viewportScrollFor(event.key);
  if (scroll === null || event.ctrlKey || event.altKey || event.isComposing) return null;
  const owned = isMacPlatform(platform)
    ? event.metaKey && !event.shiftKey
    : event.shiftKey && !event.metaKey;
  return owned ? scroll : null;
}

export function isTerminalCompositionCommitInput(event: Pick<InputEvent, 'inputType'>): boolean {
  return (
    event.inputType === '' ||
    event.inputType === 'insertCompositionText' ||
    event.inputType === 'insertFromComposition'
  );
}

export function isTerminalCompositionKey(
  event: Pick<KeyboardEvent, 'isComposing' | 'key' | 'keyCode'>,
  composing: boolean,
): boolean {
  return event.isComposing || composing || event.key === 'Process' || event.keyCode === 229;
}

export function isTerminalAltGraphText(
  event: Pick<KeyboardEvent, 'getModifierState' | 'key'>,
): boolean {
  return event.getModifierState('AltGraph') && [...event.key].length === 1;
}
