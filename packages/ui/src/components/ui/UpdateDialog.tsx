import React, { useCallback, useMemo } from 'react';
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from '@/components/ui/dialog';
import { ScrollableOverlay } from '@/components/ui/ScrollableOverlay';
import { SimpleMarkdownRenderer } from '@/components/chat/MarkdownRenderer';
import { Icon } from "@/components/icon/Icon";
import { Spinner } from "@/components/ui/spinner";
import type { UpdateInfo, UpdateProgress } from '@/lib/desktop';
import { updateProgressPercent } from './updateProgress';
import { openExternalUrl } from '@/lib/url';
import { useI18n } from '@/lib/i18n';
import { formatReleaseDate, linkReleaseNoteMentions, parseReleaseNotesMarkdown, type ReleaseNotesContent } from '@/components/update/releaseNotes';
import { ReleaseNotesBody } from '@/components/update/ReleaseNotesBody';

interface UpdateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  info: UpdateInfo | null;
  downloading: boolean;
  downloaded: boolean;
  installing?: boolean;
  progress: UpdateProgress | null;
  error: string | null;
  onDownload: () => void;
  onRestart: () => void;
  onInstallWhenIdle?: () => Promise<boolean>;
  onCancelIdleInstall?: () => void;
  idlePhase?: 'idle' | 'waiting' | 'counting' | 'installing';
  idleReason?: string | null;
  idleRemainingMs?: number;
}

const GITHUB_RELEASES_URL = 'https://github.com/Shizuku-Yume/ohpichamber/releases';

type ChangelogSection = {
  version: string;
  date: string;
  start: number;
  raw: string;
};

type ParsedChangelog =
  | { kind: 'raw'; content: string }
  | { kind: 'sections'; sections: Array<{ version: string; dateLabel: string; content: string; notes: ReleaseNotesContent | null }> };

function stripChangelogHeading(sectionRaw: string): string {
  return sectionRaw.replace(/^## \[[^\]]+\] - \d{4}-\d{2}-\d{2}\s*\n?/, '').trim();
}

function compareSemverDesc(a: string, b: string): number {
  const pa = a.split('.').map((v) => Number.parseInt(v, 10));
  const pb = b.split('.').map((v) => Number.parseInt(v, 10));
  for (let i = 0; i < 3; i += 1) {
    const da = Number.isFinite(pa[i]) ? (pa[i] as number) : 0;
    const db = Number.isFinite(pb[i]) ? (pb[i] as number) : 0;
    if (da !== db) {
      return db - da;
    }
  }
  return 0;
}

function parseChangelogSections(body: string): ChangelogSection[] {
  const re = /^## \[(\d+\.\d+\.\d+)\] - (\d{4}-\d{2}-\d{2})\s*$/gm;
  const matches: Array<{ version: string; date: string; start: number }> = [];

  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    matches.push({
      version: m[1] ?? '',
      date: m[2] ?? '',
      start: m.index,
    });
  }

  if (matches.length === 0) {
    return [];
  }

  return matches.map((match, idx) => {
    const end = matches[idx + 1]?.start ?? body.length;
    return { version: match.version, date: match.date, start: match.start, raw: body.slice(match.start, end).trim() };
  });
}

