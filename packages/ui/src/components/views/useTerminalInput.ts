import React from 'react';
import { useI18n } from '@/lib/i18n';
import {
  applyTerminalModifier,
  terminalControlCharacter,
  terminalSequenceForKey,
  type TerminalModifier,
  type TerminalQuickKey,
} from '@/lib/terminalInput';
import { useZoneInteractive } from '@/components/layout/zoneInteractiveContext';
import type { TerminalController } from '@/components/terminal/TerminalViewport';
import type { TerminalAPI } from '@/lib/api/types';
import type { TerminalTab } from '@/stores/useTerminalStore';

type TerminalInputOptions = {
  terminal: TerminalAPI;
  terminalDirectory: string | null;
  activeTabId: string | null;
  activeTab: TerminalTab | undefined;
  terminalIdRef: React.RefObject<string | null>;
  directoryRef: React.RefObject<string | null>;
  activeTabIdRef: React.RefObject<string | null>;
  isTerminalVisible: boolean;
  touchInput: boolean;
  showQuickKeys: boolean;
  setConnectionError: (error: string) => void;
};

const QUICK_KEY_MAP = new Map<string, TerminalQuickKey>([
  ['Tab', 'tab'], ['Enter', 'enter'], ['Escape', 'esc'],
  ['ArrowUp', 'arrow-up'], ['ArrowDown', 'arrow-down'],
  ['ArrowLeft', 'arrow-left'], ['ArrowRight', 'arrow-right'],
]);

