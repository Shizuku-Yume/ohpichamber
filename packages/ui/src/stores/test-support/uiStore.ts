import { useUIStore } from '../useUIStore';

export const resetUIStore = (): void => {
  useUIStore.setState(useUIStore.getInitialState(), true);
};
