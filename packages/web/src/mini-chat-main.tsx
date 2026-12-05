import { createConfiguredWebAPIs } from './runtimeConfig';
import '@ohpichamber/ui/index.css';
import '@ohpichamber/ui/styles/fonts';
import { importWithChunkRecovery } from '@ohpichamber/ui/lib/chunkLoadRecovery';

window.__OHPICHAMBER_RUNTIME_APIS__ = createConfiguredWebAPIs();


void importWithChunkRecovery(() => import('@ohpichamber/ui/apps/renderElectronMiniChatApp'))
  .then(({ renderElectronMiniChatApp }) => {
    renderElectronMiniChatApp(window.__OHPICHAMBER_RUNTIME_APIS__ ?? createConfiguredWebAPIs());
  });
