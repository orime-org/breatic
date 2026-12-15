// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { videoPresentationIngestRequestSchema } from '@breatic/shared';
import { fromOurBackend } from '@ingest/backend-secret.js';
import { stubNamed } from '@ingest/durable-stub.js';
import { noteFailure } from '@ingest/error-monitoring.js';
import type { MediaEnv } from '@ingest/media-read.js';
import { PlatformBusyError, type ObjectStore } from '@ingest/platform/types.js';
import { presentationSnapshot, type PresentationView, type VideoPresentationAdmission } from '@ingest/video-presentation-store.js';

/** Backend-only metadata entry uses the existing canonical-key container binding. */
export interface VideoPresentationEnv extends MediaEnv { INGEST_SHARED_SECRET: string }

/**
 * Read, admit and advance staged presentation work for a server-resolved canonical source: one DO RPC per action.
 * @param request - Backend request carrying the shared secret.
 * @param env - Existing storage and metadata-container bindings.
 * @param store - The platform's object store, where the source is checked to stand.
 * @returns Owned presentation and durable auxiliary-work facts.
 * @throws {PlatformBusyError} When the presentation state stayed held past the retries; other faults are reported and returned as a failed boundary.
 */
export async function videoPresentationRoute(request: Request, env: VideoPresentationEnv, store: Pick<ObjectStore, 'head'>): Promise<Response> {
  if (!fromOurBackend(request, env)) return new Response('Unauthorized', { status: 401 });
  const parsed = videoPresentationIngestRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return new Response('Invalid presentation request', { status: 400 });
  const body = parsed.data;
  const { storageKey, sourceFingerprint } = body;
  const answer = (view: Partial<PresentationView>): Response => Response.json(presentationSnapshot(view, storageKey, sourceFingerprint));
  try {
    const instance = stubNamed(env.MEDIA, storageKey);
    switch (body.action) {
      case 'read': return answer(await instance.readPresentation(storageKey, sourceFingerprint));
      case 'accept': {
        const source = await store.head(storageKey);
        if (source === null) return new Response('Source missing', { status: 404 });
        const { action: _action, ...fields } = body;
        const admission: VideoPresentationAdmission = fields;
        return answer(await instance.acceptPresentation(admission));
      }
      case 'prepare': return Response.json(await instance.preparePresentation({ storageKey, sourceFingerprint, jobId: body.jobId }));
      case 'advance_stage': {
        const { action: _action, stage, ...capability } = body;
        return Response.json({ accepted: await instance.advancePresentationStage(capability, stage) });
      }
      case 'report_chunk': {
        const { action: _action, unit, report, ...capability } = body;
        return Response.json({ accepted: await instance.reportPresentationChunk(capability, unit, report) });
      }
      case 'report': {
        const { action: _action, fact, ...capability } = body;
        return answer(await instance.reportPresentationFact(capability, fact));
      }
      case 'fail': {
        const { action: _action, code, ...identity } = body;
        return answer(await instance.failPresentation(identity, code));
      }
      case 'abandon': {
        const { action: _action, ...ref } = body;
        return answer(await instance.abandonPresentation(ref));
      }
      case 'record_chunk_usage': {
        const { action: _action, unit, attempt, usage, ...ref } = body;
        return Response.json({ accepted: await instance.recordPresentationChunkUsage(ref, unit, attempt, usage) });
      }
      case 'ack_usage': {
        const { action: _action, ...identity } = body;
        return answer(await instance.acknowledgePresentationUsage(identity));
      }
    }
  } catch (err) {
    // State held past the retries goes to the front, which answers it 503 (design 4.9).
    if (err instanceof PlatformBusyError) throw err;
    noteFailure('ingest_video_presentation_boundary_failed', { err, action: body.action, storageKey, jobId: 'jobId' in body ? body.jobId : undefined });
    return new Response('Presentation unavailable', { status: 502 });
  }
}
