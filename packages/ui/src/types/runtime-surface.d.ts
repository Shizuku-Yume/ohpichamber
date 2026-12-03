import type { HostedSurface } from '@/lib/runtimeSurface';

declare global {
  interface Window {
    __OHPICHAMBER_SURFACE__?: HostedSurface;
  }
}
