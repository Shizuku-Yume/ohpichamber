import { createConfiguredWebAPIs } from './runtimeConfig';
import type { RuntimeAPIs } from '@ohpichamber/ui/lib/api/types';
import '@ohpichamber/ui/index.css';
import '@ohpichamber/ui/styles/fonts';
import { importWithChunkRecovery } from '@ohpichamber/ui/lib/chunkLoadRecovery';

declare global {
  interface Window {
    __OHPICHAMBER_RUNTIME_APIS__?: RuntimeAPIs;
  }
}

window.__OHPICHAMBER_RUNTIME_APIS__ = createConfiguredWebAPIs();


void importWithChunkRecovery(() => import('@ohpichamber/ui/apps/renderElectronMiniChatApp'))
  .then(({ renderElectronMiniChatApp }) => {
    renderElectronMiniChatApp(window.__OHPICHAMBER_RUNTIME_APIS__ ?? createConfiguredWebAPIs());
  });
