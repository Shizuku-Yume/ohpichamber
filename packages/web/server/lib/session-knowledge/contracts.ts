import type { JsonObject, JsonValue } from '../shared/json-values.js';

export interface KnowledgeNote {
  id: string;
  body: string;
  createdAt: number;
  updatedAt?: number;
}

export interface KnowledgePlan {
  id: string;
  title: string;
  body: string;
}

export interface MemoryTitle {
  title: string;
  createdAt: number;
  updatedAt?: number;
  flagged?: boolean;
}

export interface MemoryIndex {
  global: MemoryTitle[];
  project: MemoryTitle[];
  enabled?: boolean;
  complete?: boolean;
}

export interface MemoryIndexMeasurement {
  budget: number;
  used: number;
  omitted: number;
}

export interface SessionPins {
  notes: string[];
  plans: string[];
}

export interface Checkout {
  directory: string;
  branch: string;
  placeholder?: boolean;
}

export interface KnowledgeInput {
  notes: KnowledgeNote[];
  plans: KnowledgePlan[];
  memory: MemoryIndex;
  linking?: boolean;
  naming?: boolean;
  rendering?: boolean;
  secrets?: boolean;
  workflows?: boolean;
  checkout?: Checkout | null;
  responseStyleInstruction?: string | null | undefined;
  extensions?: string | undefined;
  lead?: { brief: string | null | undefined } | null | undefined;
}

export interface KnowledgeEntries {
  'ohpichamber.pinned': string;
  'ohpichamber.memory': string;
  'ohpichamber.guidance': string;
  'ohpichamber.checkout'?: string;
  'ohpichamber.response-style'?: string;
  'ohpichamber.extensions'?: string;
  'ohpichamber.lead'?: string;
  'ohpichamber.lead-brief'?: string;
}

export interface KnowledgeReadError {
  code: 'PINS_READ_FAILED' | 'PROJECT_READ_FAILED' | 'PLAN_READ_FAILED';
  retryable: boolean;
}

export interface KnowledgeSummary {
  error?: KnowledgeReadError;
  notes: Pick<KnowledgeNote, 'id' | 'body'>[];
  plans: Pick<KnowledgePlan, 'id' | 'title'>[];
  memory?: { global: number; project: number };
}

export interface GuidanceOptions {
  linking: boolean;
  naming: boolean;
  rendering: boolean;
  secrets: boolean;
  workflows: boolean;
}

export interface SessionKnowledgeDependencies {
  projectContextRuntime: {
    readContext: (projectId: string) => Promise<{
      notes: KnowledgeNote[];
      plans: Pick<KnowledgePlan, 'id' | 'title'>[];
    }>;
    readPlan?: (projectId: string, planId: string) => Promise<{ body: string } | null>;
  };
  agentMemoryRuntime?: {
    readAll: (projectId: string | null) => Promise<{
      global: MemoryTitle[];
      project: MemoryTitle[];
      globalFailed: boolean;
      projectFailed: boolean;
    }>;
  };
  resolveProjectId: (directory: string) => Promise<string | null>;
  isAgentMemoryEnabled?: () => Promise<boolean>;
  isMemoryToolAvailable?: () => Promise<boolean>;
  isSessionLinkingAvailable?: (() => boolean | Promise<boolean>) | null;
  isWorkNamingAvailable?: (directory: string) => boolean | Promise<boolean>;
  readCheckoutBranch?: ((directory: string) => string | null | Promise<string | null>) | null;
  readPlaceholderBranch?: ((directory: string, branch: string) => string | null | Promise<string | null>) | null;
  isPageRenderingAvailable?: () => boolean | Promise<boolean>;
  isSecretRequestAvailable?: () => boolean | Promise<boolean>;
  isWorkflowAvailable?: () => boolean | Promise<boolean>;
  readExtensionInstructions?: (directory: string) => Promise<string | null>;
  readLeadBrief?: ((sessionId: string) => Promise<string | null>) | null;
  readSessionMetadata?: ((sessionId: string) => Promise<JsonValue | null | undefined>) | null;
  persistSessionMetadata?: ((sessionId: string, directory: string, patch: { ohpichamber: JsonObject }) => Promise<JsonValue | void>) | null;
}

export interface SessionMetadata {
  ohpichamber?: unknown;
}

export interface OhPiChamberMetadata {
  project_context_pins?: unknown;
}

export interface StoredPins {
  notes?: unknown;
  plans?: unknown;
}
