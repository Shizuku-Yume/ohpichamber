import React from 'react';
import { useSessionUIStore } from '@/sync/session-ui-store';
import { useEffectiveDirectory } from '@/hooks/useEffectiveDirectory';
import { useThemeSystem } from '@/contexts/useThemeSystem';
import { useFontPreferences } from '@/hooks/useFontPreferences';
import { CODE_FONT_OPTION_MAP, DEFAULT_MONO_FONT } from '@/lib/fontOptions';
import { convertThemeToXterm } from '@/lib/terminalTheme';
import { usePageColors } from '@/hooks/usePageColors';
import { TerminalViewport, type TerminalController } from '@/components/terminal/TerminalViewport';
import type { RuntimeAPIs } from '@/lib/api/types';
import type { MonoFontOption } from '@/lib/fontOptions';
import type { TerminalTheme } from '@/lib/terminalTheme';
import { cn } from '@/lib/utils';
import { useUIStore } from '@/stores/useUIStore';
import { Button } from '@/components/ui/button';
import { useDeviceInfo } from '@/lib/device';
import { useRuntimeAPIs } from '@/hooks/useRuntimeAPIs';
import { useI18n } from '@/lib/i18n';
import { useTerminalStore } from '@/stores/useTerminalStore';
import { TerminalQuickKeys } from './TerminalQuickKeys';
import { TerminalViewToolbar } from './TerminalViewToolbar';
import { useTerminalConnection } from './useTerminalConnection';

type TerminalViewProps = {
 visible?: boolean;
 directory?: string | null;
 onLastTabClosed?: () => void;
};

type TerminalTabViewportProps = {
 directory: string;
 tabId: string;
 isActive: boolean;
 isTerminalVisible: boolean;
 registerController: (tabId: string, controller: TerminalController | null) => void;
 onInput: (data: string) => void;
 onReply: (tabId: string, data: string) => void;
 onResize: (cols: number, rows: number) => void;
 onProvisionalSize: (cols: number, rows: number) => void;
 theme: TerminalTheme;
 monoFont: MonoFontOption;
 fontFamily: string;
 fontSize: number;
 enableTouchScroll: boolean;
 /** Linux's native PRIMARY buffer, absent in browsers and remote pages. */
 clipboard: RuntimeAPIs['clipboard'];
};

const TerminalTabViewport: React.FC<TerminalTabViewportProps> = ({
 directory, tabId, isActive, isTerminalVisible, registerController,
 onInput, onReply, onResize, onProvisionalSize, theme, monoFont, fontFamily, fontSize, enableTouchScroll, clipboard,
}) => {
 // Scrollback is a leaf subscription: streaming output must not rerender the tab strip.
 const chunks = useTerminalStore((s) => s.getBuffer(directory, tabId).chunks);
 const viewportKey = `${directory}::${tabId}`;
 return (
  <div className={cn('h-full w-full', !isActive && 'hidden')}>
   <TerminalViewport
    ref={(controller) => registerController(tabId, controller)}
    sessionKey={viewportKey}
    chunks={chunks}
    onInput={onInput}
    onReply={(data) => onReply(tabId, data)}
    onResize={onResize}
    onProvisionalSize={onProvisionalSize}
    theme={theme}
    monoFont={monoFont}
    fontFamily={fontFamily}
    fontSize={fontSize}
    enableTouchScroll={enableTouchScroll}
    autoFocus={isTerminalVisible && isActive}
    isVisible={isTerminalVisible && isActive}
    clipboard={clipboard}
   />
  </div>
 );
};

