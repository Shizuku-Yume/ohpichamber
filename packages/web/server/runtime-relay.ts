import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { createClientPairingRuntime } from './lib/client-auth/pairing.js';
import type { createRemoteClientAuthRuntime } from './lib/client-auth/remote-clients.js';
import { createRelayHostLock } from './lib/relay/host-lock.js';
import { createRelayService, type RelayServiceDependencies } from './lib/relay/service.js';
import type { createSharePagesRuntime } from './lib/share-pages/runtime.js';

interface RuntimeRelayDependencies {
 dataDir: string;
 readSettingsFromDiskMigrated: RelayServiceDependencies['readSettingsFromDiskMigrated'];
 updateSettingsFromDisk: RelayServiceDependencies['updateSettingsFromDisk'];
 relayKeyStore: RelayServiceDependencies['relayKeyStore'];
 sharePagesRuntime: Pick<ReturnType<typeof createSharePagesRuntime>, 'handleShareState'>;
 getLocalPort: RelayServiceDependencies['getLocalPort'];
 clientPairingRuntime: Pick<ReturnType<typeof createClientPairingRuntime>, 'hasActiveRelaySession'>;
 remoteClientAuthRuntime: Pick<ReturnType<typeof createRemoteClientAuthRuntime>, 'hasActiveRelayClients'>;
}

export function createRuntimeRelay({
 dataDir,
 readSettingsFromDiskMigrated,
 updateSettingsFromDisk,
 relayKeyStore,
 sharePagesRuntime,
 getLocalPort,
 clientPairingRuntime,
 remoteClientAuthRuntime,
}: RuntimeRelayDependencies) {
 return createRelayService({
  crypto,
  readSettingsFromDiskMigrated,
  updateSettingsFromDisk,
  relayKeyStore,
  onShareState: (shareId) => {
   void sharePagesRuntime.handleShareState(shareId).catch(() => undefined);
  },
  getLocalPort,
  hostLock: createRelayHostLock({
   lockFilePath: path.join(dataDir, 'relay-host.lock'),
   fs,
   process,
  }),
  allowPassiveHost: process.env.OHPICHAMBER_RELAY_HOST === 'on'
   || (process.env.OHPICHAMBER_RELAY_HOST !== 'off' && process.env.OHPICHAMBER_ELECTRON_DEV !== '1'),
  hasRelayDemand: async () => {
   const [pendingRelay, deviceRelay] = await Promise.allSettled([
    clientPairingRuntime.hasActiveRelaySession(),
    remoteClientAuthRuntime.hasActiveRelayClients(),
   ]);
   if (pendingRelay.status === 'fulfilled' && pendingRelay.value) return true;
   if (deviceRelay.status === 'fulfilled' && deviceRelay.value) return true;
   if (pendingRelay.status === 'rejected') throw pendingRelay.reason;
   if (deviceRelay.status === 'rejected') throw deviceRelay.reason;
   return false;
  },
 });
}

export function startRuntimeRelayReconciliation(relayService: Pick<ReturnType<typeof createRelayService>, 'reconcile'>) {
 void relayService.reconcile();

 const timer = setInterval(() => {
  void relayService.reconcile();
 }, 60_000);
 timer.unref?.();
 return timer;
}
