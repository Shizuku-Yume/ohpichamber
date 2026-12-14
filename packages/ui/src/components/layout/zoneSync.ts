import { z } from 'zod';
import { isContextPanelMode } from '@/lib/surfaces/modes';
import { zonePlacementSchema, zoneOfMode, type ContextZonePlacement } from '@/lib/workspace/zones';
import { adoptWithoutSaving } from '@/stores/ui/persistence';
import { getSafeStorage } from '@/stores/utils/safeStorage';
import { useUIStore } from '@/stores/useUIStore';

const UI_STORE_KEY = 'ui-store';

const persistedPlacementSchema = z.object({
  state: z.object({ contextSurfaceZones: z.record(z.string(), z.unknown()) }),
});

export const readPersistedZonePlacement = (raw: string | null): ContextZonePlacement | null => {
  if (!raw) return null;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return null;
  }
  const parsed = persistedPlacementSchema.safeParse(json);
  return parsed.success ? zonePlacementSchema.parse(parsed.data.state.contextSurfaceZones) : null;
};

type UIStoreApi = typeof useUIStore;
type StorageEventTarget = {
  addEventListener(type: 'storage', listener: (event: StorageEvent) => void): void;
  removeEventListener(type: 'storage', listener: (event: StorageEvent) => void): void;
};

export const followZonePlacementOfOtherWindows = (
  store: UIStoreApi = useUIStore,
  target: StorageEventTarget = window,
): (() => void) => {
  const onStorage = (event: StorageEvent) => {
    if (event.key !== UI_STORE_KEY || !readPersistedZonePlacement(event.newValue)) return;
    const incoming = readPersistedZonePlacement(getSafeStorage().getItem(UI_STORE_KEY));
    if (!incoming) return;
    const current = store.getState().contextSurfaceZones;
    const modes = new Set([...Object.keys(current), ...Object.keys(incoming)].filter(isContextPanelMode));
    adoptWithoutSaving(() => {
      for (const mode of modes) {
        const zone = zoneOfMode(incoming, mode);
        if (zone !== zoneOfMode(current, mode)) {
          store.getState().moveContextSurfaceToZone(mode, zone);
        }
      }
    });
  };
  target.addEventListener('storage', onStorage);
  return () => target.removeEventListener('storage', onStorage);
};
