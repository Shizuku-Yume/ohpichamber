import React from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Icon } from '@/components/icon/Icon';
import type { IconName } from '@/components/icon/icons';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { type IntegrationCatalogStatusTone } from '@/components/sections/integrations/IntegrationCatalogCard';
import { McpOAuthSignIn } from '@/components/sections/mcp/McpOAuthSignIn';
import { cn } from '@/lib/utils';
import { useI18n, type I18nKey } from '@/lib/i18n';
import { useMcpStore } from '@/stores/useMcpStore';
import {
  catalogComponentName,
  catalogMcpComponent,
  interpolateCatalogTokens,
  type CatalogComponent,
  type CatalogEntry,
  type CatalogMcpComponent,
} from '@/lib/integrations-catalog/registry';
import { BrandTile, SectionHeading } from './CatalogPresentation';
import { CATEGORY_LABEL_KEY, statusTextClass, componentKindLabelKey, mcpAuthRequired, mcpStatusOf, type CatalogInventory } from './useCatalogInventory';
import type { CatalogInstallation } from './useCatalogInstallation';

const catalogComponentKey = (component: CatalogComponent): string =>
  component.kind === 'skill' ? `skill:${component.subpath}` : 'mcp';

const catalogComponentHref = (component: CatalogComponent): string | null =>
  component.kind === 'skill' ? `https://github.com/${component.source}/tree/HEAD/${component.subpath}` : null;

const requiresNoteKey = {
  node: 'integrationsCatalog.requires.node',
  python: 'integrationsCatalog.requires.python',
  docker: 'integrationsCatalog.requires.docker',
} satisfies Record<'node' | 'python' | 'docker', I18nKey>;

const COMPONENT_ICON = {
  mcp: 'server',
  skill: 'box-3',
} satisfies Record<CatalogComponent['kind'], IconName>;

type CatalogDetailProps = {
  entry: CatalogEntry;
  onBack: () => void;
  autoStart: boolean;
  onAutoStartConsumed: () => void;
  inventory: CatalogInventory;
  installation: CatalogInstallation;
};

function CatalogSetup({ entry, mcp, fields }: {
  entry: CatalogEntry;
  mcp: CatalogMcpComponent;
  fields: CatalogInstallation['fields'];
}): React.ReactNode {
  const { t } = useI18n();
  const { readInput, setInputValue, readToken, setTokenValue, readEnvValue, setEnvValue } = fields;
  const needsToken = mcp.auth === 'token' && Boolean(mcp.remote);
  const envInputs = mcp.local?.envInputs ?? [];
  const notes = [
    ...(mcp.local ? [...(mcp.local.requires ?? []).map((requirement) => t(requiresNoteKey[requirement])), t('integrationsCatalog.local.note'), t('integrationsCatalog.requires.prefix')] : []),
    ...(mcp.auth === 'oauth' && mcp.remote ? [t('integrationsCatalog.oauth.note')] : []),
  ];
  if (!needsToken && !entry.inputs && envInputs.length === 0 && notes.length === 0) return null;
  return (
    <section className="flex flex-col gap-3">
      <SectionHeading title={t('integrationsCatalog.detail.setup')} />
      {entry.inputs?.map((input) => (
        <div key={input.id} className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <label htmlFor={`catalog-input-${entry.id}-${input.id}`} className="w-36 shrink-0 text-sm text-muted-foreground">
            {t(input.labelKey)}
          </label>
          <Input
            id={`catalog-input-${entry.id}-${input.id}`}
            value={readInput(entry, input.id)}
            onChange={(event) => setInputValue(entry.id, input.id, event.target.value)}
            placeholder={input.placeholder}
            className="max-w-xs"
          />
        </div>
      ))}
      {needsToken ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
          <label htmlFor={`catalog-token-${entry.id}`} className="w-36 shrink-0 text-sm text-muted-foreground">
            {t('integrationsCatalog.token.label')}
          </label>
          <Input
            id={`catalog-token-${entry.id}`}
            type="password"
            autoComplete="off"
            value={readToken(entry)}
            onChange={(event) => setTokenValue(entry.id, event.target.value)}
            placeholder={t('integrationsCatalog.token.placeholder')}
            className="max-w-xs"
          />
          {mcp.tokenHelpUrl ? (
            <a href={mcp.tokenHelpUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground">
              {t('integrationsCatalog.token.getToken')}
              <Icon name="external-link" className="size-3.5" />
            </a>
          ) : null}
        </div>
      ) : null}
      {needsToken && mcp.remote?.tokenOptional ? (
        <p className="text-sm text-muted-foreground">{t('integrationsCatalog.token.optional')}</p>
      ) : null}
      {envInputs.length > 0 ? (
        <div className="flex flex-col gap-3 pt-1">
          <div className="flex flex-col gap-1">
            <h3 className="text-sm font-medium text-foreground">{t('integrationsCatalog.envInputs.heading')}</h3>
            <p className="text-sm text-muted-foreground">{t('integrationsCatalog.envInputs.note')}</p>
          </div>
          {envInputs.map((input) => (
            <div key={input.id} className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
              <label htmlFor={`catalog-env-${entry.id}-${input.id}`} className="w-36 shrink-0 text-sm text-muted-foreground">
                {t(input.labelKey)}
              </label>
              <Input
                id={`catalog-env-${entry.id}-${input.id}`}
                type="password"
                autoComplete="off"
                required={input.required}
                value={readEnvValue(entry, input.id)}
                onChange={(event) => setEnvValue(entry.id, input.id, event.target.value)}
                placeholder={input.envName}
                className="max-w-xs"
              />
            </div>
          ))}
        </div>
      ) : null}
      {notes.length > 0 ? <p className="text-sm text-muted-foreground">{notes.join(' ')}</p> : null}
    </section>
  );
}

