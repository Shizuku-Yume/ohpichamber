import React from 'react';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { PatchDiff } from '@pierre/diffs/react';
import { HighlightedCode } from '@/components/code/HighlightedCode';
import { cn } from '@/lib/utils';
import { SimpleMarkdownRenderer } from '../MarkdownRenderer';
import { toolDisplayStyles } from '@/lib/typography';
import { isGrepTool, isGlobTool, isQuestionTool, isSubagentTool, isWebSearchTool } from '@/lib/toolHelpers';
import { useOptionalThemeSystem } from '@/contexts/useThemeSystem';
import { ensurePierreThemeRegistered } from '@/lib/shiki/appThemeRegistry';
import { getDefaultTheme } from '@/lib/theme/themes';
import { renderGlobOutput, renderGrepOutput, renderWebSearchOutput, tryParseJsonOutput } from './toolRenderers';
import type { ToolPopupContent, DiffViewMode } from './types';
import { DiffViewToggle } from './DiffViewToggle';
import { useDefaultDiffViewMode } from './useDefaultDiffViewMode';
import { JsonTreeView } from '@/components/ui/JsonTreeView';
import { Icon } from "@/components/icon/Icon";
import { getToolIcon } from './parts/toolPresentation';
import { useI18n } from '@/lib/i18n';
import { MediaPreviewDialog } from './ToolOutputMediaPreview';
import { MermaidPreviewDialog } from './ToolOutputMermaidPreview';

interface ToolOutputDialogProps {
    popup: ToolPopupContent;
    onOpenChange: (open: boolean) => void;
    isMobile: boolean;
}

const DIALOG_CODE_TAG_PROPS = { style: { background: 'transparent', backgroundColor: 'transparent', fontSize: 'inherit' } };

type PierreThemeConfig = {
    theme: { light: string; dark: string };
    themeType: 'light' | 'dark';
};

const TOOL_DIFF_UNSAFE_CSS = `
  [data-diff-header],
  [data-diff] {
    [data-separator] {
      height: 24px !important;
    }
  }
`;

const TOOL_DIFF_METRICS = {
    hunkLineCount: 50,
    lineHeight: 24,
    diffHeaderHeight: 44,
    hunkSeparatorHeight: 24,
    spacing: 0,
};

const usePierreThemeConfig = (): PierreThemeConfig => {
    const themeSystem = useOptionalThemeSystem();
    const fallbackLightTheme = React.useMemo(() => getDefaultTheme(false), []);
    const fallbackDarkTheme = React.useMemo(() => getDefaultTheme(true), []);

    const availableThemes = React.useMemo(
        () => themeSystem?.availableThemes ?? [fallbackLightTheme, fallbackDarkTheme],
        [fallbackDarkTheme, fallbackLightTheme, themeSystem?.availableThemes],
    );
    const lightThemeId = themeSystem?.lightThemeId ?? fallbackLightTheme.metadata.id;
    const darkThemeId = themeSystem?.darkThemeId ?? fallbackDarkTheme.metadata.id;

    const lightTheme = React.useMemo(
        () => availableThemes.find((theme) => theme.metadata.id === lightThemeId) ?? fallbackLightTheme,
        [availableThemes, fallbackLightTheme, lightThemeId],
    );
    const darkTheme = React.useMemo(
        () => availableThemes.find((theme) => theme.metadata.id === darkThemeId) ?? fallbackDarkTheme,
        [availableThemes, darkThemeId, fallbackDarkTheme],
    );

    React.useEffect(() => {
        ensurePierreThemeRegistered(lightTheme);
        ensurePierreThemeRegistered(darkTheme);
    }, [darkTheme, lightTheme]);

    const currentVariant = themeSystem?.currentTheme.metadata.variant ?? 'light';

    return {
        theme: { light: lightTheme.metadata.id, dark: darkTheme.metadata.id },
        themeType: currentVariant === 'dark' ? 'dark' : 'light',
    };
};

// ── PERF-007: Virtualised sub-components for dialog ──────────────────

