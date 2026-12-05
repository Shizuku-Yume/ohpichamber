import { hasElectronRuntime } from '@/lib/desktop';

export const canDriveBrowserPage = (): boolean => hasElectronRuntime();
