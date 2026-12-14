import type { TerminalChunkSize, TerminalChunk, TerminalBuffer, TerminalStoreSlice } from './terminalStoreModel';
import { normalizeDirectory, findTabIndex } from './terminalStoreModel';

const EMPTY_TERMINAL_BUFFER: TerminalBuffer = Object.freeze({
  chunks: Object.freeze([]) as unknown as TerminalChunk[],
  byteLength: 0,
  lastSequence: -1,
});

const TERMINAL_BUFFER_LIMIT = 512 * 1024;
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();
const trimToBufferLimit = (value: string): { text: string; byteLength: number } => {
  const bytes = textEncoder.encode(value);
  if (bytes.byteLength <= TERMINAL_BUFFER_LIMIT) return { text: value, byteLength: bytes.byteLength };
  let start = bytes.byteLength - TERMINAL_BUFFER_LIMIT;
  while (start < bytes.byteLength && (bytes[start] & 0xc0) === 0x80) start += 1;
  const retained = bytes.subarray(start);
  return { text: textDecoder.decode(retained), byteLength: retained.byteLength };
};
export const bufferKey = (directory: string, tabId: string): string => `${directory}\u0000${tabId}`;
export const dropBufferKeys = (
  buffers: Map<string, TerminalBuffer>,
  matches: (key: string) => boolean,
): Map<string, TerminalBuffer> | null => {
  let next: Map<string, TerminalBuffer> | null = null;
  for (const key of buffers.keys()) {
    if (!matches(key)) continue;
    next ??= new Map(buffers);
    next.delete(key);
  }
  return next;
};

export const createTerminalBufferActions: TerminalStoreSlice<
  | 'getBuffer'
  | 'replaceBuffer'
  | 'appendToBuffer'
> = (set, get) => ({
  getBuffer: (directory: string, tabId: string) =>
    get().buffers.get(bufferKey(normalizeDirectory(directory), tabId)) ?? EMPTY_TERMINAL_BUFFER,

  replaceBuffer: (directory, tabId, content, sequence, size, sizes) => {
    const key = normalizeDirectory(directory);
    set((state) => {
      const existing = state.sessions.get(key);
      if (!existing || findTabIndex(existing, tabId) < 0) return state;
      const entryKey = bufferKey(key, tabId);
      const buffer = state.buffers.get(entryKey) ?? EMPTY_TERMINAL_BUFFER;
      if (buffer.lastSequence > sequence) return state;
      const retained = trimToBufferLimit(content);
      const previousSize = buffer.chunks[0]?.size;
      if (
        buffer.lastSequence === sequence &&
        buffer.chunks.length <= 1 &&
        buffer.byteLength === retained.byteLength &&
        buffer.chunks.map((chunk) => chunk.data).join('') === retained.text &&
        previousSize?.cols === size?.cols &&
        previousSize?.rows === size?.rows &&
        JSON.stringify(buffer.chunks[0]?.sizes) === JSON.stringify(sizes)
      ) {
        return state;
      }
      const chunkId = state.nextChunkId;
      const hasChunk = Boolean(retained.text || size);
      const chunk: TerminalChunk = { id: chunkId, data: retained.text, byteLength: retained.byteLength };
      if (size) chunk.size = size;
      if (sizes) chunk.sizes = sizes;
      const buffers = new Map(state.buffers);
      buffers.set(entryKey, {
        chunks: hasChunk ? [chunk] : [],
        byteLength: retained.byteLength,
        lastSequence: sequence,
      });
      return { buffers, nextChunkId: hasChunk ? chunkId + 1 : chunkId };
    });
  },

  appendToBuffer: (directory, tabId, chunk, sequence, replayData, size) => {
    if (!chunk && !size) {
      return;
    }

    const key = normalizeDirectory(directory);
    set((state) => {
      const existing = state.sessions.get(key);
      if (!existing || findTabIndex(existing, tabId) < 0) {
        return state;
      }

      const entryKey = bufferKey(key, tabId);
      const buffer = state.buffers.get(entryKey) ?? EMPTY_TERMINAL_BUFFER;
      if (sequence !== undefined && sequence <= buffer.lastSequence) return state;
      const tail = buffer.chunks.at(-1);
      const mergeResize = size && !chunk && tail && !tail.data;
      const chunkId = mergeResize ? tail.id : state.nextChunkId;
      const retainedChunk = trimToBufferLimit(chunk);
      const retainedReplayData = replayData !== undefined && replayData !== chunk
        ? trimToBufferLimit(replayData).text
        : undefined;
      const chunkEntry: TerminalChunk = { id: chunkId, data: retainedChunk.text, byteLength: retainedChunk.byteLength };
      if (retainedReplayData !== undefined) chunkEntry.replayData = retainedReplayData;
      if (size) chunkEntry.size = size;

      const chunks = [...buffer.chunks];
      if (mergeResize) chunks.pop();
      chunks.push(chunkEntry);
      let bufferLength = buffer.byteLength + chunkEntry.byteLength;

      let startSize: TerminalChunkSize | undefined;
      while (bufferLength > TERMINAL_BUFFER_LIMIT && chunks.length > 1) {
        const removed = chunks.shift();
        if (!removed) {
          break;
        }
        startSize = removed.sizes?.at(-1) ?? removed.size ?? startSize;
        bufferLength -= removed.byteLength;
      }
      if (startSize && chunks[0] && !chunks[0].size) {
        const { cols, rows } = startSize;
        chunks[0] = { ...chunks[0], size: { cols, rows } };
      }

      const buffers = new Map(state.buffers);
      buffers.set(entryKey, {
        chunks,
        byteLength: bufferLength,
        lastSequence: sequence ?? buffer.lastSequence,
      });

      return { buffers, nextChunkId: mergeResize ? state.nextChunkId : chunkId + 1 };
    });
  },
});