const DialogUnifiedDiff: React.FC<{
    popup: ToolPopupContent;
    diffViewMode: DiffViewMode;
    pierreThemeConfig: PierreThemeConfig;
}> = React.memo(({ popup, diffViewMode, pierreThemeConfig }) => {
    const patchContent = popup.content || '';

    return (
        <div className="typography-code">
            <PatchDiff
                patch={patchContent}
                metrics={TOOL_DIFF_METRICS}
                options={{
                    diffStyle: diffViewMode === 'unified' ? 'unified' : 'split',
                    diffIndicators: 'none',
                    hunkSeparators: 'line-info-basic',
                    lineDiffType: 'none',
                    disableFileHeader: true,
                    maxLineDiffLength: 1000,
                    expansionLineCount: 20,
                    overflow: 'wrap',
                    theme: pierreThemeConfig.theme,
                    themeType: pierreThemeConfig.themeType,
                    unsafeCSS: TOOL_DIFF_UNSAFE_CSS,
                }}
                className="block w-full"
            />
        </div>
    );
});

DialogUnifiedDiff.displayName = 'DialogUnifiedDiff';

const ToolOutputDialog: React.FC<ToolOutputDialogProps> = ({ popup, onOpenChange, isMobile }) => {
    const { t } = useI18n();
    const defaultDiffViewMode = useDefaultDiffViewMode();
    const [diffViewMode, setDiffViewMode] = React.useState<DiffViewMode>(defaultDiffViewMode);
    const pierreThemeConfig = usePierreThemeConfig();
    const popupToolName = popup.toolName ?? popup.toolResult?.toolName ?? null;
    const popupInput = popup.input;
    const hasPopupInput = Boolean(popupInput && Object.keys(popupInput).length > 0);
    const argumentsText = React.useMemo(() => {
        if (!popupInput || Object.keys(popupInput).length === 0) return '';
        // Deep inspection shows the complete canonical input. Tool-specific
        // formatting would hide fields the native tool also received.
        return JSON.stringify(popupInput, null, 2);
    }, [popupInput]);
    const popupError = popup.toolResult?.error;

    React.useEffect(() => {
        if (!popup.open) return;
        setDiffViewMode('unified');
    }, [popup.open, popup.title]);

    if (popup.image) {
        return <MediaPreviewDialog popup={popup} onOpenChange={onOpenChange} isMobile={isMobile} />;
    }

    if (popup.mermaid) {
        return <MermaidPreviewDialog popup={popup} onOpenChange={onOpenChange} isMobile={isMobile} />;
    }

    return (
        <Dialog open={popup.open} onOpenChange={onOpenChange}>
            <DialogContent
                className={cn(
                    'overflow-hidden flex flex-col min-h-0 pt-3 pb-4 px-4 gap-1',
                    '[&>button]:top-1.5',
                    isMobile ? 'w-[95vw] max-w-[95vw]' : 'max-w-5xl',
                    isMobile ? '[&>button]:right-1' : '[&>button]:top-2.5 [&>button]:right-4'
                )}
                style={{ maxHeight: '90vh' }}
            >
                <div className="flex-shrink-0 pb-1">
                    <div className="flex items-start gap-2 text-foreground typography-ui-header font-semibold">
                        {popupToolName ? getToolIcon(popupToolName) : (
                            <Icon name="tools" className="h-3.5 w-3.5 text-foreground flex-shrink-0" />
                        )}
                        <span className="break-words flex-1 leading-tight">{popup.title}</span>
                        {popup.isDiff && (
                            <DiffViewToggle
                                mode={diffViewMode}
                                onModeChange={setDiffViewMode}
                                className="mr-8 flex-shrink-0"
                            />
                        )}
                    </div>
                </div>
                <div className="flex-1 min-h-0 rounded-xl border border-border/30 bg-muted/10 overflow-hidden">
                    <div className="h-full max-h-[75vh] overflow-y-auto px-3 pr-4">
                        {hasPopupInput ? (
                            <div className="border-b border-border/20 p-4">
                                <div className="mb-2 typography-ui-label font-medium text-muted-foreground">
                                    {t('chat.toolOutputDialog.arguments')}
                                </div>
                                <div className="bg-transparent rounded-xl border border-border/20">
                                    <HighlightedCode
                                        language="json"
                                        code={argumentsText}
                                        style={toolDisplayStyles.getPopupStyles()}
                                        codeStyle={DIALOG_CODE_TAG_PROPS.style}
                                        wrap
                                    />
                                </div>
                            </div>
                        ) : null}
                        {popupError ? (
                            <div className="border-b border-border/20 p-4">
                                <div className="mb-2 typography-ui-label font-medium text-muted-foreground">
                                    {t('chat.toolPart.error')}
                                </div>
                                <div
                                    className="typography-meta whitespace-pre-wrap rounded-xl border p-2"
                                    style={{
                                        backgroundColor: 'var(--status-error-background)',
                                        color: 'var(--status-error)',
                                        borderColor: 'var(--status-error-border)',
                                    }}
                                >
                                    {popupError}
                                </div>
                            </div>
                        ) : null}
                        {popup.isDiff ? (
                            <DialogUnifiedDiff
                                popup={popup}
                                diffViewMode={diffViewMode}
                                pierreThemeConfig={pierreThemeConfig}
                            />
                        ) : popup.content ? (
                            <div className="p-4">
                                <div className="mb-2 typography-ui-label font-medium text-muted-foreground">
                                    {t('chat.toolPart.output')}
                                </div>
                                {(() => {
                                    if (popupToolName && isGrepTool(popupToolName)) {
                                        return renderGrepOutput(popup.content, isMobile, t) ?? (
                                            <HighlightedCode
                                                language={popup.language || 'text'}
                                                code={popup.content}
                                                style={toolDisplayStyles.getPopupContainerStyles()}
                                                codeStyle={DIALOG_CODE_TAG_PROPS.style}
                                                wrap
                                            />
                                        );
                                    }

                                    if (popupToolName && isGlobTool(popupToolName)) {
                                        return renderGlobOutput(popup.content, isMobile, t) ?? (
                                            <HighlightedCode
                                                language={popup.language || 'text'}
                                                code={popup.content}
                                                style={toolDisplayStyles.getPopupContainerStyles()}
                                                codeStyle={DIALOG_CODE_TAG_PROPS.style}
                                                wrap
                                            />
                                        );
                                    }

                                    if (popupToolName && (isSubagentTool(popupToolName) || isQuestionTool(popupToolName))) {
                                        return <SimpleMarkdownRenderer content={popup.content} variant="tool" />;
                                    }

                                    if (popupToolName && isWebSearchTool(popupToolName)) {
                                        return renderWebSearchOutput(popup.toolResult?.output, { unstyled: true });
                                    }

                                    const jsonResult = tryParseJsonOutput(popup.content);
                                    if (jsonResult.isJson) {
                                        return (
                                            <JsonTreeView
                                                jsonString={popup.content}
                                                initiallyExpandedDepth={3}
                                                maxHeight="70vh"
                                            />
                                        );
                                    }

                                    return (
                                        <HighlightedCode
                                            language={popup.language || 'text'}
                                            code={popup.content}
                                            style={toolDisplayStyles.getPopupContainerStyles()}
                                            codeStyle={DIALOG_CODE_TAG_PROPS.style}
                                            wrap
                                        />
                                    );
                                })()}
                            </div>
                        ) : (
                            <div className="p-8 text-muted-foreground typography-ui-header">
                                <div className="mb-2">{t('chat.toolOutputDialog.commandCompleted')}</div>
                                <div className="typography-meta">{t('chat.toolOutputDialog.noOutputProduced')}</div>
                            </div>
                        )}
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
};

// Mounted by every chat message, which re-renders on each streamed chunk
// while the popup state and handlers stay the same.
export default React.memo(ToolOutputDialog);
