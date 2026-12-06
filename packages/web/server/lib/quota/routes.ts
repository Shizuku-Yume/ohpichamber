import express from 'express';
import { z } from 'zod';
import { problem } from '../shared/http-problem.js';
import { giftResetTypes, useZaiGiftReset } from './providers/zai-gift-reset.js';
import { requireSelectedCredential, SELECTED_CREDENTIAL_UNAVAILABLE } from './providers/selected-credential.js';
import type { ReadNativeReports } from './native.js';
import type { Application, Request } from '../shared/http-contracts.js';
import type { SelectedCredentialResolver } from '../tts/service.js';
import type * as QuotaProvidersModule from './providers/index.js';

export interface QuotaCatalogSelection {
  workspaceId: string;
  agentDirectoryId: string;
  providerId: string;
  credentialRef: string;
  quotaProviderId?: string | undefined;
}

export interface QuotaRoutesDependencies {
  getQuotaProviders: () => Promise<typeof QuotaProvidersModule>;
  resolveQuotaSelection: (req: Request, providerId: string) => Promise<QuotaCatalogSelection>;
  listQuotaSelections: (req: Request) => Promise<QuotaCatalogSelection[]>;
  resolveCredential: SelectedCredentialResolver;
  readNativeReports?: ReadNativeReports | undefined;
}

const unavailableErrorSchema = z.object({
  code: z.literal(SELECTED_CREDENTIAL_UNAVAILABLE),
});

const giftResetBodySchema = z.object({
  recordId: z.number().int().positive(),
  resetType: z.string().refine((value) => giftResetTypes.includes(value)),
});

export function registerQuotaRoutes(
  app: Application,
  {
    getQuotaProviders,
    resolveQuotaSelection,
    listQuotaSelections,
    resolveCredential,
    readNativeReports,
  }: QuotaRoutesDependencies,
): void {
  if (
    !z.function().safeParse(getQuotaProviders).success
    || !z.function().safeParse(resolveQuotaSelection).success
    || !z.function().safeParse(listQuotaSelections).success
    || !z.function().safeParse(resolveCredential).success
  ) {
    throw new TypeError('Quota routes require selected workspace catalogs and credential resolver');
  }

  app.get('/api/quota/providers', async (req, res) => {
    try {
      const selections = await listQuotaSelections(req);
      const { listConfiguredQuotaProviders } = await getQuotaProviders();
      const providers = await listConfiguredQuotaProviders({ selections });
      const nativeToLogical: Record<string, string> = {};
      for (const selection of selections) {
        if (selection.providerId && selection.quotaProviderId && providers.includes(selection.quotaProviderId)) {
          nativeToLogical[selection.providerId] = selection.quotaProviderId;
        }
      }
      return res.json({ providers, nativeToLogical });
    } catch (error) {
      console.warn('[quota] provider catalog could not be listed:', error instanceof Error ? error.message : error);
      return problem(res, 503, 'SERVICE_UNAVAILABLE', 'Quota provider catalog unavailable');
    }
  });

  app.get('/api/quota/:providerId', async (req, res) => {
    const providerId = req.params.providerId ?? '';
    try {
      const providers = await getQuotaProviders();
      let selection: QuotaCatalogSelection;
      try {
        selection = await resolveQuotaSelection(req, providerId);
      } catch (error) {
        const unconfigured = unavailableErrorSchema.safeParse(error).success
          ? providers.buildUnconfiguredQuotaResult(providerId)
          : null;
        if (unconfigured) return res.json(unconfigured);
        throw error;
      }
      return res.json(await providers.fetchQuotaForProvider(providerId, { ...selection, resolveCredential, readNativeReports }));
    } catch {
      return problem(res, 503, 'SERVICE_UNAVAILABLE', 'Selected quota credential unavailable');
    }
  });

  app.post('/api/quota/:providerId/gift-reset/use', express.json({ limit: '16kb' }), async (req, res) => {
    const providerId = req.params.providerId ?? '';
    if (providerId !== 'zai-coding-plan') return problem(res, 404, 'NOT_FOUND', 'Unsupported quota provider', { details: { reason: 'UNSUPPORTED_PROVIDER' } });
    const parsedBody = giftResetBodySchema.safeParse(req.body);
    if (!parsedBody.success) return problem(res, 400, 'INVALID_REQUEST', 'Invalid gift reset request');
    const { recordId, resetType } = parsedBody.data;
    try {
      const selection = await resolveQuotaSelection(req, providerId);
      const credential = await requireSelectedCredential({ ...selection, purpose: 'quota', resolveCredential });
      await useZaiGiftReset({ recordId, resetType, credential });
      return res.json({ success: true });
    } catch {
      return problem(res, 502, 'OPERATION_FAILED', 'Failed to activate gift reset', { title: 'Host operation failed' });
    }
  });
}
