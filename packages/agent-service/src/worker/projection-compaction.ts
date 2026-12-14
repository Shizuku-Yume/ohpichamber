import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { AgentSessionEvent } from '@oh-my-pi/pi-coding-agent/session/agent-session-events';
import type { SessionManager } from '@oh-my-pi/pi-coding-agent/session/session-manager';
import type { CompactionMethod, SessionCompacting } from '@ohpichamber/agent-contract';
import type { ProjectionEvent, ProjectionInput } from '../projection/protocol.ts';
import type { ProjectionSanitizer } from './projection-redaction.ts';

const CompactionResultExtrasSchema = z.looseObject({
  tokensAfter: z.number().int().nonnegative().optional(),
  warning: z.string().optional(),
});

export function mapCompactionAction(action: string | undefined): CompactionMethod {
  switch (action) {
    case 'context-full':
    case 'soft':
      return 'soft-compacted';
    case 'remote':
      return 'remote-compacted';
    case 'shake':
      return 'shaken';
    case 'snapcompact':
      return 'snap-compacted';
    case 'handoff':
      return 'handed-off';
    default:
      return 'compacted';
  }
}

function mapManualCompactionMode(mode: string | undefined): CompactionMethod {
  switch (mode) {
    case 'shake':
      return 'shaken';
    case 'snapcompact':
      return 'snap-compacted';
    case 'remote':
      return 'remote-compacted';
    case 'handoff':
      return 'handed-off';
    default:
      return 'soft-compacted';
  }
}

type CompactionEvent = Extract<AgentSessionEvent, {
  type: 'auto_compaction_start' | 'manual_compaction_start' | 'auto_compaction_end' | 'manual_compaction_end';
}>;

export class ProjectionCompaction {
  private manualCompactionMode: string | undefined;
  private compactingState: SessionCompacting | null = null;

  constructor(
    private readonly manager: SessionManager,
    private readonly sanitizer: ProjectionSanitizer,
    private readonly syncTodosIfChanged: (timestamp: number) => ProjectionInput | undefined,
  ) {}

  reset(): void {
    this.compactingState = null;
    this.manualCompactionMode = undefined;
  }

  snapshot(): SessionCompacting | null {
    return this.compactingState ? structuredClone(this.compactingState) : null;
  }

  consume(event: CompactionEvent, timestamp: number, emit: (event: ProjectionEvent) => void): void {
    switch (event.type) {
      case 'auto_compaction_start': {
        const method = mapCompactionAction(event.action);
        this.compactingState = { method, reason: event.reason, startedAt: timestamp };
        emit({ type: 'session.updated', compacting: structuredClone(this.compactingState) });
        return;
      }
      case 'manual_compaction_start': {
        this.manualCompactionMode = event.mode;
        const method = mapManualCompactionMode(event.mode);
        this.compactingState = { method, startedAt: timestamp };
        emit({ type: 'session.updated', compacting: structuredClone(this.compactingState) });
        return;
      }
      case 'auto_compaction_end': {
        this.compactingState = null;
        if (event.result === undefined || event.aborted || event.willRetry || event.skipped === true) {
          emit({ type: 'session.updated', compacting: null });
          return;
        }
        this.projectCompactionCommitted(mapCompactionAction(event.action), event.result, timestamp, emit);
        return;
      }
      case 'manual_compaction_end': {
        this.compactingState = null;
        const mode = this.manualCompactionMode;
        this.manualCompactionMode = undefined;
        if (event.result === undefined || event.aborted || event.skipped === true) {
          emit({ type: 'session.updated', compacting: null });
          return;
        }
        this.projectCompactionCommitted(mapManualCompactionMode(mode), event.result, timestamp, emit);
        return;
      }
    }
  }

  private projectCompactionCommitted(
    method: CompactionMethod,
    compactionResult: NonNullable<Extract<AgentSessionEvent, { type: 'auto_compaction_end' }>['result']>,
    timestamp: number,
    emit: (event: ProjectionEvent) => void,
  ): void {
    const latestCompaction = this.manager.getBranch().findLast((entry) => entry.type === 'compaction');
    const matchedCompaction = latestCompaction
      && latestCompaction.firstKeptEntryId === compactionResult.firstKeptEntryId
      && latestCompaction.tokensBefore === compactionResult.tokensBefore
      ? latestCompaction
      : undefined;
    const parsedExtras = CompactionResultExtrasSchema.safeParse(compactionResult);
    const tokensAfter = (parsedExtras.success ? parsedExtras.data.tokensAfter : undefined) ?? matchedCompaction?.tokensAfter;
    const warning = (parsedExtras.success ? parsedExtras.data.warning : undefined) ?? matchedCompaction?.warning;
    emit({
      type: 'session.compacted',
      compactionId: randomUUID(),
      method,
      tokensBefore: compactionResult.tokensBefore,
      ...(tokensAfter !== undefined ? { tokensAfter } : {}),
      ...(compactionResult.summary ? { summary: this.sanitizer.publicText(compactionResult.summary) } : {}),
      ...(warning ? { warning: this.sanitizer.publicText(warning) } : {}),
      completedAt: timestamp,
    });
    const todoUpdate = this.syncTodosIfChanged(timestamp);
    if (todoUpdate) emit(todoUpdate.event);
  }
}
