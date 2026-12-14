import React from 'react';
import { createPortal } from 'react-dom';
import { DictationTargetRevision } from '@/components/chat/composer/input/useComposerDictationState';

import { Button } from '@/components/ui/button';
import { Icon } from '@/components/icon/Icon';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import { runtimeFetch } from '@/lib/runtime-fetch';
import { useDictation } from '@/hooks/useDictation';
import { useWaitingBlink } from '@/hooks/useDurationTicker';
import { DictationWaveform } from '@/components/dictation/DictationWaveform';
import { isDictationCaptureSupported } from '@/lib/dictation/use-dictation-audio-source';
import { useConfigStore } from '@/stores/useConfigStore';
import { useUIStore } from '@/stores/useUIStore';
import { formatShortcutForDisplay, getEffectiveShortcutCombo } from '@/lib/shortcuts';
import { TooltipLabelWithShortcut } from '@/components/ui/action-toolbar';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';

let recordingOwner: symbol | null = null;

interface ComposerDictationProps {
 radius?: number | string;
 isMobile: boolean;
 footerIconButtonClass: string;
 footerPaddingClass: string;
 iconSizeClass: string;
 sendIconSizeClass: string;
 disabled?: boolean;
 onInsert: (text: string) => void;
 onInsertAndSend: (text: string) => void;
    onStart?: () => void;
    onSendStart?: () => void;
 onActiveChange?: (active: boolean) => void;
    onContentHeightChange?: (height: number | null) => void;
    renderTrigger?: boolean;
    topAccessory?: React.ReactNode;
}

const formatDuration = (seconds: number): string => {
 const mins = Math.floor(seconds / 60);
 const secs = seconds % 60;
 return `${mins}:${String(secs).padStart(2, '0')}`;
};

const useModelDownloadProgress = (active: boolean): number | null => {
 const sttLocalModel = useConfigStore((state) => state.sttLocalModel);
 const [percent, setPercent] = React.useState<number | null>(null);

 React.useEffect(() => {
  if (!active) {
   setPercent(null);
   return;
  }
  let cancelled = false;
  const poll = async () => {
   try {
    const response = await runtimeFetch('/api/dictation/status', {
     query: { provider: 'local', localModel: sttLocalModel },
    });
    if (!response.ok || cancelled) {
     return;
    }
    const data = await response.json();
    const modelId = data?.activeModel ?? sttLocalModel;
    const model = Array.isArray(data?.models)
     ? data.models.find((m: { id: string }) => m.id === modelId)
     : null;
    if (!cancelled) {
     setPercent(Number.isFinite(model?.downloadProgress) ? (model?.downloadProgress ?? null) : null);
    }
   } catch {
    // Display-only; keep the previous value.
   }
  };
  void poll();
  const interval = setInterval(() => {
   void poll();
  }, 2000);
  return () => {
   cancelled = true;
   clearInterval(interval);
  };
 }, [active, sttLocalModel]);

 return active ? percent : null;
};

type Footer = { node: HTMLSpanElement; props: ComposerDictationProps };
const FooterContext = React.createContext<React.Dispatch<React.SetStateAction<Footer | null>> | null>(null);

// The footer can disappear during selection. Keep a single recorder in the
// column, and move only its controls between the footer and the compact row.
export function ComposerRecordingHost({ children, covered, onRecordingChange }: {
 children: React.ReactNode;
 covered: boolean;
 onRecordingChange: (active: boolean) => void;
}) {
 const revision = React.useRef(0);
 const [footer, setFooter] = React.useState<Footer | null>(null);
 const [active, setActive] = React.useState(false);
 const lastProps = React.useRef<ComposerDictationProps | null>(null);
 React.useLayoutEffect(() => {
  if (footer) lastProps.current = footer.props;
  else if (!active) lastProps.current = null;
 }, [active, footer]);
 const report = React.useCallback((value: boolean) => {
  setActive(value);
  onRecordingChange(value);
 }, [onRecordingChange]);
 const props = footer?.props ?? (active ? lastProps.current : null);
 return (
  <DictationTargetRevision.Provider value={revision}>
   <FooterContext.Provider value={setFooter}>{children}</FooterContext.Provider>
   {props ? <Recorder {...props} footer={footer?.node} compact={covered || !footer} report={report} /> : null}
  </DictationTargetRevision.Provider>
 );
}

