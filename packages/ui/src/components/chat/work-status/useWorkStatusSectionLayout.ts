import React from 'react';

import { useUIStore } from '@/stores/useUIStore';
import {
  areAllWorkStatusSectionsHidden,
  resolveWorkStatusSectionOrder,
  type WorkStatusPanelSectionId,
} from './sections';
import { useUnavailableWorkStatusSections } from './useUnavailableWorkStatusSections';

const useWorkStatusHiddenSections = () => {
  const isMobile = useUIStore((state) => state.isMobile);
  const hidden = useUIStore((state) => (isMobile ? state.mobileWorkStatusHiddenSections : state.workStatusHiddenSections));
  const setSectionVisible = useUIStore((state) => (isMobile ? state.setMobileWorkStatusSectionVisible : state.setWorkStatusSectionVisible));
  const setHiddenSections = useUIStore((state) => (isMobile ? state.setMobileWorkStatusHiddenSections : state.setWorkStatusHiddenSections));
  return { hidden, setSectionVisible, setHiddenSections };
};

export type WorkStatusSectionLayout = {
  sectionOrder: WorkStatusPanelSectionId[];
  hiddenSections: readonly string[];
  allSectionsHidden: boolean;
};

export const useWorkStatusSectionLayout = (): WorkStatusSectionLayout => {
  const { hidden } = useWorkStatusHiddenSections();
  const storedOrder = useUIStore((state) => state.workStatusSectionOrder);
  const unavailableSections = useUnavailableWorkStatusSections();
  const sectionOrder = React.useMemo(
    () => resolveWorkStatusSectionOrder(storedOrder, unavailableSections),
    [storedOrder, unavailableSections],
  );
  return {
    sectionOrder,
    hiddenSections: hidden,
    allSectionsHidden: areAllWorkStatusSectionsHidden(hidden, unavailableSections),
  };
};
