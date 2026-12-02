import { parseMetadata } from '@/lib/metadataParse';
import { z } from 'zod';

import type { Session } from '@ohpichamber/agent-contract';

const workflowAgentMarkSchema = z.object({ ohpichamber: z.object({ kind: z.literal('workflow-agent') }) });

const workflowAgentLinkSchema = z.object({
  ohpichamber: z.object({ kind: z.literal('workflow-agent'), parentID: z.string().min(1) }),
});

export const workflowAgentParentId = (metadata: Session['metadata']): string | undefined => (
  parseMetadata(workflowAgentLinkSchema, metadata).data?.ohpichamber.parentID
);

export const isWorkflowAgentSession = (session: Session | null | undefined): boolean => (
  parseMetadata(workflowAgentMarkSchema, session?.metadata).success
);