export function ComposerDictation(props: ComposerDictationProps) {
 const register = React.useContext(FooterContext);
 const ref = React.useRef<HTMLSpanElement>(null);
 React.useLayoutEffect(() => {
  const node = ref.current;
  if (!node || !register) return;
  register({ node, props });
  return () => register((current) => current?.node === node ? null : current);
 }, [register, props]);
 return register ? <span className="contents" ref={ref} /> : <Recorder {...props} />;
}

type RecorderProps = ComposerDictationProps & {
 footer?: HTMLSpanElement;
 compact?: boolean;
 report?: (active: boolean) => void;
};

const Recorder: React.FC<RecorderProps> = ({
 footer,
 compact = false,
 report,
 radius,
 isMobile,
 footerIconButtonClass,
 footerPaddingClass,
 iconSizeClass,
 sendIconSizeClass,
 disabled,
 onInsert,
 onInsertAndSend,
 onStart,
 onSendStart,
 onActiveChange,
 onContentHeightChange,
 renderTrigger = true,
 topAccessory,
}) => {
 const { t } = useI18n();
 const dictationEnabled = useConfigStore((state) => state.dictationEnabled);
 const dictationAutoSend = useConfigStore((state) => state.dictationAutoSend);
 const shortcutOverrides = useUIStore((state) => state.shortcutOverrides);
 const dictationShortcut = formatShortcutForDisplay(getEffectiveShortcutCombo('toggle_dictation', shortcutOverrides), '');
 const [supported] = React.useState(isDictationCaptureSupported);

 const [owner] = React.useState(() => Symbol('composer'));
 const revision = React.useContext(DictationTargetRevision);
 const confirmed = React.useRef<number | undefined>(undefined);
 const pendingActionRef = React.useRef<'insert' | 'send' | null>(null);
 const composerMarkerRef = React.useRef<HTMLSpanElement | null>(null);
 const onInsertRef = React.useRef(onInsert);
 const onInsertAndSendRef = React.useRef(onInsertAndSend);
 const onSendStartRef = React.useRef(onSendStart);
 const onContentHeightChangeRef = React.useRef(onContentHeightChange);
 React.useLayoutEffect(() => {
  onSendStartRef.current = onSendStart;
  onContentHeightChangeRef.current = onContentHeightChange;
  onInsertRef.current = onInsert;
  onInsertAndSendRef.current = onInsertAndSend;
 }, [onInsert, onInsertAndSend, onSendStart, onContentHeightChange]);

 const dictation = useDictation({
  onTranscript: (text) => {
   const action = pendingActionRef.current;
   pendingActionRef.current = null;
   if (action === 'send' && !compact && confirmed.current === revision?.current) {
    onInsertAndSendRef.current(text);
   } else {
    onInsertRef.current(text);
   }
  },
 });

 const {
  status,
  partialTranscript,
  subscribeLevel,
  duration,
  error,
  errorReason,
  startDictation,
  confirmDictation,
  cancelDictation,
  retryFailedDictation,
  acceptPartialTranscript,
  discardFailedDictation,
 } = dictation;
 const recordingBlink = useWaitingBlink(status === 'recording');

 const shown = supported && (dictationEnabled || status !== 'idle');
 const isModelDownloading = status === 'recording' && errorReason === 'model_download_in_progress';
 const downloadPercent = useModelDownloadProgress(isModelDownloading);

 const statusRef = React.useRef(status);
 React.useLayoutEffect(() => {
  statusRef.current = status;
  if (status === 'idle' && recordingOwner === owner) {
   recordingOwner = null;
  }
  report?.(status !== 'idle');
  onActiveChange?.(status !== 'idle');
 }, [owner, status, report, onActiveChange]);

 const startRecording = React.useCallback(() => {
  if (compact || !supported || !dictationEnabled || disabled || recordingOwner || statusRef.current !== 'idle') return;
  recordingOwner = owner;
  onStart?.();
  void startDictation();
 }, [compact, supported, dictationEnabled, disabled, owner, onStart, startDictation]);

 const confirmWith = React.useCallback((action: 'insert' | 'send') => {
  pendingActionRef.current = action;
  confirmed.current = revision?.current;
  if (action === 'send') {
   onSendStartRef.current?.();
  }
  void confirmDictation();
 }, [confirmDictation, revision]);

 React.useEffect(() => {
  if (!shown) return;
  const marker = composerMarkerRef.current;
  const onToggle = (event: Event) => {
   // SAFETY: ohpichamber:dictation-toggle event detail carries optional composer target form and startOnly flag
   const detail = (event as CustomEvent<{ composer?: HTMLFormElement; startOnly?: boolean }>).detail;
   const requestedForm = detail?.composer;
   if (requestedForm && (!marker || !requestedForm.contains(marker))) return;
   const targetForm = requestedForm
    ?? document.activeElement?.closest('form')
    ?? Array.from(document.querySelectorAll('[data-composer-dictation]'))
     .find((element) => !element.closest('[data-chat-column="pinned"]'))?.closest('form');
   if (recordingOwner ? recordingOwner !== owner : !marker || !targetForm?.contains(marker)) return;
   event.stopImmediatePropagation();
   if (statusRef.current === 'idle') {
    startRecording();
   } else if (statusRef.current === 'recording' && !detail?.startOnly) {
    confirmWith(dictationAutoSend && !compact ? 'send' : 'insert');
   }
  };
  window.addEventListener('ohpichamber:dictation-toggle', onToggle);
  return () => window.removeEventListener('ohpichamber:dictation-toggle', onToggle);
 }, [shown, compact, footer, owner, startRecording, confirmWith, dictationAutoSend]);

 React.useEffect(() => {
  return () => {
   if (recordingOwner === owner) recordingOwner = null;
  };
 }, [owner]);

 React.useEffect(() => {
  if (compact || status !== 'recording') {
   return;
  }
  const onKeyDown = (event: KeyboardEvent) => {
   if (event.isComposing || !composerMarkerRef.current || recordingOwner !== owner) {
    return;
   }
   if (event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey) {
    event.preventDefault();
    event.stopImmediatePropagation();
    confirmWith(dictationAutoSend && !compact ? 'send' : 'insert');
    return;
   }
   if (event.key === 'Escape') {
    event.preventDefault();
    event.stopImmediatePropagation();
    void cancelDictation();
   }
  };
  window.addEventListener('keydown', onKeyDown, { capture: true });
  return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
 }, [compact, status, owner, confirmWith, cancelDictation, dictationAutoSend]);

 const overlayRef = React.useRef<HTMLDivElement | null>(null);
 const transcriptAreaRef = React.useRef<HTMLDivElement | null>(null);
 const transcriptContentRef = React.useRef<HTMLDivElement | null>(null);
 const [footerHeight, setFooterHeight] = React.useState<number | null>(null);
 const isActiveStatus = status !== 'idle';
 const hasSalvageText = status === 'failed' && Boolean(partialTranscript.trim());

 const hasReportedHeightRef = React.useRef(false);
 React.useLayoutEffect(() => {
  if (!hasSalvageText) {
   if (hasReportedHeightRef.current) {
    hasReportedHeightRef.current = false;
    onContentHeightChangeRef.current?.(null);
   }
   return;
  }
  const area = transcriptAreaRef.current;
  const content = transcriptContentRef.current;
  if (!area || !content) return;
  const firstReport = !hasReportedHeightRef.current;
  let followEnd = firstReport
   || area.scrollHeight - area.scrollTop - area.clientHeight <= 24;
  const trackScroll = () => {
   followEnd = area.scrollHeight - area.scrollTop - area.clientHeight <= 24;
  };
  area.addEventListener('scroll', trackScroll, { passive: true });
  const reportHeight = () => {
   const style = window.getComputedStyle(area);
   const padding = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
   hasReportedHeightRef.current = true;
   onContentHeightChangeRef.current?.(content.offsetHeight + padding);
   if (followEnd) {
    area.scrollTop = area.scrollHeight;
   }
  };
  reportHeight();
  const initialFollowFrame = firstReport ? window.requestAnimationFrame(() => {
   area.scrollTop = area.scrollHeight;
   followEnd = true;
  }) : null;
  const cleanupScroll = () => {
   area.removeEventListener('scroll', trackScroll);
   if (initialFollowFrame !== null) window.cancelAnimationFrame(initialFollowFrame);
  };
  if (!window.ResizeObserver) return cleanupScroll;
  const observer = new window.ResizeObserver(reportHeight);
  observer.observe(content);
  observer.observe(area);
  return () => {
   observer.disconnect();
   cleanupScroll();
  };
 }, [hasSalvageText, partialTranscript]);
 React.useEffect(() => () => {
  if (hasReportedHeightRef.current) {
   hasReportedHeightRef.current = false;
   onContentHeightChangeRef.current?.(null);
  }
 }, []);
 React.useLayoutEffect(() => {
  if (!isActiveStatus) {
   return;
  }
  const realFooter = overlayRef.current?.closest<HTMLElement>('[data-chat-input-footer="true"]');
  if (realFooter && realFooter.offsetHeight > 0) {
   setFooterHeight(realFooter.offsetHeight);
  }
 }, [isActiveStatus]);

 if (!shown) {
  return null;
 }

 const isActive = status !== 'idle';

 const retry = () => {
  pendingActionRef.current = 'insert';
  void retryFailedDictation();
 };

 const placeholderText = (() => {
  if (status === 'failed') {
   return '';
  }
  if (status === 'uploading') {
   return t('chat.dictation.processing');
  }
  if (isModelDownloading) {
   return downloadPercent !== null
    ? t('chat.dictation.downloadingModelProgress', { percent: String(downloadPercent) })
    : t('chat.dictation.downloadingModel');
  }
  return t('chat.dictation.listening');
 })();

 const controlIconClass = cn('size-4', iconSizeClass);
 const keepKeyboardFocusProps = {
  onMouseDown: (event: React.MouseEvent) => event.preventDefault(),
  onPointerDownCapture: (event: React.PointerEvent) => {
   if (event.pointerType === 'touch') {
    event.preventDefault();
   }
  },
 } as const;

 const controls = (
  <>
   <span ref={composerMarkerRef} data-composer-dictation hidden />
   {renderTrigger && !compact ? (
    <Tooltip>
     <TooltipTrigger asChild>
      <Button
       variant="ghost"
       size="icon"
       type="button"
       {...keepKeyboardFocusProps}
       className={footerIconButtonClass}
       onClick={startRecording}
       disabled={disabled || isActive}
       aria-label={t('chat.dictation.start')}
      >
       <Icon name="mic" className={cn(controlIconClass, 'text-current')} />
      </Button>
     </TooltipTrigger>
     <TooltipContent side="top" sideOffset={8}><TooltipLabelWithShortcut label={t('chat.dictation.start')} shortcut={dictationShortcut} /></TooltipContent>
    </Tooltip>
   ) : null}
   {isActive ? (
    <div
     ref={overlayRef}
     className={cn(
      'oc-dictation-overlay absolute inset-0 z-50 flex flex-col overflow-x-hidden overflow-y-hidden',
      isMobile && 'oc-surface-elevated border border-edge shadow-[0_4px_16px_-4px_rgb(0_0_0_/_0.12)]',
      isMobile && 'oc-composer-morph-content-fade',
     )}
     style={{ borderRadius: radius }}
     role="dialog"
     aria-label={t('chat.dictation.overlayAria')}
    >
     {isMobile ? (
      <div aria-hidden="true" data-dictation-glass="true" className="oc-surface-floating pointer-events-none absolute inset-0 -z-10" />
     ) : null}
     {!compact && topAccessory}
     <ScrollableOverlay
      ref={transcriptAreaRef}
      outerClassName="flex-1 min-h-0"
      className={cn(
       'px-3',
       isMobile ? 'pt-3.5 pb-2.5' : 'pt-5 pb-2',
      )}
      disableHorizontal
     >
      <div ref={transcriptContentRef}>
       {status === 'failed' && partialTranscript ? (
        <p className="typography-markdown md:typography-ui-label whitespace-pre-wrap text-foreground">
         {partialTranscript}
        </p>
       ) : (
        <p className="typography-markdown md:typography-ui-label text-muted-foreground">
         {placeholderText}
        </p>
       )}
       {status === 'failed' ? (
        <p className="typography-meta mt-1 text-[var(--status-error)]">
         {error || t('chat.dictation.failed')}
        </p>
       ) : null}
       {status === 'recording' && error && !isModelDownloading ? (
        <p className="typography-meta mt-1 text-[var(--status-warning)]">
         {error}
        </p>
       ) : null}
      </div>
     </ScrollableOverlay>
     <div
      className={cn('flex flex-shrink-0 items-center gap-x-3', footerPaddingClass)}
      style={footerHeight ? { height: footerHeight } : undefined}
     >
      {status === 'recording' ? (
       <>
        <span className="relative ms-1 flex size-1.5 flex-shrink-0" aria-hidden="true">
         <span
          className={cn('relative inline-flex size-1.5 rounded-full bg-[var(--status-error)]', recordingBlink)}
         />
        </span>
        <DictationWaveform subscribeLevel={subscribeLevel} className="block h-4 min-w-0 flex-1" />
        <span className="typography-meta flex-shrink-0 tabular-nums text-muted-foreground">
         {formatDuration(duration)}
        </span>
       </>
      ) : status === 'uploading' ? (
       <Icon name="loader-4" className="ms-1 size-4 animate-spin text-muted-foreground" />
      ) : null}
      <div className={cn('ms-auto flex flex-shrink-0 items-center', isMobile ? 'gap-x-1' : 'gap-x-1.5 md:gap-x-3')}>
       {status === 'recording' ? (
        <>
         <Button
          variant="ghost"
          size="icon"
          type="button"
          {...keepKeyboardFocusProps}
          className={cn(footerIconButtonClass, 'text-muted-foreground hover:text-foreground')}
          onClick={() => {
           void cancelDictation();
          }}
          title={t('chat.dictation.cancel')}
          aria-label={t('chat.dictation.cancel')}
         >
          <Icon name="close" className={controlIconClass} />
         </Button>
         <Button
          variant="ghost"
          size="icon"
          type="button"
          {...keepKeyboardFocusProps}
          className={footerIconButtonClass}
          onClick={() => confirmWith('insert')}
          title={t('chat.dictation.insert')}
          aria-label={t('chat.dictation.insert')}
         >
          <Icon name="check" className={controlIconClass} />
         </Button>
         {!compact && <Button
          variant="ghost"
          size="icon"
          type="button"
          {...keepKeyboardFocusProps}
          className={cn(footerIconButtonClass, 'text-primary hover:text-primary')}
          onClick={() => confirmWith('send')}
          title={t('chat.dictation.insertAndSend')}
          aria-label={t('chat.dictation.insertAndSend')}
         >
          <Icon name="send-plane-2" className={cn('size-4', sendIconSizeClass)} />
         </Button>}
        </>
       ) : status === 'uploading' ? (
        <Button
         variant="ghost"
         size="icon"
         type="button"
         {...keepKeyboardFocusProps}
         className={cn(footerIconButtonClass, 'text-muted-foreground hover:text-foreground')}
         onClick={() => {
          void cancelDictation();
         }}
         title={t('chat.dictation.cancel')}
         aria-label={t('chat.dictation.cancel')}
        >
         <Icon name="close" className={controlIconClass} />
        </Button>
       ) : (
        <>
         <Button
          variant="ghost"
          size="icon"
          type="button"
          {...keepKeyboardFocusProps}
          className={cn(footerIconButtonClass, 'text-muted-foreground hover:text-foreground')}
          onClick={discardFailedDictation}
          title={t('chat.dictation.discard')}
          aria-label={t('chat.dictation.discard')}
         >
          <Icon name="close" className={controlIconClass} />
         </Button>
         <Button
          variant="ghost"
          size="icon"
          type="button"
          {...keepKeyboardFocusProps}
          className={footerIconButtonClass}
          onClick={retry}
          title={t('chat.dictation.retry')}
          aria-label={t('chat.dictation.retry')}
         >
          <Icon name="refresh" className={controlIconClass} />
         </Button>
         {partialTranscript.trim() ? (
          <Button
           variant="ghost"
           size="icon"
           type="button"
           {...keepKeyboardFocusProps}
           className={footerIconButtonClass}
           onClick={() => {
            pendingActionRef.current = 'insert';
            acceptPartialTranscript();
           }}
           title={t('chat.dictation.insert')}
           aria-label={t('chat.dictation.insert')}
          >
           <Icon name="check" className={controlIconClass} />
          </Button>
         ) : null}
        </>
       )}
      </div>
     </div>
    </div>
   ) : null}
  </>
 );
 if (compact) {
  return isActive ? (
   <div className="chat-input-column absolute inset-x-0 bottom-full z-50 h-24">
    {controls}
   </div>
  ) : null;
 }
 return footer ? createPortal(controls, footer) : controls;
};
