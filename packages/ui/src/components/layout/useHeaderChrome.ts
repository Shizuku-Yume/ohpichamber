import React, { useEffect } from 'react';
import { useDesktopWindowControlsLayout } from '@/hooks/useDesktopWindowControlsLayout';
import { useDeviceInfo, useTabletStandalonePwaRuntime } from '@/lib/device';
import { canUseElectronDesktopIPC, getDesktopMacosMajorVersion, invokeDesktop, isDesktopShell, startDesktopWindowDrag } from '@/lib/desktop';

export const useHeaderChrome = (isSidebarOpen: boolean) => {
  const { isMobile } = useDeviceInfo();
  const headerRef = React.useRef<HTMLElement | null>(null);

  const [isDesktopApp, setIsDesktopApp] = React.useState<boolean>(() => {
    if (typeof window === 'undefined') {
      return false;
    }
    return isDesktopShell();
  });
  const hasElectronDesktopIPC = React.useMemo(() => canUseElectronDesktopIPC(), []);
  const isTabletStandalonePwa = useTabletStandalonePwaRuntime();
  const [isDesktopWindowFullscreen, setIsDesktopWindowFullscreen] = React.useState(false);

  const isMacPlatform = React.useMemo(() => {
    if (typeof navigator === 'undefined') {
      return false;
    }
    return /Macintosh|Mac OS X/.test(navigator.userAgent || '');
  }, []);

  const { usesFramelessChrome, side: windowControlsSide } = useDesktopWindowControlsLayout();

  const macosMajorVersion = React.useMemo(() => {
    if (typeof window === 'undefined') {
      return null;
    }

    const injected = getDesktopMacosMajorVersion();
    if (injected > 0) {
      return injected;
    }

    // external: https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/User-Agent Safari can report the legacy Mac OS X 10_15_7 platform version.
    if (typeof navigator === 'undefined') {
      return null;
    }
    const match = (navigator.userAgent || '').match(/Mac OS X (\d+)[._](\d+)/);
    if (!match) {
      return null;
    }
    const first = Number.parseInt(match[1], 10);
    const second = Number.parseInt(match[2], 10);
    if (Number.isNaN(first)) {
      return null;
    }
    return first === 10 ? second : first;
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    setIsDesktopApp(isDesktopShell());
  }, []);

  const titlebarLeftInset = React.useMemo(() => {
    if (isDesktopApp && isMacPlatform && !isDesktopWindowFullscreen) {
      return '88px';
    }
    if (isTabletStandalonePwa) {
      return 'max(calc(0.75rem + var(--oc-wco-left-inset, 0px)), 5.5rem)';
    }
    if (!isDesktopApp || usesFramelessChrome) {
      return 'calc(0.75rem + var(--oc-wco-left-inset, 0px))';
    }
    return '0.75rem';
  }, [isDesktopApp, isDesktopWindowFullscreen, isMacPlatform, isTabletStandalonePwa, usesFramelessChrome]);
  const titlebarRightInset = (!isDesktopApp || usesFramelessChrome)
    ? 'calc(0.625rem + var(--oc-wco-right-inset, 0px))'
    : '0.625rem';
  const endEdgeOwnedByInWindowControls = usesFramelessChrome && windowControlsSide !== 'left';

  useEffect(() => {
    if (typeof document === 'undefined') {
      return;
    }
    document.documentElement.style.setProperty('--oc-titlebar-start-inset', titlebarLeftInset);
    document.documentElement.style.setProperty('--oc-titlebar-left-inset', titlebarLeftInset);
  }, [titlebarLeftInset]);

  const headerInsetSpacerWidth = isSidebarOpen ? '0.75rem' : 'var(--oc-titlebar-start-inset, 0.75rem)';
  const headerControlsSpacerWidth = isSidebarOpen
    ? '0px'
    : 'calc(var(--oc-titlebar-controls-width, 5.5rem) + 0.5rem)';

  useEffect(() => {
    if (!isDesktopApp || !isMacPlatform) {
      setIsDesktopWindowFullscreen(false);
      return;
    }

    let disposed = false;

    const syncFullscreenState = async () => {
      try {
        const fullscreen = await invokeDesktop<boolean>('desktop_is_window_fullscreen');
        if (!disposed) {
          setIsDesktopWindowFullscreen(fullscreen === true);
        }
      } catch {
        if (!disposed) {
          setIsDesktopWindowFullscreen(false);
        }
      }
    };

    const onResize = () => {
      void syncFullscreenState();
    };

    void syncFullscreenState();
    window.addEventListener('ohpichamber:window-resized', onResize);

    return () => {
      disposed = true;
      window.removeEventListener('ohpichamber:window-resized', onResize);
    };
  }, [isDesktopApp, isMacPlatform]);

  const macosHeaderSizeClass = React.useMemo(() => {
    if (!isDesktopApp || !isMacPlatform || macosMajorVersion === null) {
      return '';
    }
    if (macosMajorVersion >= 26) {
      return 'h-11';
    }
    if (macosMajorVersion <= 15) {
      return 'h-14';
    }
    return '';
  }, [isDesktopApp, isMacPlatform, macosMajorVersion]);

  const titlebarMinHeight = React.useMemo(() => {
    if (isDesktopApp && isMacPlatform && !isDesktopWindowFullscreen) {
      return macosMajorVersion !== null && macosMajorVersion <= 15 ? '56px' : '44px';
    }
    return '0px';
  }, [isDesktopApp, isDesktopWindowFullscreen, isMacPlatform, macosMajorVersion]);

  const headerChromeStyle = React.useMemo<React.CSSProperties>(() => {
    const remFloor = isDesktopApp && isMacPlatform ? '2.75rem' : '3rem';
    const height = `max(${remFloor}, ${titlebarMinHeight}, var(--oc-wco-titlebar-height, 0px))`;

    const sizesItsOwnHeader = isDesktopApp && !usesFramelessChrome;

    if (sizesItsOwnHeader && titlebarMinHeight === '0px') {
      return {};
    }

    const style: React.CSSProperties = { minHeight: height, height };
    if (!endEdgeOwnedByInWindowControls && !sizesItsOwnHeader) {
      style.paddingInlineEnd = titlebarRightInset;
    }
    return style;
  }, [endEdgeOwnedByInWindowControls, isDesktopApp, isMacPlatform, titlebarRightInset, titlebarMinHeight, usesFramelessChrome]);

  const publishedHeaderHeightRef = React.useRef<number | null>(null);
  const publishHeaderHeight = React.useCallback((height: number | undefined) => {
    if (!height || height === publishedHeaderHeightRef.current) {
      return;
    }
    publishedHeaderHeightRef.current = height;
    document.documentElement.style.setProperty('--oc-header-height', `${height}px`);
  }, []);
  const updateHeaderHeight = React.useCallback(() => {
    if (typeof document === 'undefined') {
      return;
    }
    publishHeaderHeight(headerRef.current?.getBoundingClientRect().height);
  }, [publishHeaderHeight]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }

    updateHeaderHeight();

    const node = headerRef.current;
    if (!node || typeof ResizeObserver === 'undefined') {
      return () => { };
    }

    let rafId = 0;
    const scheduleUpdate = () => {
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        updateHeaderHeight();
      });
    };

    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      publishHeaderHeight(entry?.borderBoxSize?.[0]?.blockSize ?? entry?.target.getBoundingClientRect().height);
    });

    observer.observe(node);
    window.addEventListener('resize', scheduleUpdate);
    window.addEventListener('orientationchange', scheduleUpdate);

    return () => {
      if (rafId) cancelAnimationFrame(rafId);
      observer.disconnect();
      window.removeEventListener('resize', scheduleUpdate);
      window.removeEventListener('orientationchange', scheduleUpdate);
    };
  }, [publishHeaderHeight, updateHeaderHeight]);

  useEffect(() => {
    updateHeaderHeight();
  }, [updateHeaderHeight, isMobile, macosHeaderSizeClass]);

  const handleDragStart = React.useCallback(async (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (target.closest('.app-region-no-drag')) {
      return;
    }
    if (target.closest('button, a, input, select, textarea')) {
      return;
    }
    if (e.button !== 0) {
      return;
    }
    if (isDesktopApp) {
      await startDesktopWindowDrag();
    }
  }, [isDesktopApp]);

  return {
    isMobile,
    headerRef,
    hasElectronDesktopIPC,
    windowControlsSide,
    endEdgeOwnedByInWindowControls,
    headerInsetSpacerWidth,
    headerControlsSpacerWidth,
    macosHeaderSizeClass,
    headerChromeStyle,
    handleDragStart,
  };
};
