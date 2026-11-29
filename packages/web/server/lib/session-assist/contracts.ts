export interface AssistTargets {
  recap: boolean;
  suggestion: boolean;
}

export interface ToolActivity {
  kind: 'file' | 'command' | 'tool';
  label: string;
  outcome: string;
  jobID?: string | undefined;
  coverage?: 'one' | 'every' | 'last' | 'part' | 'none';
}

export interface BackgroundResult {
  jobID: string;
  outcome: string;
}

export interface AssistMessage {
  id: string;
  role: string;
  created: number | null;
  transparent: boolean;
  providerId?: string | undefined;
  modelId?: string | undefined;
  complete: boolean;
  activity: ToolActivity[];
  backgroundResults: BackgroundResult[];
  text: string;
  authored: string;
}

export interface AssistTurn {
  user: AssistMessage;
  assistant: AssistMessage | null;
  complete: boolean;
  activity: ToolActivity[];
}

export interface AssistContext {
  turns: AssistTurn[];
  last: AssistMessage;
}