function CatalogConnection({ entry, mcp, inventory, autoStart, onAutoStartConsumed }:
  Pick<CatalogDetailProps, 'entry' | 'inventory' | 'autoStart' | 'onAutoStartConsumed'> & { mcp: CatalogMcpComponent },
): React.ReactNode {
  const { t } = useI18n();
  const { mcpStatuses, mcpServers, settingsDirectory } = inventory;
  const runtime = mcpStatusOf(mcpStatuses[entry.id]);
  const server = mcpServers.find((candidate) => candidate.serverId === entry.id);
  const isAwaitingAuth = mcpAuthRequired(mcpStatuses[entry.id]);
  const state: { label: string; tone: IntegrationCatalogStatusTone } = runtime === 'disabled' || (server && !server.enabled)
    ? { label: t('integrationsCatalog.status.disabled'), tone: 'neutral' }
    : runtime === 'connected'
      ? { label: t('integrationsCatalog.connection.connected'), tone: 'success' }
      : isAwaitingAuth
        ? { label: t('integrationsCatalog.status.needsAuth'), tone: 'warning' }
        : runtime === 'failed'
          ? { label: t('integrationsCatalog.status.savedNotConnected'), tone: 'warning' }
          : { label: t('integrationsCatalog.connection.idle'), tone: 'neutral' };
  const showSignIn = mcp.auth === 'oauth' && runtime !== 'connected' && runtime !== 'disabled';
  return (
    <section className="flex flex-col gap-3">
      <SectionHeading title={t('integrationsCatalog.detail.connection')} />
      <div className="rounded-xl border border-border bg-surface-elevated p-4">
        <div className="flex items-center gap-3">
          <BrandTile entry={entry} size="sm" />
          <span className="min-w-0 flex-1 truncate text-sm text-foreground">{entry.name}</span>
          <span className={cn('flex shrink-0 items-center gap-1.5 text-sm', statusTextClass(state.tone))}>
            <span className="size-1.5 rounded-full bg-current" aria-hidden />
            {state.label}
          </span>
        </div>
        {showSignIn ? (
          <div className="mt-4 border-t border-border pt-4">
            <p className="mb-3 text-sm text-muted-foreground">{t('integrationsCatalog.oauth.waiting')}</p>
            <McpOAuthSignIn
              serverId={entry.id}
              directory={settingsDirectory}
              autoStart={autoStart}
              onAutoStartConsumed={onAutoStartConsumed}
              onConnected={() => { void useMcpStore.getState().connect(entry.id, settingsDirectory); }}
            />
          </div>
        ) : null}
      </div>
    </section>
  );
}

