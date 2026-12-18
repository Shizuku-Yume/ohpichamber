
import React from 'react';

import { Icon } from '@/components/icon/Icon';
import { Button } from '@/components/ui/button';
import { ProviderIcon } from '@/components/sourceControl/ProviderIcon';
import { useSourceControlProvider } from '@/lib/source-control/providers/registry';
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';

type ComposerAttachmentControlsProps = {
    footerIconButtonClass: string;
    iconSizeClass: string;
    handlePickLocalFiles: () => void;
    openGitHubPicker: () => void;
    repositoryProvider?: string | null;
    onOpenSettings?: () => void;
    onMenuOpenChange?: (open: boolean) => void;
    onOpenMobileSheet?: () => void;
    filesOnly?: boolean;
};

export const ComposerAttachmentControls = React.memo(function ComposerAttachmentControls(props: ComposerAttachmentControlsProps) {
    const { t } = useI18n();
    const {
        footerIconButtonClass,
        iconSizeClass,
        handlePickLocalFiles,
        openGitHubPicker,
        repositoryProvider = null,
        onOpenSettings,
        filesOnly = false,
    } = props;
    const repositoryDescriptor = useSourceControlProvider(repositoryProvider);

    return (
        <div className="flex items-center gap-x-1.5">
            <div className="relative inline-flex">
                {props.onOpenMobileSheet && !filesOnly ? (
                    <button
                        type="button"
                        className={footerIconButtonClass}
                        onClick={props.onOpenMobileSheet}
                        onMouseDown={(event) => event.preventDefault()}
                        onPointerDownCapture={(event) => {
                            if (event.pointerType === 'touch') {
                                event.preventDefault();
                            }
                        }}
                        title={t('chat.chatInput.actions.addAttachment')}
                        aria-label={t('chat.chatInput.actions.addAttachment')}
                    >
                        <Icon name="add-circle" className={cn(iconSizeClass, 'text-current')} />
                    </button>
                ) : filesOnly ? (
                    <Tooltip>
                        <TooltipTrigger asChild>
                            <Button variant={null} size="icon"
                                type="button"
                                className={cn('rounded-none', footerIconButtonClass)}
                                onClick={handlePickLocalFiles}
                                aria-label={t('chat.chatInput.actions.attachFiles')}
                            >
                                <Icon name="attachment-2" className={cn('size-auto', iconSizeClass, 'text-current')} />
                            </Button>
                        </TooltipTrigger>
                        <TooltipContent side="top" sideOffset={8}>{t('chat.chatInput.actions.attachFiles')}</TooltipContent>
                    </Tooltip>
                ) : (
                    <DropdownMenu onOpenChange={props.onMenuOpenChange}>
                        <Tooltip>
                            <TooltipTrigger asChild>
                                <span className="inline-flex">
                                    <DropdownMenuTrigger asChild>
                                        <button
                                            type="button"
                                            className={footerIconButtonClass}
                                            aria-label={t('chat.chatInput.actions.addAttachment')}
                                        >
                                            <Icon name="add-circle" className={cn(iconSizeClass, 'text-current')} />
                                        </button>
                                    </DropdownMenuTrigger>
                                </span>
                            </TooltipTrigger>
                            <TooltipContent side="top" sideOffset={8}>{t('chat.chatInput.actions.addAttachment')}</TooltipContent>
                        </Tooltip>
                        <DropdownMenuContent side="top" align="start">
                            <DropdownMenuItem
                                onSelect={() => {
                                    requestAnimationFrame(handlePickLocalFiles);
                                }}
                            >
                                <Icon name="attachment-2" />
                                {t('chat.chatInput.actions.attachFiles')}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                                onSelect={() => {
                                    requestAnimationFrame(openGitHubPicker);
                                }}
                            >
                                <ProviderIcon descriptor={repositoryDescriptor} />
                                {t(`chat.chatInput.actions.linkRepositoryItem.${repositoryDescriptor.terminology.changeRequest}`, { provider: repositoryDescriptor.label })}
                            </DropdownMenuItem>
                        </DropdownMenuContent>
                    </DropdownMenu>
                )}
            </div>

            {onOpenSettings ? (
                <Tooltip>
                    <TooltipTrigger asChild>
                        <Button variant={null} size="icon"
                            type="button"
                            onClick={onOpenSettings}
                            className={cn('rounded-none', footerIconButtonClass)}
                            aria-label={t('chat.chatInput.actions.modelAgentSettings')}
                        >
                            <Icon name="ai-agent" className={cn('size-auto', iconSizeClass, 'text-current')} />
                        </Button>
                    </TooltipTrigger>
                    <TooltipContent side="top" sideOffset={8}>{t('chat.chatInput.actions.modelAgentSettings')}</TooltipContent>
                </Tooltip>
            ) : null}
        </div>
    );
}, (prev, next) => (
    prev.footerIconButtonClass === next.footerIconButtonClass
    && prev.iconSizeClass === next.iconSizeClass
    && prev.onOpenSettings === next.onOpenSettings
    && prev.onMenuOpenChange === next.onMenuOpenChange
    && prev.onOpenMobileSheet === next.onOpenMobileSheet
    && prev.filesOnly === next.filesOnly
    && prev.repositoryProvider === next.repositoryProvider
));
