import React from 'react';
import type { ToolCallPart } from '@ohpichamber/agent-contract';
import { HighlightedCode } from '@/components/code/HighlightedCode';
import type { ToolPopupContent } from '../../types';
import { tryParseJsonOutput } from '../../toolRenderers';
import { isShellTool } from '@/lib/toolHelpers';
import { TOOL_COLLAPSED_CUSTOM_STYLE, CODE_TAG_PROPS } from './toolRowStyles';
import { getToolOutputLanguage, getToolOutputText } from './toolOutputText';
import { StreamingPlainTextOutput } from './StreamingPlainTextOutput';
import { JsonToolOutput } from './JsonToolOutput';
import { CommandOutput } from './CommandOutput';

export const ToolScrollableTextOutput: React.FC<{
    output: string;
    toolName: string;
    input: ToolCallPart['input'] | undefined;
    isStreaming?: boolean;
    onShowPopup?: (content: ToolPopupContent) => void;
}> = ({ output, toolName, input, isStreaming = false }) => {
    const renderedOutput = React.useMemo(() => getToolOutputText(output, toolName), [output, toolName]);
    const outputLanguage = getToolOutputLanguage(renderedOutput, toolName, input);
    const jsonResult = React.useMemo(() => tryParseJsonOutput(renderedOutput), [renderedOutput]);

    if (isShellTool(toolName) && isStreaming) {
        return (
            <div className="typography-code text-muted-foreground">
                <StreamingPlainTextOutput output={renderedOutput} />
            </div>
        );
    }

    if (jsonResult.isJson) {
        return <JsonToolOutput jsonResult={jsonResult} renderedOutput={renderedOutput} />;
    }

    if (isShellTool(toolName)) {
        return <CommandOutput output={renderedOutput} language={outputLanguage} />;
    }

    return (
        <div>
            <HighlightedCode
                language={outputLanguage}
                code={renderedOutput}
                style={TOOL_COLLAPSED_CUSTOM_STYLE}
                codeStyle={CODE_TAG_PROPS.style}
                wrap
            />
        </div>
    );
};

ToolScrollableTextOutput.displayName = 'ToolScrollableTextOutput';
