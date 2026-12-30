// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Where a pending block's bytes come from, and how each source ends
 * (inner#1351 + inner#1390 design §5.2, §5.3, §5.4). This is the upload
 * controller's `run`.
 *
 * - A file is uploaded, and an `https:` address is fetched into storage by
 *   the ingest Worker, for the block's `uploadId`: once the server has either,
 *   the server announces the ending and collab writes the block (breatic#1574).
 *   Address requests go one at a time, and one turned away for the rate waits
 *   as long as the server says and is sent again.
 * - A `data:` or `blob:` address is read in the browser and uploaded as a file.
 * - An address under our prefix pasted before the prefix was known keeps its
 *   address.
 * - An address of ours from a canvas node is registered into this project's
 *   Studio, with every other one started in the same task, in one request.
 */

import { formatNameOf, type PastePair } from '@breatic/shared';

import { ApiException } from '@web/data/api/types';
import { UploadFailedError } from '@web/data/upload/media-upload';
import { FILE_FAILURE_REASON } from '@web/data/upload/upload-failure-text';
import { STORAGE_FULL_STATUS } from '@web/data/upload/upload-retry';
import { thisPress } from '@web/data/tier-limit/tier-limit-prompt';
import { uploadRetryCanChange } from '@web/spaces/canvas/upload-failure';
import { routeAddress } from '@web/spaces/document/document-media-address';
import type {
  PendingFailureReason,
  UploadControllerDeps,
  UploadOutcome,
  UploadSource,
} from '@web/spaces/document/document-upload-controller';

/** What the sources need from the network and the clock. */
export interface UploadSourceDeps {
  /** Hands a block's file to the server; rejects with `UploadFailedError`. */
  uploadFile: (file: File, uploadId: string, onProgress: (share: number) => void, press: string) => Promise<void>;
  /** Asks the ingest Worker to fetch an address into a block. */
  ingest: (url: string, uploadId: string, press: string) => Promise<void>;
  /** Registers addresses of ours into this project's Studio (`/canvas/paste`). */
  register: (input: { urls: string[]; pairs: PastePair[] }, press: string) => Promise<Readonly<Record<string, string | null>>>;
  /** Our public prefix, or null when it cannot be read. */
  assetUrlPrefix: () => Promise<string | null>;
  /** Reads a `data:` or `blob:` address. */
  readAddress: (url: string) => Promise<Blob>;
  /** Waits this many milliseconds. */
  sleep: (ms: number) => Promise<void>;
}

/**
 * The bytes an address held, as a file named for its format: the name's
 * extension is what the storage key, and a later save-as, carry.
 * @param blob - The bytes.
 * @returns The file.
 */
function pastedFile(blob: Blob): File {
  const extension = formatNameOf(blob.type)?.toLowerCase();
  return new File([blob], extension === undefined ? 'pasted' : `pasted.${extension}`, { type: blob.type });
}

/** Too Many Requests (RFC 6585 §4). */
const RATE_LIMITED_STATUS = 429;

/** How long to wait on a 429 that named no time; the server always names one. */
const FALLBACK_WAIT_SECONDS = 1;

/** The server has the upload: it announces the ending and collab writes the block. */
const HANDED_OFF: UploadOutcome = { ok: true, handedOff: true };

/**
 * A failure.
 * @param reason - What it says.
 * @param retryable - Whether running it again can help.
 * @returns The outcome.
 */
function fail(reason: PendingFailureReason, retryable: boolean): UploadOutcome {
  return { ok: false, failure: { reason, retryable } };
}

/**
 * An address answered on the spot.
 * @param url - The stored address.
 * @returns The outcome.
 */
function done(url: string): UploadOutcome {
  return { ok: true, result: { url } };
}

/**
 * How a refused request to our server ends, when it is not a 429 to wait out.
 * @param err - What it rejected with.
 * @returns The outcome.
 */
function refusal(err: unknown): UploadOutcome {
  const status = err instanceof ApiException ? err.status : 0;
  if (status === STORAGE_FULL_STATUS) return fail('storageFull', false);
  if (status === RATE_LIMITED_STATUS) return fail('rateLimited', true);
  // Our own request was wrong (400, 403, 404): sending it again is the same.
  if (status >= 400 && status < 500) return fail('failed', false);
  // No answer, or the server broke.
  return fail('failed', true);
}

/**
 * Builds the controller's `run` against these deps.
 * @param deps - The network and the clock.
 * @returns The run function.
 */
export function createUploadSources(deps: UploadSourceDeps): UploadControllerDeps['run'] {
  /** The ingest requests in flight, one after another. */
  let line: Promise<unknown> = Promise.resolve();

  /** Addresses of ours waiting for this task's registration. */
  let batch: { source: Extract<UploadSource, { kind: 'ours' }>; press: string; resolve: (outcome: UploadOutcome) => void }[] = [];

  /**
   * Hands a file to the server.
   * @param file - The file.
   * @param uploadId - The block's upload.
   * @param onProgress - Told the share sent.
   * @param press - The mark of the press that asked for it.
   * @returns How this page's part ended.
   */
  const uploadFile = async (file: File, uploadId: string, onProgress: (share: number) => void, press: string): Promise<UploadOutcome> => {
    try {
      await deps.uploadFile(file, uploadId, onProgress, press);
      return HANDED_OFF;
    } catch (err) {
      const reason = err instanceof UploadFailedError ? err.reason : 'upload';
      return fail(FILE_FAILURE_REASON[reason], uploadRetryCanChange(reason));
    }
  };

  /**
   * Sends one ingest request, waiting out a 429 as often as it comes.
   * @param url - The address.
   * @param uploadId - The block's upload.
   * @param press - The mark of the press that asked for it.
   * @returns Once the server took it.
   */
  const ingest = async (url: string, uploadId: string, press: string): Promise<void> => {
    for (;;) {
      try {
        await deps.ingest(url, uploadId, press);
        return;
      } catch (err) {
        if (!(err instanceof ApiException) || err.status !== RATE_LIMITED_STATUS) throw err;
        await deps.sleep((err.retryAfterSeconds ?? FALLBACK_WAIT_SECONDS) * 1000);
      }
    }
  };

  /**
   * Has the ingest Worker fetch an address.
   * @param url - The address.
   * @param uploadId - The block's upload.
   * @param press - The mark of the press that asked for it.
   * @returns How this page's part ended.
   */
  const fetchAddress = async (url: string, uploadId: string, press: string): Promise<UploadOutcome> => {
    const sent = line.then(() => ingest(url, uploadId, press));
    // The next address goes once this one has been taken, however it ended.
    line = sent.catch(() => undefined);
    try {
      await sent;
    } catch (err) {
      return refusal(err);
    }
    return HANDED_OFF;
  };

  /** Registers this task's addresses of ours in one request. */
  const flush = async (): Promise<void> => {
    const taken = batch;
    batch = [];
    const urls = taken.filter(({ source }) => source.coverUrl === undefined).map(({ source }) => source.url);
    const pairs = taken.flatMap(({ source }) =>
      source.coverUrl === undefined ? [] : [{ url: source.url, cover: source.coverUrl }],
    );
    let map: Readonly<Record<string, string | null>>;
    try {
      map = await deps.register({ urls, pairs }, taken[0]!.press);
    } catch (err) {
      const outcome = refusal(err);
      taken.forEach(({ resolve }) => {
        resolve(outcome);
      });
      return;
    }
    // An address the answer leaves out keeps its own address, as a canvas paste keeps it (inner#2171 design §10).
    taken.forEach(({ source, resolve }) => {
      const copy = map[source.url];
      resolve(done(typeof copy === 'string' ? copy : source.url));
    });
  };

  /**
   * Registers one address of ours with the others of the same task in one paste request.
   * @param source - The address.
   * @param press - The mark of the press that asked for it.
   * @returns How its block ends.
   */
  const registerOurs = (source: Extract<UploadSource, { kind: 'ours' }>, press: string): Promise<UploadOutcome> =>
    new Promise<UploadOutcome>((resolve) => {
      if (batch.length === 0) queueMicrotask(() => void flush());
      batch.push({ source, press, resolve });
    });

  return async (uploadId, source, onProgress) => {
    // Taken before anything waits: a Word file's pictures are read one by one, long after the press.
    const press = thisPress();
    if (source.kind === 'file') return uploadFile(source.file, uploadId, onProgress, press);
    if (source.kind === 'ours') return registerOurs(source, press);
    const prefix = await deps.assetUrlPrefix();
    if (prefix !== null && source.url.startsWith(prefix)) return registerOurs({ kind: 'ours', url: source.url }, press);
    const route = routeAddress(source.url);
    if (route === 'fetch') return fetchAddress(source.url, uploadId, press);
    if (route === 'file') {
      let blob: Blob;
      try {
        blob = await deps.readAddress(source.url);
      } catch {
        // A blob: address revoked by the page it came from reads as nothing again.
        return fail('failed', false);
      }
      return uploadFile(pastedFile(blob), uploadId, onProgress, press);
    }
    return fail('failed', false);
  };
}
