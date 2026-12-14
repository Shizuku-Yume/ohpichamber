import type { createFragmentAssembler } from './tunnel-codec';

export const EMPTY_PAYLOAD = new Uint8Array(0);
export const toError = (value: unknown): Error => (value instanceof Error ? value : new Error(String(value)));
export const abortError = (): DOMException => new DOMException('The operation was aborted.', 'AbortError');

type StreamHandler = {
  handleFrame(frameType: number, payload: Uint8Array): void;
  fail(error: Error): void;
};

export type ActiveChannel = {
  streams: Map<number, StreamHandler>;
  assembler: ReturnType<typeof createFragmentAssembler>;
  nextStreamId(): number;
  send(frame: Uint8Array): void;
  dead: boolean;
};

export type WaitForChannel = (signal?: AbortSignal) => Promise<ActiveChannel>;
