import express from 'express';

import type { Application } from '../shared/http-contracts.js';
import { operationFailedProblem, problem } from '../shared/http-problem.js';
import { hasErrorCode, isRecord, isString } from '../shared/guards.js';
import { redactGitText } from '../git/redaction.js';
import { listInstalledGuests } from './catalog.js';
import type { InstalledGuest } from './catalog.js';
import { guestMarks, mayGuestShowMarks } from './marks.js';
import { isMentionGuest, resolveGuestMention, searchGuestMentions } from './mentions.js';

const json16 = express.json({ limit: '16kb' });

export type GuestMentionRoutesOptions = {
  persistPath: string;
  loadGuest: (id: string | undefined) => Promise<InstalledGuest | null>;
  marks?: typeof guestMarks;
};

export const registerGuestMentionRoutes = (app: Application, { persistPath, loadGuest, marks = guestMarks }: GuestMentionRoutesOptions) => {
  app.post('/api/guests/mentions/search', json16, async (req, res) => {
    const body = isRecord(req.body) ? req.body : {};
    const query = isString(body.query) ? body.query.slice(0, 200) : '';
    const directory = isString(body.directory) && body.directory ? body.directory : null;
    try {
      const guests = await listInstalledGuests({ persistPath });
      const abort = new AbortController();
      res.on('close', () => { if (!res.writableEnded) abort.abort(); });
      const groups = await searchGuestMentions({ guests, query, directory, persistPath, signal: abort.signal });
      if (!abort.signal.aborted) res.json({ groups });
    } catch (error) {
      console.error('Failed to search extension mentions:', redactGitText(error));
      operationFailedProblem(res, 'Failed to search extension mentions');
    }
  });

  app.get(/^\/api\/guests\/marks$/, async (_req, res) => {
    try {
      const guests = await listInstalledGuests({ persistPath });
      res.json({
        marks: guests.filter(mayGuestShowMarks).flatMap((guest) => marks.list(guest.id).map(({ target, mark }) => ({ guestId: guest.id, target, mark }))),
      });
    } catch (error) {
      console.error('Failed to list extension marks:', redactGitText(error));
      operationFailedProblem(res, 'Failed to list extension marks');
    }
  });

  app.post('/api/guests/:id/mentions/resolve', json16, async (req, res) => {
    const body = isRecord(req.body) ? req.body : {};
    const id = isString(body.id) ? body.id : '';
    if (!id) return problem(res, 400, 'INVALID_REQUEST', 'The mention resolve request is invalid.', { details: { reason: 'BAD_REQUEST' } });
    try {
      const guest = await loadGuest(req.params.id);
      if (!guest?.mentions || !isMentionGuest(guest)) return problem(res, 404, 'NOT_FOUND', 'The extension is not installed or does not resolve mentions.', { details: { reason: 'NOT_FOUND' } });
      const service = guest.service;
      if (!service) throw new TypeError("Cannot read properties of undefined (reading 'keepRunning')");
      res.json({ text: await resolveGuestMention({ guest: { ...guest, service }, id, persistPath }) });
    } catch (error) {
      console.warn(`[mentions] ${req.params.id}: reading a picked row failed (${(hasErrorCode(error) ? error.code : undefined) ?? 'error'})`);
      problem(res, 502, 'OPERATION_FAILED', 'The mention could not be resolved.', { title: 'Host operation failed', details: { reason: 'MENTION_FAILED' } });
    }
  });
};
