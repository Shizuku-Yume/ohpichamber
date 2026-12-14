import React from 'react';
import { Icon } from '@/components/icon/Icon';
import { useOptionalThemeSystem } from '@/contexts/useThemeSystem';
import type { ReplyDraftStorage } from '@/hooks/useReplyDraftPersistence';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';
import type { Theme } from '@/types/theme';
import { KIT_SHARED_CSS, kitVariables } from '../lib/visualKit';
import { BlockForm, type BlockActions } from './BlockForm';
import { BlockNode } from './BlockTree';
import { parseUiBlock } from './catalog';
import { localizedProblem } from './strayQuote';
import { useBlockForm, type UiBlockHost } from './useBlockForm';

export type { UiBlockHost };

const noHost: UiBlockHost = { kind: 'reply', submit: null, answered: null };

function NotDrawn({ source, errors, partial = false, showSourceInitially = false }: { source: string; errors: string[]; partial?: boolean; showSourceInitially?: boolean }) {
 const { t } = useI18n();
 const [open, setOpen] = React.useState(showSourceInitially);
 const panelId = React.useId();
 // The parser's wording is for the agent; the reader gets the localized problem.
 const shown = errors.map((error) => localizedProblem(error, t));
 return (
  <div className="flex flex-col gap-1 typography-meta">
   <div className={partial ? 'text-muted-foreground' : 'text-[var(--status-error)]'}>{t(partial ? 'chat.uiBlock.partial' : 'chat.uiBlock.invalid')}</div>
   {[...new Set(shown)].map((error) => <div key={error} className="text-muted-foreground">{error}</div>)}
   <button
    type="button"
    data-export-ignore
    aria-expanded={open}
    aria-controls={panelId}
    onClick={() => setOpen((current) => !current)}
    className="flex w-fit items-center gap-1 text-muted-foreground transition-colors hover:text-foreground"
   >
    <Icon name="arrow-right-s" className={cn('size-4 shrink-0 transition-transform duration-150', open && 'rotate-90 rtl:-rotate-90')} />
    {t('chat.uiBlock.source')}
   </button>
   <pre id={panelId} hidden={!open} dir="ltr"><code>{source}</code></pre>
  </div>
 );
}

class BlockErrorBoundary extends React.Component<
 { source: string; fallback: React.ReactNode; onFailed?: (errors: string[]) => void; children: React.ReactNode },
 { failed: boolean; source: string }
> {
 state = { failed: false, source: this.props.source };

 static getDerivedStateFromError() {
  return { failed: true };
 }

 componentDidCatch(error: Error) {
  this.props.onFailed?.([`The chat failed to draw this block: ${error.message}`]);
 }

 static getDerivedStateFromProps(props: { source: string }, state: { source: string }) {
  return props.source !== state.source ? { source: props.source, failed: false } : null;
 }

 render() {
  return this.state.failed ? this.props.fallback : this.props.children;
 }
}

function addKitStyles() {
 if (document.querySelector('style[data-oc-visual-kit]')) return;
 const style = document.createElement('style');
 style.dataset.ocVisualKit = '';
 style.textContent = KIT_SHARED_CSS;
 document.head.append(style);
}

export function UiBlock({ source, complete, host = noHost, onNotDrawn, actions, draft, theme, isImageExport = false }: {
 source: string;
 complete: boolean;
 host?: UiBlockHost;
 draft?: ReplyDraftStorage;
 actions?: BlockActions;
 onNotDrawn?: (errors: string[]) => void;
 theme?: Theme;
 isImageExport?: boolean;
}) {
 const themeContext = useOptionalThemeSystem();
 const currentTheme = theme ?? themeContext?.currentTheme;
 if (!currentTheme) throw new Error('UiBlock requires a theme');
 // A broken page goes back to the agent, which draws it again, so only a
 // reply, which has no such second try, draws what it can.
 const salvage = host.kind === 'reply';
 const parsed = React.useMemo(() => parseUiBlock(source, complete, salvage), [source, complete, salvage]);
 // The kit's variables (series colours, tones) land on the block's root before paint, and follow a theme switch.
 const blockRef = React.useRef<HTMLDivElement>(null);
 React.useInsertionEffect(addKitStyles, []);
 React.useLayoutEffect(() => {
  const element = blockRef.current;
  if (!element) return;
  for (const [name, color] of Object.entries(kitVariables(currentTheme))) element.style.setProperty(name, color);
 }, [currentTheme, parsed.kind]);
 const notDrawnErrors = parsed.kind === 'invalid' ? parsed.errors : null;
 React.useEffect(() => {
  if (notDrawnErrors) onNotDrawn?.(notDrawnErrors);
 }, [notDrawnErrors, onNotDrawn]);
 const controller = useBlockForm(parsed.kind === 'ready' ? parsed.root : null, complete, host, draft);
 const fallback = <NotDrawn source={source} errors={notDrawnErrors ?? []} showSourceInitially={isImageExport} />;
 if (parsed.kind === 'invalid') return fallback;
 if (parsed.kind === 'empty') return null;
 return (
  <div ref={blockRef} data-oc-ui-block="" className="my-3">
   <BlockForm root={parsed.root} controller={controller} actions={actions}>
    <BlockErrorBoundary source={source} fallback={fallback} onFailed={onNotDrawn}>
     <BlockNode value={parsed.root} />
    </BlockErrorBoundary>
   </BlockForm>
   {parsed.dropped.length > 0 ? <div className="mt-2"><NotDrawn source={source} errors={parsed.dropped} partial showSourceInitially={isImageExport} /></div> : null}
  </div>
 );
}
