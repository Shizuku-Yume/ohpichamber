import React from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { Icon } from '@/components/icon/Icon';
import { formatChangeRequestReference } from '@/lib/source-control/providers/terminology';
import { ReviewPushFields } from './ReviewPushFields';
import { ButtonTooltip } from '@/components/ui/action-toolbar';
import { joinProjectPath } from '@/lib/source-control/projectPath';
import type { PullRequestStatus } from './usePullRequestStatus';
import type { PullRequestDraft } from './usePullRequestDraft';
import type { PullRequestActions } from './usePullRequestActions';

interface PullRequestCreateFormProps {
  branch: string;
  trackingBranch?: string;
  ahead: number;
  request: PullRequestStatus;
  form: PullRequestDraft;
  actions: PullRequestActions;
  repoUrl: string | null;
  refreshButton: React.ReactNode;
  hasTouchInput: boolean;
}

export function PullRequestCreateForm({
  branch, trackingBranch, ahead, request, form, actions, repoUrl, refreshButton, hasTouchInput,
}: PullRequestCreateFormProps) {
  const { t, descriptorOf, readContext, detectedUpstream, createByPush } = request;
  const {
    title, setTitle, body, setBody, draft, chooseDraft, additionalContext, setAdditionalContext, isContextOpen,
    setIsContextOpen, topic, setTopic, hashtags, setHashtags, privateChange, setPrivateChange, parentChangeRequest,
    targetBaseBranch, chooseTargetBaseBranch, availableBaseBranches, useDetectedUpstream, isGenerating, generateDescription,
  } = form;
  const {
    branchPush, confirmation, changeIdPreflight, isCreating, needsPush, createPr, createDisabled,
    pushForReview, pushForReviewDisabled, addChangeId,
  } = actions;
  const descriptionId = React.useId();
  const notesShown = isContextOpen || additionalContext.trim().length > 0;
  const unpushedNotice = !needsPush
    ? null
    : !trackingBranch
      ? t('gitView.pr.unpushed.unpublished')
      : ahead === 1
        ? t('gitView.pr.unpushed.one')
        : t('gitView.pr.unpushed.many', { count: ahead });
  const createLabel = needsPush
    ? t(draft ? 'gitView.pr.actions.pushAndCreateDraftPr' : 'gitView.pr.actions.pushAndCreatePr')
    : t(draft ? 'gitView.pr.actions.createDraftPr' : 'gitView.pr.actions.createPr');

  return (
    <>
      <div className="flex min-w-0 items-center gap-1.5">
        <Icon name="git-pull-request" className="size-4 shrink-0 text-muted-foreground" />
        <span dir="ltr" className="min-w-0 truncate typography-ui-label text-foreground" title={branch}>{branch}</span>
        <Icon name="arrow-right" className="size-3.5 shrink-0 text-muted-foreground" />
        {useDetectedUpstream && detectedUpstream ? (
          <span className="min-w-0 shrink truncate typography-meta text-muted-foreground">{joinProjectPath(detectedUpstream.owner, detectedUpstream.name)}</span>
        ) : null}
        {availableBaseBranches.length > 0 ? (
          <Select value={targetBaseBranch} onValueChange={chooseTargetBaseBranch}>
            <Tooltip>
              <TooltipTrigger asChild>
                <SelectTrigger className="w-auto min-w-0" aria-label={t('gitView.pr.field.baseBranch')}>
                  <SelectValue placeholder={t('gitView.pr.placeholder.selectBaseBranch')} />
                </SelectTrigger>
              </TooltipTrigger>
              <TooltipContent><p>{t('gitView.pr.field.baseBranch')}</p></TooltipContent>
            </Tooltip>
            <SelectContent>
              {availableBaseBranches.map((candidate) => (
                <SelectItem key={candidate} value={candidate}>{candidate}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <Input
            value={targetBaseBranch}
            onChange={(e) => chooseTargetBaseBranch(e.target.value)}
            placeholder={t('gitView.pr.placeholder.main')}
            aria-label={t('gitView.pr.field.baseBranch')}
            className="h-7 w-32"
          />
        )}
        <div className="ms-auto flex shrink-0 items-center gap-0.5">
          {repoUrl ? (
            <Tooltip>
              <TooltipTrigger asChild>
                <Button variant="ghost" size="icon" asChild>
                  <a href={repoUrl} target="_blank" rel="noopener noreferrer" aria-label={t('gitView.pr.actions.repo')}>
                    <Icon name="external-link" className="size-4 text-muted-foreground" />
                  </a>
                </Button>
              </TooltipTrigger>
              <TooltipContent><p>{t('gitView.pr.actions.repo')}</p></TooltipContent>
            </Tooltip>
          ) : null}
          {refreshButton}
        </div>
      </div>
      {parentChangeRequest ? (
        <div className="flex min-w-0 items-center gap-1.5 typography-meta text-muted-foreground">
          <Icon name="stack" className="size-3.5 shrink-0" />
          <span className="truncate">{t('stacks.create.stacksOn', { reference: formatChangeRequestReference(descriptorOf(readContext?.provider), parentChangeRequest.number) })}</span>
        </div>
      ) : null}

      {createByPush ? (
        <ReviewPushFields
          preflight={changeIdPreflight}
          topic={topic}
          onTopicChange={setTopic}
          hashtags={hashtags}
          onHashtagsChange={setHashtags}
          wip={draft}
          onWipChange={chooseDraft}
          privateChange={privateChange}
          onPrivateChange={setPrivateChange}
          onAddChangeId={() => void addChangeId()}
          disabled={isCreating}
        />
      ) : (
        <>
          <label className="space-y-1">
            <div className="typography-micro text-muted-foreground">{t('gitView.pr.field.title')}</div>
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={t('gitView.pr.placeholder.title')}
              autoCorrect={hasTouchInput ? "on" : "off"}
              autoCapitalize={hasTouchInput ? "sentences" : "off"}
              spellCheck={hasTouchInput}
            />
          </label>

          <div className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <label htmlFor={descriptionId} className="typography-micro text-muted-foreground">{t('gitView.pr.field.description')}</label>
              <div className="flex items-center">
                <ButtonTooltip sideOffset={8} label={t('contextTooltips.git.generateDescription')}>
                  <Button
                    variant="ghost"
                    size="xs"
                    className="rounded-e-none"
                    onClick={generateDescription}
                    disabled={isGenerating || isCreating}
                  >
                    {isGenerating ? <Icon name="loader-4" className="size-3.5 animate-spin" /> : <Icon name="ai-generate-2" className="size-3.5 text-primary" />}
                    {t('gitView.commit.generate')}
                  </Button>
                </ButtonTooltip>
                <DropdownMenu>
                  <ButtonTooltip sideOffset={8} label={t('gitView.pr.generate.optionsAria')}>
                    <DropdownMenuTrigger asChild>
                      <Button
                        variant="ghost"
                        size="xs"
                        className="rounded-s-none border-s-0"
                        disabled={isGenerating || isCreating}
                        aria-label={t('gitView.pr.generate.optionsAria')}
                      >
                        <Icon name="arrow-down-s" className="size-3.5" />
                      </Button>
                    </DropdownMenuTrigger>
                  </ButtonTooltip>
                  <DropdownMenuContent align="end" className="w-60">
                    <DropdownMenuItem onSelect={() => setIsContextOpen(true)}>
                      <Icon name="sticky-note" className="size-4 shrink-0" />
                      {t('gitView.pr.generate.withNotes')}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </div>
            {notesShown ? (
              <div className="relative">
                <Textarea
                  value={additionalContext}
                  onChange={(e) => setAdditionalContext(e.target.value)}
                  className="min-h-[72px] pe-9"
                  placeholder={t('gitView.pr.placeholder.additionalContext')}
                  aria-label={t('gitView.pr.generate.notesAria')}
                  autoFocus={isContextOpen && !additionalContext}
                />
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="absolute inset-e-1.5 top-1.5"
                      onClick={() => {
                        setAdditionalContext('');
                        setIsContextOpen(false);
                      }}
                      aria-label={t('gitView.pr.generate.removeNotesAria')}
                    >
                      <Icon name="close" className="size-3.5" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent><p>{t('gitView.pr.generate.removeNotesAria')}</p></TooltipContent>
                </Tooltip>
              </div>
            ) : null}
            <Textarea
              id={descriptionId}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              className="min-h-[140px]"
              placeholder={t('gitView.pr.placeholder.whatChanged')}
              autoCorrect={hasTouchInput ? "on" : "off"}
              autoCapitalize={hasTouchInput ? "sentences" : "off"}
              spellCheck={hasTouchInput}
            />
          </div>
        </>
      )}

      {unpushedNotice && !createByPush ? (
        <div className="flex items-center gap-1.5 typography-micro text-[var(--status-warning)]">
          <Icon name="arrow-up" className="size-3.5 shrink-0" />
          {unpushedNotice}
        </div>
      ) : null}
      <div className="flex justify-end">
        {createByPush ? (
          <ButtonTooltip sideOffset={8} label={t('contextTooltips.git.pushForReview')}>
            <Button size="sm" className="justify-center gap-2" onClick={() => void pushForReview()} disabled={pushForReviewDisabled}>
              {isCreating ? <Icon name="loader-4" className="size-4 animate-spin" /> : <Icon name="upload-2" className="size-4" />}
              <span>{t('gitView.change.push.forReview')}</span>
            </Button>
          </ButtonTooltip>
        ) : (
          <div className="flex items-center">
            <ButtonTooltip sideOffset={8} label={t('contextTooltips.git.createChangeRequest')}>
              <Button
                size="sm"
                className="justify-center gap-2 rounded-e-none"
                onClick={createPr}
                disabled={createDisabled}
              >
                {isCreating ? <Icon name="loader-4" className="size-4 animate-spin" /> : <Icon name={draft ? 'git-pr-draft' : 'git-pull-request'} className="size-4" />}
                <span>{createLabel}</span>
              </Button>
            </ButtonTooltip>
            <DropdownMenu>
              <ButtonTooltip sideOffset={8} label={t('gitView.pr.createKindAria')}>
                <DropdownMenuTrigger asChild>
                  <Button
                    size="sm"
                    className="rounded-s-none border-s-0"
                    disabled={isCreating}
                    aria-label={t('gitView.pr.createKindAria')}
                  >
                    <Icon name="arrow-down-s" className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
              </ButtonTooltip>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuRadioGroup value={draft ? 'draft' : 'ready'} onValueChange={(value) => chooseDraft(value === 'draft')}>
                  <DropdownMenuRadioItem value="ready">{t('gitView.pr.actions.createPr')}</DropdownMenuRadioItem>
                  <DropdownMenuRadioItem value="draft">{t('gitView.pr.actions.createDraftPr')}</DropdownMenuRadioItem>
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        )}
      </div>
      {branchPush.dialogs}
      {confirmation.dialog}
    </>
  );
}