export const UpdateDialog: React.FC<UpdateDialogProps> = ({
  open,
  onOpenChange,
  info,
  downloading,
  downloaded,
  installing = false,
  progress,
  error,
  onDownload,
  onRestart,
  onInstallWhenIdle,
  onCancelIdleInstall,
  idlePhase = 'idle',
  idleReason = null,
  idleRemainingMs = 0,
}) => {
  const { t } = useI18n();

  const releaseUrl = info?.version ? (info.releaseUrl || `${GITHUB_RELEASES_URL}/tag/v${info.version}`) : GITHUB_RELEASES_URL;

  const progressPercent = updateProgressPercent(progress);
  const idleQueued = idlePhase === 'waiting' || idlePhase === 'counting';
  const idleSeconds = Math.max(0, Math.ceil(idleRemainingMs / 1000));
  const idleFailure = !idleQueued && idleReason === 'install-failed'
    ? t('updateDialog.idle.reason.install-failed')
    : null;

  const handleOpenExternal = useCallback(async (url: string) => {
    await openExternalUrl(url);
  }, []);

  const changelog = useMemo<ParsedChangelog | null>(() => {
    if (!info?.body) {
      return null;
    }

    const body = info.body.trim();
    if (!body) {
      return null;
    }

    const sections = parseChangelogSections(body);

    if (sections.length === 0) {
      return {
        kind: 'raw',
        content: linkReleaseNoteMentions(body),
      };
    }

    const sorted = [...sections].sort((a, b) => compareSemverDesc(a.version, b.version));
    return {
      kind: 'sections',
      sections: sorted.map((section) => {
        const stripped = stripChangelogHeading(section.raw) || body;
        return {
          version: section.version,
          dateLabel: formatReleaseDate(section.date),
          content: linkReleaseNoteMentions(stripped),
          notes: parseReleaseNotesMarkdown(stripped),
        };
      }),
    };
  }, [info?.body]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-4xl p-5 border-[var(--interactive-border)]" showCloseButton={true}>

        <div className="flex items-center mb-1">
          <DialogTitle className="flex items-center gap-2.5">
            <Icon name="download-cloud" className="h-5 w-5 text-[var(--primary-base)]" />
            <span className="text-lg font-semibold text-foreground">
              {t('updateDialog.header.updateAvailable')}
            </span>
          </DialogTitle>

          {(info?.currentVersion || info?.version) && (
            <div className="flex items-center gap-2 font-mono text-sm ms-3">
              {info?.currentVersion && (
                <span className="text-muted-foreground">{info.currentVersion}</span>
              )}
              {info?.currentVersion && info?.version && (
                <span className="text-muted-foreground/50">→</span>
              )}
              {info?.version && (
                <span className="text-[var(--primary-base)] font-medium">{info.version}</span>
              )}
            </div>
          )}
        </div>

        <div className="space-y-2">

          {changelog && (
            <div className="rounded-lg border border-border bg-surface-elevated/20 overflow-hidden">
              <ScrollableOverlay
                className="max-h-[400px] p-0"
                fillContainer={false}
              >
                {changelog.kind === 'raw' ? (
                  <div
                    className="p-4 typography-markdown-body text-foreground leading-relaxed break-words [&_a]:!text-[var(--primary-base)] [&_a]:!no-underline [&_a:hover]:!underline [&_h3]:!mt-4 [&_h3]:!mb-1.5 [&_h3]:!text-xs [&_h3]:!font-medium [&_h3]:!uppercase [&_h3]:!tracking-wide [&_h3]:!text-muted-foreground [&_h3:first-child]:!mt-0"
                    onClickCapture={(e) => {
                      const target = e.target as HTMLElement;
                      const a = target.closest('a');
                      if (a && a.href) {
                        e.preventDefault();
                        e.stopPropagation();
                        void handleOpenExternal(a.href);
                      }
                    }}
                  >
                    <SimpleMarkdownRenderer content={changelog.content} disableLinkSafety={true} enableFileReferences={false} />
                  </div>
                ) : (
                  <div className="divide-y divide-border">
                    {changelog.sections.map((section) => (
                      <div key={section.version} className="p-4">
                        <div className="flex items-center gap-3 mb-3">
                          <span className="typography-ui-label font-mono text-[var(--primary-base)] bg-[var(--primary-base)]/10 px-1.5 py-0.5 rounded">
                            {`v${section.version}`}
                          </span>
                          <span className="text-sm font-medium text-muted-foreground">
                            {section.dateLabel}
                          </span>
                        </div>
                        <div
                          className="typography-markdown-body text-foreground leading-relaxed break-words [&_a]:!text-[var(--primary-base)] [&_a]:!no-underline [&_a:hover]:!underline [&_h3]:!mt-4 [&_h3]:!mb-1.5 [&_h3]:!text-xs [&_h3]:!font-medium [&_h3]:!uppercase [&_h3]:!tracking-wide [&_h3]:!text-muted-foreground [&_h3:first-child]:!mt-0"
                          onClickCapture={(e) => {
                            const target = e.target as HTMLElement;
                            const a = target.closest('a');
                            if (a && a.href) {
                              e.preventDefault();
                              e.stopPropagation();
                              void handleOpenExternal(a.href);
                            }
                          }}
                        >
                          {section.notes
                            ? <ReleaseNotesBody notes={section.notes} folded={true} />
                            : <SimpleMarkdownRenderer content={section.content} disableLinkSafety={true} enableFileReferences={false} />}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </ScrollableOverlay>
            </div>
          )}

          {downloading && (
            <div className="space-y-2 mt-4">
              <div className="flex items-center justify-between text-sm">
                <span className="text-muted-foreground">{t('updateDialog.status.downloadingPayload')}</span>
                <span className="font-mono text-foreground">{progressPercent}%</span>
              </div>
              <div className="h-1.5 bg-[var(--surface-subtle)] rounded-full overflow-hidden">
                <div
                  className="h-full bg-[var(--primary-base)] transition-[width] duration-300 ease-out motion-reduce:transition-none"
                  style={{ width: `${progressPercent}%` }}
                />
              </div>
            </div>
          )}

          {(error || idleFailure) && (
            <div className="p-3 mt-4 bg-[var(--status-error-background)] border border-[var(--status-error-border)] rounded-lg">
              <p className="text-sm text-[var(--status-error)]">{error || idleFailure}</p>
            </div>
          )}
        </div>

        <div className="mt-4 flex items-center justify-between gap-4">
          <a
            href={releaseUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors shrink-0"
          >
            <Icon name="external-link" className="h-4 w-4" />
            GitHub
          </a>

          <div className="flex-1 flex flex-wrap items-center justify-end gap-2">
            {!downloaded && !downloading && !idleQueued && (
              <button
                onClick={onDownload}
                className="flex items-center justify-center gap-2 px-5 py-2 rounded-md text-sm font-medium bg-[var(--primary-base)] text-[var(--primary-foreground)] hover:opacity-90 transition-opacity"
              >
                <Icon name="download" className="h-4 w-4" />
                {t('updateDialog.actions.downloadUpdate')}
              </button>
            )}

            {downloading && (
              <button
                disabled
                className="flex items-center justify-center gap-2 px-5 py-2 rounded-md text-sm font-medium bg-[var(--primary-base)]/50 text-[var(--primary-foreground)] cursor-not-allowed"
              >
                <Spinner className="h-4 w-4" />
                {t('updateDialog.status.downloading')}
              </button>
            )}

            {downloaded && installing && (
              <button
                disabled
                className="flex items-center justify-center gap-2 px-5 py-2 rounded-md text-sm font-medium bg-[var(--status-success)]/50 text-[var(--status-success-foreground)] cursor-not-allowed"
              >
                <Spinner className="h-4 w-4" />
                {t('updateDialog.status.restarting')}
              </button>
            )}

            {idleQueued && !installing && (
              <div className="flex items-center justify-end gap-3">
                <p className="text-sm text-muted-foreground text-end">
                  {idlePhase === 'counting'
                    ? t(idleSeconds === 1 ? 'updateDialog.idle.countingOne' : 'updateDialog.idle.counting', { seconds: idleSeconds })
                    : t('updateDialog.idle.waiting')}
                </p>
                <button
                  onClick={onCancelIdleInstall}
                  className="flex items-center justify-center gap-2 px-5 py-2 rounded-md text-sm font-medium border border-[var(--border)] text-foreground hover:bg-[var(--interactive-hover)] transition-colors"
                >
                  {t('updateDialog.actions.cancelIdleInstall')}
                </button>
              </div>
            )}

            {downloaded && !installing && !idleQueued && onInstallWhenIdle && (
              <button
                onClick={() => {
                  void onInstallWhenIdle().then((queued) => { if (queued) onOpenChange(false); });
                }}
                className="flex items-center justify-center gap-2 px-5 py-2 rounded-md text-sm font-medium border border-[var(--border)] text-foreground hover:bg-[var(--interactive-hover)] transition-colors"
              >
                {t('updateDialog.actions.installWhenIdle')}
              </button>
            )}

            {downloaded && !installing && !idleQueued && (
              <button
                onClick={onRestart}
                className="flex items-center justify-center gap-2 px-5 py-2 rounded-md text-sm font-medium bg-[var(--status-success)] text-[var(--status-success-foreground)] hover:opacity-90 transition-opacity"
              >
                <Icon name="restart" className="h-4 w-4" />
                {t('updateDialog.actions.restartToUpdate')}
              </button>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
};
