import { expect, test } from 'bun:test';
import { registerBackLayer } from '@/lib/mobileBackLayers';
import { revealMobilePages } from './useMobileDeepLinkHandlers';

test('opening a page clears settings, old overlays and sessions, placing only a received page id over the drawer', () => {
  const steps: string[] = [];
  const release = registerBackLayer(() => steps.push('overlay'));
  const shell: Parameters<typeof revealMobilePages>[0] = {
    setOpenReceivedPage: (page) => steps.push(page?.receivedId ?? 'reset'),
    closeSurface: () => steps.push('settings'),
    setSessionsSheetOpen: (open) => steps.push(`sessions:${open}`),
    setWorkspaceTab: (tab) => steps.push(tab),
    setWorkspaceOpen: (open) => steps.push(`drawer:${open}`),
  };
  try {
    const receivedId = `rp_${'a'.repeat(32)}`;
    const list = ['overlay', 'reset', 'settings', 'sessions:false', 'pages', 'drawer:true'];
    revealMobilePages(shell, { receivedId, title: 'Demo' });
    expect(steps.splice(0)).toEqual([...list, receivedId]);
    revealMobilePages(shell, { receivedId: '../settings', title: 'Invalid' });
    expect(steps.splice(0)).toEqual(list);
    revealMobilePages(shell, null);
    expect(steps).toEqual(list);
  } finally {
    release();
  }
});