export const useTerminalInput = ({
  terminal, terminalDirectory, activeTabId, activeTab, terminalIdRef, directoryRef, activeTabIdRef,
  isTerminalVisible, touchInput, showQuickKeys, setConnectionError,
}: TerminalInputOptions) => {
  const { t } = useI18n();
  const terminalSessionId = activeTab?.terminalSessionId ?? null;
  const terminalLifecycle = activeTab?.lifecycle ?? 'idle';
  const [inputRecovery, setInputRecoveryState] = React.useState<'attaching' | 'reconnecting' | 'ready' | null>(null);
  const inputRecoveryRef = React.useRef(inputRecovery);
  const setInputRecovery = React.useCallback((next: typeof inputRecovery) => {
    inputRecoveryRef.current = next;
    setInputRecoveryState(next);
  }, []);
  const [activeModifier, setActiveModifier] = React.useState<TerminalModifier | null>(null);
  const terminalControllerRef = React.useRef<TerminalController | null>(null);
  const tabControllersRef = React.useRef(new Map<string, TerminalController>());
  const attachedTerminalIdRef = React.useRef<string | null>(null);

  const focusTerminalWhenWindowActive = React.useCallback(() => {
    if (touchInput || inputRecoveryRef.current) {
      return;
    }
    if (typeof document !== 'undefined' && !document.hasFocus()) {
      return;
    }
    terminalControllerRef.current?.focus();
  }, [touchInput]);

  const focusTerminalController = React.useCallback(() => {
    if (touchInput || inputRecoveryRef.current) {
      return;
    }
    terminalControllerRef.current?.focus();
  }, [touchInput]);

  React.useLayoutEffect(() => {
    terminalControllerRef.current = activeTabId ? (tabControllersRef.current.get(activeTabId) ?? null) : null;
  }, [activeTabId]);

  const registerTabController = React.useCallback((tabId: string, controller: TerminalController | null) => {
    if (controller) tabControllersRef.current.set(tabId, controller);
    else tabControllersRef.current.delete(tabId);
    if (tabId === activeTabIdRef.current) terminalControllerRef.current = controller;
  }, [activeTabIdRef]);

  const onDisconnected = React.useCallback(() => {
    attachedTerminalIdRef.current = null;
    setInputRecovery(null);
  }, [setInputRecovery]);

  const onReconnecting = React.useCallback(() => {
    attachedTerminalIdRef.current = null;
    setInputRecovery('reconnecting');
    setActiveModifier(null);
  }, [setInputRecovery]);

  const onAttached = React.useCallback((terminalId: string, running: boolean) => {
    attachedTerminalIdRef.current = running ? terminalId : null;
    if (inputRecoveryRef.current === 'reconnecting' || inputRecoveryRef.current === 'attaching') {
      setInputRecovery(running ? 'ready' : null);
    }
    focusTerminalWhenWindowActive();
  }, [focusTerminalWhenWindowActive, setInputRecovery]);

  React.useEffect(() => {
    if (!showQuickKeys || !terminalSessionId) setActiveModifier(null);
  }, [showQuickKeys, terminalSessionId]);

  // A zone opening around the terminal keeps it inert until the animation
  // settles; focus taken before that is lost.
  const zoneInteractive = useZoneInteractive();
  React.useEffect(() => {
    if (!isTerminalVisible || !zoneInteractive || touchInput) {
      return;
    }

    if (typeof window === 'undefined') {
      focusTerminalWhenWindowActive();
      return;
    }

    const rafId = window.requestAnimationFrame(() => {
      focusTerminalWhenWindowActive();
    });

    return () => {
      window.cancelAnimationFrame(rafId);
    };
  }, [activeTabId, focusTerminalWhenWindowActive, isTerminalVisible, touchInput, zoneInteractive]);

  // Touch terminals have no right-click menu and no paste shortcut, so the
  // toolbar offers Paste next to Copy. The clipboard read starts inside the
  // click, which iOS and Android require.
  const handlePasteClipboard = React.useCallback(() => {
    if (!inputRecoveryRef.current) void terminalControllerRef.current?.pasteClipboard();
  }, []);

  const handleViewportInput = React.useCallback(
    (data: string) => {
      if (!data || inputRecoveryRef.current) {
        return;
      }

      const terminalId = terminalIdRef.current;
      if (!terminalId || terminalLifecycle === 'exited') return;
      if (attachedTerminalIdRef.current !== terminalId) {
        setInputRecovery('attaching');
        setActiveModifier(null);
        return;
      }

      const payload = activeModifier ? applyTerminalModifier(data, activeModifier) : data;
      void terminal.sendInput(terminalId, payload, directoryRef.current, { requireAttachment: true }).catch((error) => {
        if (!inputRecoveryRef.current) {
          setConnectionError(
            error instanceof Error ? error.message : t('terminalView.error.sendInputFailed')
          );
        }
      });

      if (activeModifier) {
        setActiveModifier(null);
        focusTerminalController();
      }
    },
    [activeModifier, directoryRef, focusTerminalController, setConnectionError, setInputRecovery, t, terminal, terminalIdRef, terminalLifecycle]
  );

  const resumeTerminalInput = React.useCallback(() => {
    if (inputRecoveryRef.current !== 'ready') return;
    setInputRecovery(null);
    terminalControllerRef.current?.focus();
  }, [setInputRecovery]);

  const handleViewportReply = React.useCallback((tabId: string, data: string) => {
    const terminalId = terminalIdRef.current;
    if (!data || !terminalId || tabId !== activeTabIdRef.current
      || terminalId !== attachedTerminalIdRef.current) return;
    void terminal.sendInput(terminalId, data, directoryRef.current, { requireAttachment: true }).catch(() => undefined);
  }, [activeTabIdRef, directoryRef, terminal, terminalIdRef]);

  const handleModifierToggle = React.useCallback(
    (modifier: TerminalModifier) => {
      setActiveModifier((current) => (current === modifier ? null : modifier));
      focusTerminalController();
    },
    [focusTerminalController, setActiveModifier]
  );

  const handleQuickKeyPress = React.useCallback(
    (key: TerminalQuickKey) => {
      const sequence = terminalSequenceForKey(key, activeModifier);
      if (!sequence) {
        return;
      }
      handleViewportInput(sequence);
      setActiveModifier(null);
      focusTerminalController();
    },
    [activeModifier, focusTerminalController, handleViewportInput, setActiveModifier]
  );

  const handleQuickKeyDown = React.useCallback((event: KeyboardEvent) => {
    if (event.repeat) return;
    const rawKey = event.key;
    if (!rawKey || rawKey === 'Control' || rawKey === 'Meta' || rawKey === 'Alt' || rawKey === 'Shift') return;

    const quickKey = QUICK_KEY_MAP.get(rawKey);
    if (quickKey) {
      event.preventDefault();
      event.stopPropagation();
      handleQuickKeyPress(quickKey);
      return;
    }

    if (activeModifier !== 'ctrl') return;

    const code = event.code ?? '';
    const upperKey =
      rawKey.length === 1 && /[a-zA-Z]/.test(rawKey)
        ? rawKey.toUpperCase()
        : (code.startsWith('Key') && code.length === 4 ? code.slice(3).toUpperCase() : null);

    if (upperKey && upperKey.length === 1 && upperKey >= 'A' && upperKey <= 'Z') {
      const controlCode = terminalControlCharacter(upperKey);
      if (!controlCode) return;
      event.preventDefault();
      event.stopPropagation();
      handleViewportInput(controlCode);
      setActiveModifier(null);
      focusTerminalController();
    }
  }, [activeModifier, focusTerminalController, handleQuickKeyPress, handleViewportInput, setActiveModifier]);

  React.useEffect(() => {
    if (!showQuickKeys || !activeModifier || !terminalSessionId) return;
    window.addEventListener('keydown', handleQuickKeyDown);
    return () => window.removeEventListener('keydown', handleQuickKeyDown);
  }, [activeModifier, handleQuickKeyDown, showQuickKeys, terminalSessionId]);

  const terminalViewportKey = `${terminalDirectory ?? 'no-dir'}::${activeTabId ?? 'no-tab'}`;

  React.useEffect(() => {
    if (!isTerminalVisible || touchInput) {
      return;
    }
    const controller = terminalControllerRef.current;
    if (!controller) {
      return;
    }
    const fitOnce = () => {
      controller.fit();
    };
    if (typeof window !== 'undefined') {
      const rafId = window.requestAnimationFrame(() => {
        fitOnce();
        focusTerminalWhenWindowActive();
      });
      const timeoutIds = [220, 400].map((delay) => window.setTimeout(fitOnce, delay));
      return () => {
        window.cancelAnimationFrame(rafId);
        timeoutIds.forEach((id) => window.clearTimeout(id));
      };
    }
    fitOnce();
  }, [focusTerminalWhenWindowActive, isTerminalVisible, touchInput, terminalViewportKey, terminalSessionId]);

  React.useEffect(() => {
    if (!isTerminalVisible || !touchInput) return;
    let fitFrame: number | null = null;
    const handleKeyboardSettled = () => {
      if (fitFrame !== null) window.cancelAnimationFrame(fitFrame);
      fitFrame = window.requestAnimationFrame(() => {
        fitFrame = null;
        terminalControllerRef.current?.fit();
      });
    };
    window.addEventListener('oc:keyboard-settled', handleKeyboardSettled);
    return () => {
      window.removeEventListener('oc:keyboard-settled', handleKeyboardSettled);
      if (fitFrame !== null) window.cancelAnimationFrame(fitFrame);
    };
  }, [isTerminalVisible, terminalViewportKey, touchInput]);

  return {
    onAttached, onDisconnected, onReconnecting,
    terminalControllerRef, registerTabController, handleViewportInput, handleViewportReply,
    inputRecovery, resumeTerminalInput, handlePasteClipboard,
    activeModifier, handleModifierToggle, handleQuickKeyPress,
  };
};
