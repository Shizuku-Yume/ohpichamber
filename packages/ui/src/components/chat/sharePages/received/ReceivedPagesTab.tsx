import React from 'react';

import { Button } from '@/components/ui/button';
import { toast } from '@/components/ui/toast';
import { useListScrollMemory } from '@/hooks/useListScrollMemory';
import { copyTextToClipboard } from '@/lib/clipboard';
import { useI18n } from '@/lib/i18n';
import { openSessionLink } from '@/lib/router/openSessionFromRoute';
import { captureRuntimeInstance, getRuntimeKey } from '@/lib/runtime-switch';

import { ReceivedPagesList } from './ReceivedPagesList';
import { useOpenReceivedPage } from './openReceivedPage';
import {
  changeWaitingRecipient, readWaitingCredential, reloadWaiting, useReceivedPages,
  type WaitingAction, type WaitingPage, type WaitingRecipient,
} from './receivedPagesStore';

function PendingAnswer({ page, recipient }: { page: WaitingPage; recipient: WaitingRecipient }) {
  const { t } = useI18n();
  const [busy, setBusy] = React.useState(false);
  const [confirm, setConfirm] = React.useState<WaitingAction | null>(null);
  const active = React.useRef(false);
  const expired = recipient.status === 'expired';
  const live = recipient.status === 'open' && Date.now() < recipient.expiresAt;
  const regenerate = t('walkthrough.action.regenerate');
  const cancel = expired ? t('chat.extensionWait.actions.stop') : t('chat.sharePage.cancel');
  const run = async (action: WaitingAction | 'link' | 'pin') => {
    if (active.current) return;
    const current = captureRuntimeInstance();
    active.current = true;
    setBusy(true);
    try {
      if (action === 'link' || action === 'pin') {
        const value = await readWaitingCredential(page, recipient, action);
        if (!current()) return;
        if (!value || !(await copyTextToClipboard(value)).ok) throw new Error(t('chat.sharePage.copyFailed'));
        toast.success(t('chat.messageBody.toast.copied'));
      } else {
        await changeWaitingRecipient(page, recipient, action);
      }
    } catch (error) {
      if (current()) toast.error(error instanceof Error ? error.message : t('chat.sharePage.loadFailed'));
    } finally {
      active.current = false;
      setBusy(false);
      setConfirm(null);
      if (current()) void reloadWaiting();
    }
  };
  const status = {
    open: t('chat.sharePage.expires', { time: new Date(recipient.expiresAt).toLocaleString() }),
    locked: t('chat.sharePage.status.locked'),
    preparing: t('chat.sharePage.status.preparing'),
    expired: t('chat.sharePage.status.expired'),
    failed: t('chat.sharePage.status.failed'),
  }[recipient.status];
  return (
    <li className="flex min-w-0 flex-col gap-1 px-2 py-1">
      <span className="truncate text-sm" dir="auto">{recipient.label}</span>
      <span className="text-xs text-muted-foreground">{status}</span>
      {confirm ? (
        <div className="flex flex-wrap items-center gap-1 text-xs">
          {!expired && <span>{t('chat.sharePage.cancelConfirm.title', { label: recipient.label })}</span>}
          <Button size="xs" variant="outline" disabled={busy} onClick={() => void run(confirm)}>
            {confirm === 'resend' ? `${regenerate} · ${t('settings.remoteInstances.clientAuth.actions.pair')}` : cancel}
          </Button>
          <Button size="xs" variant="ghost" disabled={busy} onClick={() => setConfirm(null)}>{t('chat.sharePage.cancelConfirm.keep')}</Button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-1">
          {live && <>
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => void run('link')}>{t('chat.sharePage.copyLink')}</Button>
            <Button size="xs" variant="ghost" disabled={busy} onClick={() => void run('pin')}>{t('chat.sharePage.copyPin')}</Button>
          </>}
          {page.documentReady && recipient.status !== 'preparing' && (
            <Button size="xs" variant="outline" disabled={busy} onClick={() => setConfirm('resend')}>{regenerate}</Button>
          )}
          <Button size="xs" variant="ghost" disabled={busy} onClick={() => setConfirm(expired ? 'dismiss' : 'cancel')}>{cancel}</Button>
        </div>
      )}
    </li>
  );
}

export function ReceivedPagesTab({ onOpen }: { onOpen?: (page: { receivedId: string; title: string }) => void } = {}) {
  const { t } = useI18n();
  const openPage = useOpenReceivedPage();
  const { pages, waiting, waitingError } = useReceivedPages(true);
  const scrollerRef = useListScrollMemory(`received-pages:${getRuntimeKey()}`, { ready: pages !== null || waiting.length > 0 });
  return (
    <div ref={scrollerRef} className="h-full min-h-0 overflow-y-auto">
      {waitingError && (
        <div role="alert" className="p-2 text-sm">
          {t('chat.sharePage.loadFailed')}
          <Button size="xs" variant="ghost" onClick={() => void reloadWaiting()}>{t('chat.sharePage.retry')}</Button>
        </div>
      )}
      {waiting.length > 0 && (
        <section className="border-b border-border p-2">
          <h3 className="px-2 py-1 text-sm font-medium">{t('chat.toolPart.awaitingResponse')}</h3>
          {waiting.map((page) => (
            <div key={JSON.stringify([page.sessionId, page.callId])}>
              <Button variant="ghost" size="sm" className="max-w-full" title={t('multirun.overview.card.openChat')} onClick={() => void openSessionLink(page.sessionId, null)}>
                <span className="truncate" dir="auto">{page.title || t('chat.sharedPage.untitled')}</span>
              </Button>
              <ul>{page.recipients.map((recipient) => <PendingAnswer key={recipient.revision} page={page} recipient={recipient} />)}</ul>
            </div>
          ))}
        </section>
      )}
      {(!waiting.length || pages?.length || !pages) ? <ReceivedPagesList onOpen={(page, title) => onOpen ? onOpen({ receivedId: page.receivedId, title }) : openPage(page.receivedId, title)} /> : null}
    </div>
  );
}
