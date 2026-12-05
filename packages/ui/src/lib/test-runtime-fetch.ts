import { resetRuntimeFetchTransportForTests, setRuntimeFetchTransport } from '@/lib/runtime-fetch';

type RuntimeFetchHandler = (input: string, init?: RequestInit) => Promise<Response>;

export const installFakeRuntimeFetch = (handler: RuntimeFetchHandler): void => {
  setRuntimeFetchTransport((input, init) => {
    const url = input instanceof Request ? input.url : input.toString();
    return handler(url, init);
  });
};

export const resetFakeRuntimeFetch = (): void => {
  resetRuntimeFetchTransportForTests();
};
