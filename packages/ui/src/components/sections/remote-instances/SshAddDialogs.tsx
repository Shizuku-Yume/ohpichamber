import type { ReactNode } from 'react';
import { SettingsChipGroup } from '@/components/sections/shared/SettingsSection';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import type { DesktopSshImportCandidate } from '@/lib/desktopSsh';
import { useI18n } from '@/lib/i18n';

type AddDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: 'saved' | 'manual';
  onModeChange: (mode: 'saved' | 'manual') => void;
  search: string;
  onSearchChange: (search: string) => void;
  isImportsLoading: boolean;
  importCount: number;
  candidates: DesktopSshImportCandidate[];
  onImport: (host: string, pattern: boolean) => void;
  children: ReactNode;
};

export function SshAddDialog({
  open, onOpenChange, mode, onModeChange, search, onSearchChange, isImportsLoading, importCount, candidates, onImport, children,
}: AddDialogProps) {
  const { t } = useI18n();
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('settings.remoteInstances.sidebar.actions.addSshInstance')}</DialogTitle>
          <DialogDescription>{t('settings.remoteInstances.page.addDialog.description')}</DialogDescription>
        </DialogHeader>
        <SettingsChipGroup
          value={mode}
          onChange={onModeChange}
          aria-label={t('settings.remoteInstances.page.addDialog.sourceLabel')}
          options={[
            { value: 'saved', label: t('settings.remoteInstances.page.addDialog.tab.saved') },
            { value: 'manual', label: t('settings.remoteInstances.page.addDialog.tab.manual') },
          ]}
        />
        {mode === 'saved' ? (
          <div className="space-y-2">
            <Input
              className="h-8"
              value={search}
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder={t('settings.remoteInstances.page.addDialog.searchPlaceholder')}
              autoFocus
            />
            {isImportsLoading ? (
              <p className="typography-meta text-muted-foreground">{t('settings.remoteInstances.page.import.loading')}</p>
            ) : importCount === 0 ? (
              <p className="typography-meta text-muted-foreground">{t('settings.remoteInstances.page.addDialog.emptySaved')}</p>
            ) : candidates.length === 0 ? (
              <p className="typography-meta text-muted-foreground">{t('settings.remoteInstances.page.addDialog.searchEmpty')}</p>
            ) : (
              <ScrollableOverlay outerClassName="max-h-[45vh]">
                {candidates.map((candidate) => (
                  <div key={`${candidate.source}:${candidate.host}`} className="flex items-center justify-between gap-3 border-b border-[var(--surface-subtle)] py-2.5 last:border-b-0">
                    <div className="min-w-0">
                      <div className="typography-ui-label font-medium text-foreground truncate">
                        {candidate.host}
                        {candidate.pattern ? ` ${t('settings.remoteInstances.page.import.patternSuffix')}` : ''}
                      </div>
                      <div className="typography-meta text-muted-foreground truncate">{candidate.sshCommand}</div>
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      className="!font-normal"
                      onClick={() => onImport(candidate.host, candidate.pattern)}
                    >
                      {t('settings.remoteInstances.page.addDialog.use')}
                    </Button>
                  </div>
                ))}
              </ScrollableOverlay>
            )}
          </div>
        ) : children}
      </DialogContent>
    </Dialog>
  );
}

type PatternDialogProps = {
  host: string | null;
  onClose: () => void;
  children: ReactNode;
};

export function SshPatternDialog({ host, onClose, children }: PatternDialogProps) {
  const { t } = useI18n();
  return (
    <Dialog
      open={Boolean(host)}
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('settings.remoteInstances.page.patternDialog.title')}</DialogTitle>
          <DialogDescription>
            {host ? t('settings.remoteInstances.page.patternDialog.descriptionWithHost', { host }) : t('settings.remoteInstances.page.patternDialog.description')}
          </DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  );
}
