// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The text mini-tool client (inner#1860): the document's AI commands ask
 * `POST /mini-tools/text` for a result and read it back as a stream.
 *
 * Each run is its own and charged on its own (design §5.1), so no
 * `Idempotency-Key` travels with it: a stream cannot be replayed, and a retry
 * is a new run.
 */

import { captureException } from '@sentry/react';
import { extractElementSchema, type ExtractItem, type SettingKind, type TextToolLanguage, type TextToolRunDetail, type TextToolRunPage, type TextToolTone } from '@breatic/shared';

import { readKeyFailure, type KeyFailure } from '@web/data/api/key-failure';
import { apiGet } from '@web/data/api/request';
import { sseStream } from '@web/data/stream/sse';

/** What every document command sends: its project, the selection and the context around it. */
interface OnSelection {
  readonly project_id: string;
  readonly space_id: string;
  /** The selection, as Markdown. */
  readonly selection: string;
  /** The context the selection sits in, as Markdown. */
  readonly document: string;
}

/** A request the server's contract reads, one shape per tool. */
export type TextToolRequest =
  | (OnSelection & { readonly tool: 'polish' | 'expand' | 'shorten' })
  | (OnSelection & { readonly tool: 'translate'; readonly language: TextToolLanguage })
  | (OnSelection & { readonly tool: 'rewrite'; readonly style: TextToolTone })
  | (OnSelection & { readonly tool: 'custom'; readonly instructions: string })
  | {
    readonly tool: 'extract';
    readonly project_id: string;
    readonly kind: SettingKind;
    /** The whole document as Markdown, its setting cards left out. */
    readonly document: string;
  };

/** One frame of the stream, as the caller hears it. */
export type TextStreamEvent =
  | { readonly type: 'accepted'; readonly runId: string }
  | { readonly type: 'text_delta'; readonly text: string }
  | { readonly type: 'item'; readonly item: ExtractItem; readonly section: number }
  | { readonly type: 'done' | 'aborted' }
  | { readonly type: 'error'; readonly message: string; readonly keyFailure?: KeyFailure };

/** The budgets the browser windows a request to, and the pace it shows the answer at. */
export interface TextToolsConfig {
  readonly selectionMaxChars: number;
  readonly contextMaxChars: number;
  /** How fast the dialog shows the answer, in characters per second. */
  readonly revealCharsPerSecond: number;
}

/** The stream's lifecycle callbacks. */
interface StreamHandlers {
  /** Each frame, parsed. */
  onEvent: (event: TextStreamEvent) => void;
  /** A refusal, a drop, or a stream that closed with no end event. */
  onError?: (err: unknown) => void;
  /** Aborts the request, and the model call behind it. */
  signal?: AbortSignal;
}

/**
 * Reads one frame.
 * @param data - Its `data:` payload, JSON.
 * @param event - Its event name.
 * @param kind - The kind an extract request asks for, whose schema an `item` frame is read with; null for the other tools.
 * @returns The event, or null for a frame this client does not know.
 */
function parseFrame(data: string, event: string, kind: SettingKind | null): TextStreamEvent | null {
  let payload: Record<string, unknown>;
  try {
    payload = JSON.parse(data) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (event === 'text_delta') return typeof payload['text'] === 'string' ? { type: 'text_delta', text: payload['text'] } : null;
  if (event === 'item' && kind !== null) {
    const parsed = extractElementSchema(kind).safeParse(payload['item']);
    // The extract call the item came from (design 17.6); 0 for a frame that names none.
    const section = typeof payload['section'] === 'number' && Number.isInteger(payload['section']) ? payload['section'] : 0;
    if (parsed.success) return { type: 'item', item: parsed.data as ExtractItem, section };
    // The server checked the same schema, so this is a release mismatch; the one item is left out.
    captureException(parsed.error, { tags: { area: 'document_extract_item' } });
    return null;
  }
  if (event === 'accepted') return typeof payload['runId'] === 'string' ? { type: 'accepted', runId: payload['runId'] } : null;
  if (event === 'done') return { type: 'done' };
  if (event === 'aborted') return { type: 'aborted' };
  if (event === 'error') {
    const keyFailure = readKeyFailure(payload);
    return { type: 'error', message: typeof payload['message'] === 'string' ? payload['message'] : '', ...(keyFailure === undefined ? {} : { keyFailure }) };
  }
  return null;
}

export const textToolsApi = {
  /**
   * Streams a text tool's result.
   * @param body - The request, as the server's contract reads it.
   * @param handlers - The stream's callbacks and abort signal.
   * @returns When the stream closes, fails or is aborted.
   */
  stream(body: TextToolRequest, handlers: StreamHandlers): Promise<void> {
    const { onEvent, onError, signal } = handlers;
    let ended = false;
    return sseStream<TextStreamEvent>({
      url: '/mini-tools/text',
      body,
      parseEvent: (data, event) => parseFrame(data, event, body.tool === 'extract' ? body.kind : null),
      onEvent: (event) => {
        if (event.type === 'done' || event.type === 'aborted' || event.type === 'error') ended = true;
        onEvent(event);
      },
      // A stream that closes with neither `done` nor `error` did not finish,
      // whatever the transport says (design §6.2, E14).
      onClose: () => {
        if (!ended && signal?.aborted !== true) onError?.(new Error('the text tool stream closed before it ended'));
      },
      onError,
      signal,
    });
  },

  /**
   * The budgets from `GET /mini-tools/text/config`.
   * @returns The longest selection and context a request may carry, and the reveal speed.
   */
  config(): Promise<TextToolsConfig> {
    return apiGet<TextToolsConfig>('/mini-tools/text/config');
  },

  /**
   * Read the current person's bounded Project records, without result content.
   * @param projectId - The currently viewed Project.
   * @param spaceId - The optional current Document scope.
   * @param cursor - The last page's opaque full-precision cursor.
   * @returns The next page.
   * @throws {Error} When the request fails.
   */
  listRuns(projectId: string, spaceId?: string, cursor?: string): Promise<TextToolRunPage> {
    return apiGet<TextToolRunPage>('/mini-tools/text/runs', { params: { project_id: projectId, ...(spaceId === undefined ? {} : { space_id: spaceId }), ...(cursor === undefined ? {} : { cursor }) } });
  },

  /**
   * Read one private saved result using current identity and Project permission.
   * @param projectId - The currently viewed Project.
   * @param runId - The person's record.
   * @returns Its durable result.
   * @throws {Error} When the request fails.
   */
  getRun(projectId: string, runId: string): Promise<TextToolRunDetail> {
    return apiGet<TextToolRunDetail>(`/mini-tools/text/runs/${encodeURIComponent(runId)}`, { params: { project_id: projectId } });
  },
};