export const TerminalView: React.FC<TerminalViewProps> = ({ visible, directory, onLastTabClosed }) => {
 const { t } = useI18n();
 const { terminal, runtime, clipboard } = useRuntimeAPIs();
 const { currentTheme } = useThemeSystem();
 const pageBackground = usePageColors().background;
 const { monoFont } = useFontPreferences();
 const terminalFontSize = useUIStore(state => state.terminalFontSize);
 const { isMobile, isTablet, hasTouchOnlyPointer } = useDeviceInfo();
 const isTouchTerminal = isMobile || isTablet;
 const touchInput = (isTouchTerminal || hasTouchOnlyPointer) && runtime.platform === 'web';
 const showTerminalQuickKeysOnDesktop = useUIStore((state) => state.showTerminalQuickKeysOnDesktop);
 const showQuickKeys = isTouchTerminal || showTerminalQuickKeysOnDesktop;

 const currentSessionId = useSessionUIStore((s) => s.currentSessionId);
 const newSessionDraft = useSessionUIStore((s) => s.newSessionDraft);
 const hasActiveContext = currentSessionId !== null || newSessionDraft?.open === true;

 const contextDirectory = useEffectiveDirectory() ?? null;
 const targetDirectory = directory ?? null;
 const terminalDirectory = targetDirectory || contextDirectory;
 const hasExplicitTerminalTarget = targetDirectory !== null;
 const directoryTerminalState = useTerminalStore((s) => terminalDirectory ? s.getDirectoryState(terminalDirectory) : undefined);

 const activeTabId = React.useMemo(() => {
  if (!directoryTerminalState) return null;
  return directoryTerminalState.activeTabId ?? directoryTerminalState.tabs[0]?.id ?? null;
 }, [directoryTerminalState]);

 const activeTab = React.useMemo(() => {
  if (!directoryTerminalState) return undefined;
  if (!activeTabId) return directoryTerminalState.tabs[0];
  return (
   directoryTerminalState.tabs.find((tab) => tab.id === activeTabId) ??
   directoryTerminalState.tabs[0]
  );
 }, [directoryTerminalState, activeTabId]);

 const isTerminalVisible = visible ?? false;
 const {
  input, connectionError, isFatalError, isRestarting, hasOpenedTerminalViewport,
  handleRestart, handleCreateTab, handleSelectTab, handleCloseTab,
  handleViewportResize, handleProvisionalSize,
 } = useTerminalConnection({
  terminal, terminalDirectory, activeTabId, activeTab, hasActiveContext, hasExplicitTerminalTarget,
  isTerminalVisible, touchInput, showQuickKeys, onLastTabClosed,
  appearance: {
   themeMode: currentTheme.metadata.variant === 'light' ? 'light' : 'dark',
   terminalBackground: pageBackground,
   terminalForeground: currentTheme.colors.syntax.base.foreground,
  },
 });
 const { inputRecovery, resumeTerminalInput } = input;

 const resolvedFontStack = React.useMemo(() => {
  const defaultStack = CODE_FONT_OPTION_MAP[DEFAULT_MONO_FONT].stack;
  if (typeof window === 'undefined') {
   const fallbackDefinition =
    CODE_FONT_OPTION_MAP[monoFont] ?? CODE_FONT_OPTION_MAP[DEFAULT_MONO_FONT];
   return fallbackDefinition.stack;
  }

  const root = window.getComputedStyle(document.documentElement);
  const cssStack = root.getPropertyValue('--font-family-mono');
  if (cssStack && cssStack.trim().length > 0) {
   return cssStack.trim();
  }

  const definition =
   CODE_FONT_OPTION_MAP[monoFont] ?? CODE_FONT_OPTION_MAP[DEFAULT_MONO_FONT];
  return definition.stack ?? defaultStack;
 }, [monoFont]);

 const xtermTheme = React.useMemo(() => convertThemeToXterm(currentTheme, pageBackground), [currentTheme, pageBackground]);

 if (!hasActiveContext) {
  return (
   <div className="flex h-full items-center justify-center p-4 text-center text-sm text-muted-foreground">
    {t('terminalView.empty.selectSession')}
   </div>
  );
 }

 if (!terminalDirectory) {
  return (
   <div className="flex h-full flex-col items-center justify-center gap-2 p-4 text-center text-sm text-muted-foreground">
    <p>{t('terminalView.empty.noWorkingDirectoryForSession')}</p>
    <Button type="button" size="sm" onClick={handleRestart}>
     {t('terminalView.actions.retry')}
    </Button>
   </div>
  );
 }

 const quickKeys = showQuickKeys ? (
  <TerminalQuickKeys
   isTouchTerminal={isTouchTerminal}
   disabled={!activeTab?.terminalSessionId || activeTab.isConnecting || isRestarting || inputRecovery !== null}
   activeModifier={input.activeModifier}
   onToggle={input.handleModifierToggle}
   onPress={input.handleQuickKeyPress}
  />
 ) : null;

 return (
  <div className="flex h-full flex-col overflow-hidden bg-[var(--surface-background)]">
   {directoryTerminalState ? (
    <TerminalViewToolbar
     terminalDirectory={terminalDirectory}
     contextDirectory={contextDirectory}
     sessionKey={currentSessionId ?? (newSessionDraft?.open ? 'draft' : null)}
     tabs={directoryTerminalState.tabs}
     activeTab={activeTab}
     activeTabId={activeTabId}
     terminalControllerRef={input.terminalControllerRef}
     isTouchTerminal={isTouchTerminal}
     inputPaused={inputRecovery !== null}
     isRestarting={isRestarting}
     onRestart={handleRestart}
     onCreate={handleCreateTab}
     onSelect={handleSelectTab}
     onClose={handleCloseTab}
     onPaste={touchInput ? input.handlePasteClipboard : undefined}
    />
   ) : null}
   {!isTouchTerminal && quickKeys}

   {/* Terminal output is left to right in every language. */}
   <div
    dir="ltr"
    className="relative flex-1 overflow-hidden"
    style={{ backgroundColor: xtermTheme.background }}
   >
    <div className="oc-terminal-output h-full w-full box-border ps-4 pe-1.5 pt-3 pb-4">
     {/* The tab owns the viewport. Resolving or restarting a PTY must not remount the emulator. */}
     {hasOpenedTerminalViewport ? directoryTerminalState?.tabs.map(({ id: tabId }) => (
      <TerminalTabViewport
       key={`${terminalDirectory}::${tabId}`}
       directory={terminalDirectory}
       tabId={tabId}
       isActive={tabId === activeTabId}
       isTerminalVisible={isTerminalVisible}
       registerController={input.registerTabController}
       onInput={input.handleViewportInput}
       onReply={input.handleViewportReply}
       onResize={handleViewportResize}
       onProvisionalSize={handleProvisionalSize}
       theme={xtermTheme}
       monoFont={monoFont}
       fontFamily={resolvedFontStack}
       fontSize={terminalFontSize}
       enableTouchScroll={touchInput}
       clipboard={clipboard}
      />
     )) : null}
    </div>
    {!inputRecovery && connectionError && (
     <div className="absolute inset-x-0 bottom-0 bg-[var(--status-error-background)] px-3 py-2 text-xs text-[var(--status-error-text)] flex items-center justify-between gap-2">
      <span>{connectionError}</span>
      {isFatalError && isTouchTerminal && (
       <Button
        size="xs"
        variant="secondary"
        onClick={handleRestart}
        disabled={isRestarting}
        title={t('terminalView.actions.hardRestartTitle')}
        type="button"
       >
        {t('terminalView.actions.hardRestart')}
       </Button>
      )}
     </div>
    )}
   </div>
   {inputRecovery && (
    <div className="flex shrink-0 items-center justify-between gap-2 border-t border-border/40 bg-[var(--surface-background)] px-3 py-2 text-xs text-muted-foreground">
     <span role="status">{t(inputRecovery === 'ready' ? 'terminalView.status.inputPaused'
      : inputRecovery === 'reconnecting' ? 'contextPanel.surface.status.reconnecting'
       : 'contextPanel.surface.status.connecting')}</span>
     {inputRecovery === 'ready' && (
      <Button type="button" size="sm" variant="secondary" onClick={resumeTerminalInput}>
       {t('terminalView.actions.resumeInput')}
      </Button>
     )}
    </div>
   )}
   {isTouchTerminal && quickKeys}
  </div>
 );
};
