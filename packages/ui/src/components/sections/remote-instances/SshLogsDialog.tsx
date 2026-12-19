import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import { useI18n } from '@/lib/i18n';

type Props = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  description: string;
  lines: string[];
  loading: boolean;
  error: string | null;
  canCopy: boolean;
  onCopy: () => void;
  onClear: () => Promise<void>;
};

export function SshLogsDialog({ open, onOpenChange, description, lines, loading, error, canCopy, onCopy, onClear }: Props) {
  const { t } = useI18n();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t('settings.remoteInstances.page.logsDialog.title')}</DialogTitle>
          <DialogDescription>
            {description}
          </DialogDescription>
        </DialogHeader>
        <div className="flex items-center justify-end gap-2">
          <Button type="button" variant="outline" size="xs" className="!font-normal" onClick={onCopy} disabled={loading || !canCopy}>
            <Icon name="file-copy" className="h-3.5 w-3.5" />
            {t('settings.common.actions.copyAll')}
          </Button>
          <Button type="button" variant="outline" size="xs" className="!font-normal" onClick={() => void onClear()} disabled={loading}>
            <Icon name="delete-bin" className="h-3.5 w-3.5" />
            {t('settings.common.actions.clear')}
          </Button>
        </div>
        {loading ? (
          <div className="typography-meta text-muted-foreground">{t('settings.remoteInstances.page.logsDialog.loading')}</div>
        ) : error ? (
          <div className="typography-meta text-[var(--status-error)]">{error}</div>
        ) : (
          <ScrollableOverlay as="pre" outerClassName="max-h-[55vh] oc-tile-inset rounded-md" className="p-3 typography-micro text-foreground whitespace-pre-wrap break-words" disableHorizontal>
            {lines.length > 0 ? lines.join('\n') : t('settings.remoteInstances.page.logsDialog.empty')}
          </ScrollableOverlay>
        )}
      </DialogContent>
    </Dialog>
  );
}
