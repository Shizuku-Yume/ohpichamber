import { z } from 'zod';

import { parseMetadata } from '@/lib/metadataParse';
import type { Session, SessionMetadata as Metadata } from '@ohpichamber/agent-contract';
import { withSessionWorkState } from '@/lib/sessionWorkMetadata';

const operatorChildLinkSchema = z.object({
  ohpichamber: z.object({ kind: z.literal('operator-child'), parentID: z.string().min(1) }),
});

const OPERATOR_CHILD_DENIED_TOOLS = new Set(['question', 'ohpichamber_secret']);

const ohpichamberSchema = z.object({ ohpichamber: z.record(z.string(), z.json()) });

export const operatorChildParentId = (metadata: unknown): string | undefined => (
  parseMetadata(operatorChildLinkSchema, metadata).data?.ohpichamber.parentID
);

export const isOperatorChildSession = (session: Session | null | undefined): boolean => (
  operatorChildParentId(session?.metadata) !== undefined
);

export const metadataAfterTakeOver = (metadata: Metadata, now: number): Metadata => {
  const { kind: _kind, parentID: _parentID, ...namespace } = ohpichamberSchema.safeParse(metadata).data?.ohpichamber ?? {};
  return withSessionWorkState({ ...metadata, ohpichamber: namespace }, 'open', now);
};

export const permissionsAfterTakeOver = <Rule extends { action: string; resource: string; effect: string }>(permissions: readonly Rule[] | undefined): Rule[] => (
  (permissions ?? []).filter((rule) => !(OPERATOR_CHILD_DENIED_TOOLS.has(rule.action) && rule.resource === '*' && rule.effect === 'deny'))
);