export function CatalogDetail({
  entry, onBack, autoStart, onAutoStartConsumed, inventory, installation,
}: CatalogDetailProps): React.ReactNode {
  const { t } = useI18n();
  const { configureComponent, isComponentInstalled, isEntryInstalled, isMcpInstalled, openInSettings, statusOf } = inventory;
  const { busyId, fields, promptInstall, requestInstall, setConfirm } = installation;
  const { readInput, canInstallEntry } = fields;
  const renderComponentRow = (component: CatalogComponent): React.ReactNode => {
    const componentInstalled = isComponentInstalled(entry, component);
    const href = catalogComponentHref(component);
    const detail = component.kind === 'mcp'
      ? component.remote
        ? interpolateCatalogTokens(component.remote.url, Object.fromEntries((entry.inputs ?? []).map((input) => [input.id, readInput(entry, input.id)])))
        : component.local?.command.join(' ') ?? null
      : `${component.source} · ${component.subpath}`;

    return (
      <div key={catalogComponentKey(component)} className="flex items-center gap-3 py-3">
        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
          <Icon name={COMPONENT_ICON[component.kind]} className="size-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="truncate text-sm text-foreground">{catalogComponentName(entry, component)}</div>
          {detail ? <div className="truncate font-mono text-xs text-muted-foreground" dir="ltr">{detail}</div> : null}
          {component.kind === 'skill' ? (
            <p className="truncate text-xs text-muted-foreground">{t('integrationsCatalog.detail.skillNote')}</p>
          ) : null}
          {component.kind === 'skill' && component.termsUrl ? (
            <a href={component.termsUrl} target="_blank" rel="noreferrer" className="mt-0.5 inline-flex items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground">
              {t('integrationsCatalog.component.terms')}
              <Icon name="external-link" className="size-3" />
            </a>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          {componentInstalled ? (
            <>
              <span className="me-1 flex items-center gap-1 typography-micro text-[var(--status-success-text)]">
                <Icon name="check" className="size-3.5" />
                {t('integrationsCatalog.status.installed')}
              </span>
              <Button
                variant="ghost"
                size="icon"
                className="text-muted-foreground"
                aria-label={t('integrationsCatalog.action.configure')}
                title={t('integrationsCatalog.action.configure')}
                onClick={() => configureComponent(entry, component)}
              >
                <Icon name="settings-3" className="size-4" />
              </Button>
            </>
          ) : isEntryInstalled(entry) ? (
            <Button
              variant="outline"
              size="xs"
              className="me-1"
              disabled={busyId === entry.id}
              onClick={() => {
                if (component.kind === 'skill') configureComponent(entry, component);
                else promptInstall(entry, component);
              }}
            >
              {t('integrationsCatalog.action.install')}
            </Button>
          ) : null}
          {href ? (
            <Button variant="ghost" size="icon" className="text-muted-foreground" asChild>
              <a href={href} target="_blank" rel="noreferrer" aria-label={t('integrationsCatalog.info.source')} title={t('integrationsCatalog.info.source')}>
                <Icon name="external-link" className="size-4" />
              </a>
            </Button>
          ) : null}
        </div>
      </div>
    );
  };

  const renderComponentGroup = (kind: CatalogComponent['kind'], titleKey: I18nKey): React.ReactNode => {
    const components = entry.components.filter((component) => component.kind === kind);
    if (components.length === 0) return null;
    return (
      <section key={kind}>
        <SectionHeading title={t(titleKey)} count={kind === 'mcp' ? undefined : components.length} />
        <div className="divide-y divide-border">
          {components.map((component) => renderComponentRow(component))}
        </div>
      </section>
    );
  };

  const renderHeaderActions = (): React.ReactNode => {
    const isBusy = busyId === entry.id;
    if (!isEntryInstalled(entry)) {
      return (
        <Button size="lg" disabled={isBusy || !canInstallEntry(entry)} onClick={() => requestInstall(entry)}>
          <Icon name={isBusy ? 'loader-4' : 'add'} className={cn('size-4', isBusy && 'animate-spin')} />
          {isBusy ? t('integrationsCatalog.action.installing') : t('integrationsCatalog.action.install')}
        </Button>
      );
    }
    return (
      <div className="flex items-center gap-1.5">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="text-muted-foreground" disabled={isBusy} aria-label={t('integrationsCatalog.action.more')}>
              <Icon name="more" className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem variant="destructive" onSelect={() => setConfirm({ kind: 'uninstall', entry })}>
              <Icon name="delete-bin" className="size-4" />
              <span>{t('integrationsCatalog.action.uninstall')}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
        <Button variant="outline" size="lg" onClick={() => openInSettings(entry)}>
          <Icon name="settings-3" className="size-4" />
          {t('integrationsCatalog.action.manage')}
        </Button>
      </div>
    );
  };

  const status = statusOf(entry);
  const mcp = catalogMcpComponent(entry);
  const installed = isEntryInstalled(entry);
  const mcpInstalled = Boolean(mcp) && isMcpInstalled(entry);
  const sources = [...new Set(entry.components.flatMap((component) => component.kind === 'skill' ? [component.source] : []))];

  return (
    <div className="mx-auto w-full max-w-3xl px-8 pb-12 pt-4">
      <nav className="flex items-center gap-1 text-sm" aria-label={t('integrationsCatalog.page.title')}>
        <Button variant="ghost" size="sm" onClick={onBack} className="text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring">
          {t('integrationsCatalog.page.title')}
        </Button>
        <Icon name="arrow-right-s" className="size-4 text-muted-foreground/60" />
        <span className="truncate text-foreground">{entry.name}</span>
      </nav>

      <header className="mt-8">
        <BrandTile entry={entry} size="lg" />
        <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0 flex-1">
            <h1 className="text-2xl font-semibold text-foreground">{entry.name}</h1>
            <p className="mt-1 text-sm text-muted-foreground">{t(entry.descriptionKey)}</p>
            <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                {entry.publisher}
                {entry.verified ? <Icon name="verified-badge" className="size-4 text-[var(--status-info-text)]" aria-label={t('integrationsCatalog.detail.official')} /> : null}
              </span>
              {installed || entry.status === 'beta' ? (
                <span className={cn('inline-flex items-center gap-1.5', installed ? statusTextClass(status.tone) : null)}>
                  <span className="size-1.5 rounded-full bg-current" aria-hidden />
                  {installed ? status.label : t('integrationsCatalog.status.beta')}
                </span>
              ) : null}
            </div>
          </div>
          <div className="flex shrink-0 items-center">{renderHeaderActions()}</div>
        </div>
      </header>

      <div className="mt-10 flex flex-col gap-10">
        {mcp && !mcpInstalled ? <CatalogSetup entry={entry} mcp={mcp} fields={fields} /> : null}
        {mcp && mcpInstalled ? (
          <CatalogConnection
            entry={entry}
            mcp={mcp}
            inventory={inventory}
            autoStart={autoStart}
            onAutoStartConsumed={onAutoStartConsumed}
          />
        ) : null}

        <section className="flex flex-col gap-3">
          <SectionHeading title={t('integrationsCatalog.detail.about')} />
          <p className="text-sm leading-relaxed text-foreground">{t(entry.detailsKey)}</p>
        </section>

        {renderComponentGroup('mcp', 'integrationsCatalog.group.mcp')}
        {renderComponentGroup('skill', 'integrationsCatalog.group.skills')}

        <section className="flex flex-col gap-3">
          <SectionHeading title={t('integrationsCatalog.detail.info')} />
          <dl className="grid grid-cols-[minmax(8rem,max-content)_1fr] gap-x-8 gap-y-2.5 text-sm">
            <dt className="text-muted-foreground">{t('integrationsCatalog.info.developer')}</dt>
            <dd className="min-w-0 text-foreground">{entry.publisher}</dd>
            <dt className="text-muted-foreground">{t('integrationsCatalog.info.category')}</dt>
            <dd className="min-w-0 text-foreground">{entry.categories.map((target) => t(CATEGORY_LABEL_KEY[target])).join(', ')}</dd>
            {mcp ? (
              <>
                <dt className="text-muted-foreground">{t('integrationsCatalog.info.auth')}</dt>
                <dd className="min-w-0 text-foreground">{t(componentKindLabelKey(mcp))}</dd>
              </>
            ) : null}
            <dt className="text-muted-foreground">{t('integrationsCatalog.info.website')}</dt>
            <dd className="min-w-0">
              <a href={entry.homepage} target="_blank" rel="noreferrer" className="inline-flex max-w-full items-center gap-1 text-foreground transition-colors hover:text-[var(--primary-text)]">
                <span className="truncate" dir="ltr">{entry.homepage.replace(/^https?:\/\//, '')}</span>
                <Icon name="external-link" className="size-3.5 shrink-0 text-muted-foreground" />
              </a>
            </dd>
            {sources.map((source) => (
              <React.Fragment key={source}>
                <dt className="text-muted-foreground">{t('integrationsCatalog.info.source')}</dt>
                <dd className="min-w-0">
                  <a href={`https://github.com/${source}`} target="_blank" rel="noreferrer" className="inline-flex max-w-full items-center gap-1 font-mono text-xs text-foreground transition-colors hover:text-[var(--primary-text)]" dir="ltr">
                    <span className="truncate">{source}</span>
                    <Icon name="external-link" className="size-3.5 shrink-0 text-muted-foreground" />
                  </a>
                </dd>
              </React.Fragment>
            ))}
          </dl>
        </section>

        <p className="text-xs leading-relaxed text-muted-foreground">{t('integrationsCatalog.detail.dataNote')}</p>
      </div>
    </div>
  );
}
