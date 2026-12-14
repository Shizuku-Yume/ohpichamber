import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import type { BrowserAuthRequest, BrowserCredentials } from '@/hooks/useBrowserAuthRequests';
import { useI18n } from '@/lib/i18n';

type BrowserAuthPromptProps = {
  request: BrowserAuthRequest;
  answer: (request: BrowserAuthRequest, credentials: BrowserCredentials | null) => void;
};

// The dialog's portal may mount after the parent layout effect. Attach cleanup
// to the actual form, including when a navigation or timeout dismisses it.
const clearOnDetach = (form: HTMLFormElement | null) => {
  if (form) return () => form.reset();
};

// This is part of the local app, never the document loaded by the webview.
// A new request mounts a new pair of uncontrolled fields, including on retry.
export const BrowserAuthPrompt = ({ request, answer }: BrowserAuthPromptProps) => {
  const { t } = useI18n();
  const username = React.useRef<HTMLInputElement>(null);
  const password = React.useRef<HTMLInputElement>(null);
  const cancel = React.useRef<HTMLButtonElement>(null);
  const dismiss = () => answer(request, null);

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!username.current || !password.current) return;
    answer(request, { username: username.current.value, password: password.current.value });
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open) dismiss(); }}>
      <DialogContent className="max-w-sm" showCloseButton={false} initialFocus={cancel} finalFocus={false}>
        <DialogTitle className="flex items-center gap-2">
          <Icon name="key" className="size-4" aria-hidden />
          {t('contextPanel.browser.auth.title', { scheme: request.scheme === 'basic' ? 'Basic' : 'Digest' })}
        </DialogTitle>
        <DialogDescription>
          {t('contextPanel.browser.auth.destination')}
          <bdi dir="ltr" className="mt-1 block break-all typography-ui-label text-foreground">{request.origin}</bdi>
        </DialogDescription>
        {request.origin.startsWith('http:') ? (
          <p role="alert" className="typography-meta text-destructive">{t('contextPanel.browser.auth.insecure')}</p>
        ) : null}
        {request.retry ? (
          <p role="alert" className="typography-meta text-destructive">{t('contextPanel.browser.auth.retry')}</p>
        ) : null}
        <form ref={clearOnDetach} autoComplete="off" onSubmit={submit} className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 typography-ui-label">
            {t('contextPanel.browser.auth.username')}
            <Input ref={username} required maxLength={4096} />
          </label>
          <label className="flex flex-col gap-1 typography-ui-label">
            {t('contextPanel.browser.auth.password')}
            <Input ref={password} type="password" autoComplete="new-password" maxLength={4096} />
          </label>
          <DialogFooter>
            <Button ref={cancel} variant="outline" onClick={dismiss}>{t('dialog.common.actions.cancel')}</Button>
            <Button type="submit">{t('contextPanel.browser.auth.submit')}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
