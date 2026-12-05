import { HostRequestError, resolveHostRequestErrorCode, type GuestStorageRequest, type GuestStorageResult } from 'ohpichamber-sdk';
import { guestStorageResultSchema } from 'ohpichamber-sdk/schemas';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { readHostProblem } from '@/lib/hostProblem';
import { runDeviceGuestStorage } from './device-storage';

type DeviceStorageAccess = { runtimeKey: string; storageId: string; authorize: () => boolean };

export const guestStorageOperation = async (guestId: string, request: GuestStorageRequest, device?: DeviceStorageAccess): Promise<GuestStorageResult> => {
  if (request.scope === 'device') {
    if (!device || !globalThis.indexedDB) throw new HostRequestError('UNSUPPORTED', 'Device storage is unavailable for this installation.');
    return runDeviceGuestStorage({ runtimeKey: device.runtimeKey, guestId, storageId: device.storageId }, request, device.authorize);
  }
  const payload = { ...request };
  delete payload.scope;
  const response = await runtimeFetch(`/api/guests/${encodeURIComponent(guestId)}/storage`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  if (!response.ok) {
    const problem = await readHostProblem(response);
    if (problem) {
      const reason = typeof problem.details?.reason === 'string' ? problem.details.reason : undefined;
      throw new HostRequestError(resolveHostRequestErrorCode(reason), problem.detail);
    }
    throw new HostRequestError('HOST_REJECTED', 'Storage operation failed. Check extension approval and storage limits.');
  }
  return guestStorageResultSchema.parse(await response.json());
};
