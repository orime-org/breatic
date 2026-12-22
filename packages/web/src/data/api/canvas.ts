// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import type { RetakeLimits } from '@breatic/shared/mini-tools';
import { CANVAS_PASTE_MAX_ADDRESSES } from '@breatic/shared';
import type { CanvasPasteAnswer, CanvasPasteInput, CanvasRunCreateInput, NodeResultCell, NodeTaskCounts, NodeTaskEntry, TaskCreateInput } from '@breatic/shared';

import { apiDelete, apiGet, apiPost, runOnceRequest } from '@web/data/api/request';
import { bodyOrTransfer } from '@web/data/upload/transfer-body';

export interface CanvasTask {
  id: string;
  projectId: string;
  spaceId: string;
  nodeId: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed';
  createdAt: string;
  finishedAt?: string;
  resultUrl?: string;
  errorMessage?: string;
}

/** Canvas knobs served by `GET /canvas/limits` (config/limits.yaml, #1782). */
export interface CanvasLimits {
  /**
   * Max entries in one node's reference pool — incoming reference edges.
   * Enforced by the frontend at add time (soft cap).
   */
  referencePoolCap: number;
  /**
   * Page size the frontend requests per infinite-scroll page of a node's
   * history (#1619). A soft UI knob — the server default (20) applies before
   * this loads.
   */
  nodeHistoryPageSize: number;
  /**
   * Largest file an Understand run will read, in bytes. The run reads the
   * same figure from the same file, so a press made before this loads is
   * judged there instead of here.
   */
  understandMaxBytes: number;
  /** Largest audio or video source the long-media path will segment, in bytes. */
  understandLongMediaMaxBytes: number;
  /**
   * The longest audio the cut band decodes in the browser to draw a waveform
   * while its peaks file is missing, in seconds (inner#1305 §4.4).
   */
  waveformMaxSeconds: number;
  /** The largest audio file the cut band downloads to decode, in bytes. */
  waveformMaxBytes: number;
  /** How long a video tool panel's priced inputs hold still before it asks for a quote (config `quote_debounce_ms`). */
  quoteDebounceMs?: number;
  /** The erase model input's seconds and grid rate (config `executions.video.erase.model`), or null where none is offered. */
  erase?: CanvasEraseLimits | null;
  /** The expand source and target limits (config `executions.video.expand`), or null where none is offered. */
  expand?: CanvasExpandLimits | null;
  /** The segment retake's span seconds (its model's catalog `duration`) and picture shapes (config `executions.video.retake`), or null where none is offered. */
  retake?: CanvasRetakeLimits | null;
  /** The lip-sync models, tracking range and caps (config `executions.video.lip-sync`), or null where none is offered. */
  lipSync?: CanvasLipSyncLimits | null;
  /** The most outputs one run creates, per configured planned tool (config `executions[tool].max_outputs`). */
  maxOutputs?: Partial<Record<string, number>>;
  /**
   * The most clips one join takes, its source included (inner#1825 §6.3);
   * absent from a server that predates the join, which then leaves the list uncapped here.
   */
  joinMaxClips?: number;
  /** A transparent HDR result's ProRes bits per pixel and the single-video cap (inner#2261); absent from an older server. */
  proresAlpha?: ProresAlphaLimits;
}

/** What a transparent HDR result's length is held to. */
export interface ProresAlphaLimits { bitsPerPixel: number; maxBytes: number }

/** The erase model input's seconds and grid rate (config `executions.video.erase.model`). */
export interface CanvasEraseLimits { minSeconds: number; maxSeconds: number; maxGridFps: number }
/** The segment retake's span seconds and the picture shapes its model takes (inner#2262). */
export type CanvasRetakeLimits = RetakeLimits;
/** The expand source and target limits (config `executions.video.expand`). */
export interface CanvasExpandLimits { maxDurationSeconds: number; maxTargetSide: number }
/**
 * The seconds a model call takes, from its provider binding's rejects (inner#1306 execution design §11.5); `maxSeconds` is
 * null where the binding has no maximum reject.
 */
export interface CanvasSecondsRange { minSeconds: number; maxSeconds: number | null }
/** The lip-sync model with its result range, the tracking model's range and the run caps (inner#2047, inner#2403). */
export interface CanvasLipSyncLimits {
  model: CanvasSecondsRange;
  tracking: CanvasSecondsRange;
  maxPeople: number;
  maxDialogues: number;
}

/**
 * Query options for the canvas limits, read once per page through the same cache as {@link canvasApi.fetchLimits}.
 * @returns The key and fetcher.
 * @throws {never} Never.
 */
export function canvasLimitsQuery(): { queryKey: readonly ['canvas', 'limits']; queryFn: () => Promise<CanvasLimits>; staleTime: number } {
  return { queryKey: ['canvas', 'limits'] as const, queryFn: () => canvasApi.fetchLimits(), staleTime: Infinity };
}

/**
 * One node-history row (#1619) — a past generation (success or failed) or a
 * user upload. `createdAt` is an ISO-8601 string over the wire (JSON has no
 * Date). `metadata` is the free-form jsonb the backend recorded: a generation
 * carries `model` / `cost`, an upload carries `filename`.
 */
export interface NodeHistoryEntry {
  id: string;
  /**
   * Display name of the operator, joined server-side from their personal
   * studio (pointer model — renames propagate). `null` when unresolved
   * (studio deleted); the row then shows the time alone (#1619).
   */
  operatorName: string | null;
  entryType: 'generation' | 'upload' | 'snapshot';
  status: 'success' | 'failed';
  /** The result asset URL; `null` for a failed generation. */
  content: string | null;
  thumbnailUrl: string | null;
  errorMessage: string | null;
  metadata: {
    model?: string;
    /** What the run was charged. A generation has one; an upload does not. */
    credits?: number;
    filename?: string;
    /**
     * Every cell of a run that made several results, on each of its generation rows, or on its one row when one node
     * of a mini-tool takes them all (inner#2467); a restore brings them back (inner#2037).
     */
    results?: NodeResultCell[];
    /** This row's cell in `results`. */
    resultIndex?: number;
    [k: string]: unknown;
  };
  /**
   * The media numbers this content landed on the node with (#2184), under the
   * node's own field names; a restore writes them back. Null when the medium
   * has no such number, and on rows written before they were kept.
   */
  mediaWidth: number | null;
  mediaHeight: number | null;
  duration: number | null;
  mimeType: string | null;
  size: number | null;
  createdAt: string;
}

let limitsCache: CanvasLimits | null = null;

/**
 * Sync accessor for gate callbacks: the cached reference-pool cap, or
 * `null` while the knob has not loaded yet — a soft cap simply does not
 * gate until then (degrade-to-uncapped; no fallback constant that could
 * drift from the yaml value).
 * @returns The cached cap, or null before the first successful fetch.
 */
export function getCachedReferencePoolCap(): number | null {
  return limitsCache ? limitsCache.referencePoolCap : null;
}

/**
 * Sync accessor for the Understand gate: the cached ceiling, or `null` while
 * the knobs have not loaded. A press that reads null goes ahead — the run
 * reads the same ceiling from the same file and refuses there, on the row,
 * which is where a refusal belongs once a node exists to carry it.
 * @returns The cached ceiling in bytes, or null before the first fetch.
 */
export function getCachedUnderstandMaxBytes(): number | null {
  return limitsCache ? limitsCache.understandMaxBytes : null;
}

/**
 * Sync accessor for the long audio/video source ceiling, or `null` before the
 * canvas knobs load.
 * @returns The cached long-media ceiling in bytes, or null before the first fetch.
 */
export function getCachedUnderstandLongMediaMaxBytes(): number | null {
  return limitsCache?.understandLongMediaMaxBytes ?? null;
}

/**
 * Sync accessor for the cut band's waveform ceilings, or `null` while the
 * knobs have not loaded; until they have, the band decodes no audio itself (a
 * peaks file still draws).
 * @returns The ceilings, or null before the first fetch.
 */
export function getCachedWaveformLimits(): WaveformLimits | null {
  return limitsCache
    ? {
      maxSeconds: limitsCache.waveformMaxSeconds,
      maxBytes: limitsCache.waveformMaxBytes,
    }
    : null;
}

/**
 * Sync accessor for a transparent HDR result's size facts, or `null` before the canvas knobs load or from a server that
 * predates them; the server judges the length then.
 * @returns The facts, or null.
 */
export function getCachedProresAlphaLimits(): ProresAlphaLimits | null {
  return limitsCache?.proresAlpha ?? null;
}

/**
 * Sync accessor for the join's clip cap, or `null` before the canvas knobs
 * load; until then the list is not capped here and the server judges it.
 * @returns The most clips one join takes, its source included, or null before the first fetch.
 */
export function getCachedJoinMaxClips(): number | null {
  return limitsCache?.joinMaxClips ?? null;
}

/** The cut band's waveform ceilings. */
export interface WaveformLimits {
  maxSeconds: number;
  maxBytes: number;
}

/**
 * Split a paste into requests that each name at most {@link CANVAS_PASTE_MAX_ADDRESSES} addresses and as many pairs. One
 * node can hold a hundred results (inner#2467), and the server reads the ledger address by address, so a larger request
 * would outlast its timeout. Each history item goes with its address: the server writes only those whose address the
 * request names.
 * @param body - The paste.
 * @returns The requests, the paste itself when it fits in one.
 */
function pasteRequests(body: CanvasPasteInput): CanvasPasteInput[] {
  const most = CANVAS_PASTE_MAX_ADDRESSES;
  if (body.urls.length <= most && body.pairs.length <= most) return [body];
  // A pair names both its addresses, so neither is sent again by itself.
  const paired = new Map(body.pairs.flatMap(({ url, cover }, at) => [url, cover].map((address) => [address, Math.floor(at / most)] as const)));
  const urls = body.urls.filter((url) => !paired.has(url));
  const partOf = new Map([...paired, ...urls.map((url, at) => [url, Math.floor(at / most)] as const)]);
  return Array.from({ length: Math.ceil(Math.max(urls.length, body.pairs.length) / most) }, (_, part) => ({
    project_id: body.project_id,
    urls: urls.slice(part * most, (part + 1) * most),
    pairs: body.pairs.slice(part * most, (part + 1) * most),
    history: body.history.filter((item) => (partOf.get(item.content) ?? 0) === part),
  }));
}

export const canvasApi = {
  /**
   * Fetch the canvas limits knobs, cached for the session (they only
   * change on a config redeploy). A failed fetch is NOT cached — the next
   * call retries.
   * @returns The canvas limits (unwrapped from the `{ data }` envelope).
   * @throws {import('@web/data/api/types').ApiException} On a failed request.
   */
  async fetchLimits(): Promise<CanvasLimits> {
    if (limitsCache) return limitsCache;
    const cfg = await apiGet<CanvasLimits>('/canvas/limits');
    limitsCache = cfg;
    return cfg;
  },

  /**
   * Drop the session cache (tests only).
   */
  resetLimitsCache(): void {
    limitsCache = null;
  },

  /**
   * Enqueue a canvas generation task. The body is the shared
   * `TaskCreateInput` wire contract (snake_case); build it with
   * `buildGenerateTaskPayload` for image-node Generate.
   * @param body - The `POST /canvas/tasks` request body.
   * @param key - The press's `Idempotency-Key`; a re-send with it runs nothing new.
   * @returns The created task (unwrapped from the `{ data }` envelope).
   * @throws {import('@web/data/api/types').ApiException} On 402 / 409 / 503 etc.
   */
  createTask(body: TaskCreateInput, key: string): Promise<CanvasTask> {
    return apiPost<CanvasTask>('/canvas/tasks', body, runOnceRequest(key));
  },
  /**
   * Run every generation of a placed proposal card (inner#2193): the server admits each step with no upstream and
   * runs the rest once the steps they wait on have results.
   * @param body - The `POST /canvas/runs` request body.
   * @param key - The press's `Idempotency-Key`; a re-send with it runs nothing new.
   * @returns Each step's task.
   * @throws {import('@web/data/api/types').ApiException} On 404 / 403 without edit access to the Project, 409 while the
   *   same press is still in flight, 429 from the rate limit; a step refused for credits ends on its node, not as a 402.
   */
  createRun(body: CanvasRunCreateInput, key: string): Promise<{ steps: { node_id: string; task_id: string }[] }> {
    return apiPost<{ steps: { node_id: string; task_id: string }[] }>('/canvas/runs', body, runOnceRequest(key));
  },
  /**
   * Start a run that reads one node's media into a text node the browser has
   * already built (#2175).
   * @param body - The run, in the shape the route validates.
   * @param body.project_id - Owning project.
   * @param body.space_id - The canvas space both nodes live in.
   * @param body.source_type - Which of the three kinds the read node holds.
   * @param body.source_url - The address of what it is showing.
   * @param body.node_ids - The node this run writes to, which already exists.
   * @param body.user_locale - The language the answer is read in.
   * @param body.reader_locale - The same locale under its pre-#1378 name, until inner#2130.
   * @param body.source_mime_type - What the ledger judged the file to be.
   * @param key - The press's `Idempotency-Key`; a re-send with it runs nothing new.
   * @returns The queued task.
   * @throws {import('@web/data/api/types').ApiException} On 402 / 403 / 503.
   */
  understand(body: {
    project_id: string;
    space_id: string;
    source_type: 'image' | 'video' | 'audio';
    source_url: string;
    node_ids: string[];
    user_locale: string;
    reader_locale: string;
    source_mime_type?: string;
  }, key: string): Promise<CanvasTask> {
    return apiPost<CanvasTask>('/canvas/understand', body, runOnceRequest(key));
  },
  /**
   * Start a run that transcribes one node's audio or video into a text node
   * the browser has already built (inner#856).
   * @param body - The run, in the shape the route validates.
   * @param body.project_id - Owning project.
   * @param body.space_id - The canvas space both nodes live in.
   * @param body.source_type - Whether the node holds audio or a video.
   * @param body.source_url - The address of what it is showing.
   * @param body.node_ids - The node this run writes to, which already exists.
   * @param body.user_locale - The user's language, which picks the Chinese script.
   * @param body.reader_locale - The same locale under its pre-#1378 name, until inner#2130.
   * @param body.keep_fillers - Whether filler words stay as spoken.
   * @param body.source_mime_type - What the ledger judged the file to be.
   * @param key - The press's `Idempotency-Key`; a re-send with it runs nothing new.
   * @returns The queued task.
   * @throws {import('@web/data/api/types').ApiException} On 402 / 403 / 503.
   */
  transcribe(body: {
    project_id: string;
    space_id: string;
    source_type: 'video' | 'audio';
    source_url: string;
    node_ids: string[];
    user_locale: string;
    reader_locale: string;
    keep_fillers: boolean;
    source_mime_type?: string;
  }, key: string): Promise<CanvasTask> {
    return apiPost<CanvasTask>('/canvas/transcribe', body, runOnceRequest(key));
  },
  /**
   * Have the server fetch an address into storage for a node (#207).
   *
   * The answer only says the fetch is queued. The node's task row carries how
   * it ends, and on success the server writes the stored address onto the node.
   * @param body - Where the address is and where it lands.
   * @param body.url - The address, https only; or, instead,
   * @param body.template_resource - the path of a file a generation template brings (inner#1345).
   * @param body.project_id - The project the node lives in.
   * @param body.space_id - The space the node lives on.
   * @param body.node_id - The node the result goes to, which already exists.
   * @returns The queued task's id.
   * @throws {import('@web/data/api/types').ApiException} On 400 / 403 / 429 / 507, or 500 when the fetch could not be queued.
   */
  ingestUrl(
    body: ({ url: string } | { template_resource: string }) & {
      project_id: string;
      space_id: string;
      node_id: string;
    },
  ): Promise<{ task_id: string }> {
    return apiPost<{ task_id: string }>('/canvas/ingest-url', body);
  },
  /**
   * Keep a copy of what a text node says right now (#2175).
   *
   * Its words live in the canvas document, where the next edit replaces them
   * and the server never reads them — so the browser is the only writer of
   * this row, and this is its one way in.
   * @param body - The snapshot, in the shape the route validates.
   * @param body.project_id - Owning project.
   * @param body.node_id - The node whose words these are.
   * @param body.text - What it says at this moment.
   * @returns The id of the row that now holds them.
   * @throws {import('@web/data/api/types').ApiException} On 400 / 403 / 404 / 413 / 429 / 502, or when the transfer ticket is refused.
   * @throws {Error} When a text over the request limit could not be moved through storage.
   */
  async snapshotNodeText(body: {
    project_id: string;
    node_id: string;
    text: string;
  }): Promise<{ id: string }> {
    // A long text goes through storage when it is over the request limit (inner#1006).
    return apiPost<{ id: string }>(
      '/canvas/node-history/snapshot',
      await bodyOrTransfer(body.project_id, body),
    );
  },
  /**
   * Register what a paste or duplicate brings into this project's Studio and
   * write each copy's history (inner#1349). A paste naming more addresses than one request takes is sent in several,
   * one after another, so the first refusal ends it.
   * @param body - The project, the addresses the copies name, and their history.
   * @returns Old address → address in this Studio (null for a cover that could not be filed), and what
   *   this Studio's ledger holds for each address it maps to.
   * @throws {import('@web/data/api/types').ApiException} On a refused request (400 / 403 / 404 / 413 / 429 / 502 / 507), or when the transfer ticket is refused.
   * @throws {Error} When a body over the request limit could not be moved through storage.
   */
  async paste(body: CanvasPasteInput): Promise<CanvasPasteAnswer> {
    const answer: CanvasPasteAnswer = { map: {}, media: {} };
    for (const part of pasteRequests(body)) {
      // Long text history goes through storage when it is over the request limit (inner#1006).
      const { map, media } = await apiPost<CanvasPasteAnswer>(
        '/canvas/paste',
        await bodyOrTransfer(part.project_id, part),
      );
      Object.assign(answer.map, map);
      Object.assign(answer.media, media);
    }
    return answer;
  },

  listTasks(projectId: string, params: { page?: number; limit?: number } = {}) {
    return apiGet<{ tasks: CanvasTask[] }>('/canvas/tasks', {
      params: { projectId, ...params },
    });
  },

  /**
   * List a node's content history (generations, uploads, snapshots), newest first,
   * paginated (#1619). The endpoint nests `{ entries, total }` under `data`,
   * so `apiGet` unwraps it in one hop (no bespoke raw read).
   * @param nodeId - Canvas node id (uuid).
   * @param projectId - Project the node belongs to (tenancy check, viewer+).
   * @param opts - Pagination window.
   * @param opts.limit - Page size (from {@link CanvasLimits.nodeHistoryPageSize}).
   * @param opts.offset - Rows to skip.
   * @returns The page of entries plus the total count matching the node.
   * @throws {import('@web/data/api/types').ApiException} On a failed request.
   */
  listNodeHistory(
    nodeId: string,
    projectId: string,
    opts: { limit: number; offset: number },
  ): Promise<{ entries: NodeHistoryEntry[]; total: number }> {
    return apiGet<{ entries: NodeHistoryEntry[]; total: number }>(
      `/canvas/nodes/${nodeId}/history`,
      {
        params: {
          project_id: projectId,
          limit: opts.limit,
          offset: opts.offset,
        },
      },
    );
  },

  /**
   * List the tasks behind a node's task counts (#186).
   *
   * The document carries the numbers; this carries the rows they were counted
   * from, and only when the user opens the list. Each row already holds what
   * that task landed on the node, so "replace" needs no second request.
   *
   * Asking also republishes the node's counts from the rows the server
   * just read (design §4.6.7). The two are not kept in lock step, and this is
   * the way back for a node whose count says something the table no longer
   * holds — which is why the space travels along: the counts are published to
   * a document, and a node with nothing left still sits in one.
   * @param nodeId - Canvas node id (uuid).
   * @param projectId - Project the node belongs to (tenancy check, viewer+).
   * @param spaceId - Space the node lives in.
   * @returns The node's live task rows, newest first.
   * @throws {import('@web/data/api/types').ApiException} On a failed request.
   */
  async listNodeTasks(
    nodeId: string,
    projectId: string,
    spaceId: string,
  ): Promise<NodeTaskEntry[]> {
    const { tasks } = await apiGet<{ tasks: NodeTaskEntry[] }>(
      `/canvas/nodes/${nodeId}/tasks`,
      { params: { project_id: projectId, space_id: spaceId } },
    );
    return tasks;
  },

  /**
   * Cancel a task that waits for a free running slot (inner#1968, design
   * 3.9). A task that has started answers 409 and goes on.
   * @param taskId - The task, or one of its rows in a task list.
   * @returns The node's counts after it, null for a 3D Space's own row.
   * @throws {ApiException} When the request fails, 409 once the task has started.
   */
  cancelTask(taskId: string): Promise<{ cancelled: true; counts: NodeTaskCounts | null }> {
    return apiPost<{ cancelled: true; counts: NodeTaskCounts | null }>(`/canvas/tasks/${taskId}/cancel`, {});
  },

  /**
   * Drop one task record — the same request behind both "finish" and "clear"
   * (#186 §7.4). Which one it was is decided by the state the row is in.
   *
   * The caller's own node rides along so the server can recount even when it
   * cannot find the row: the user is acting on what their screen shows, and
   * "clear this" means clear it.
   * @param taskId - The row the user acted on.
   * @param at - Where the caller is: the project, space and node.
   * @param at.projectId - Owning project.
   * @param at.spaceId - The space the node lives in.
   * @param at.nodeId - The node whose counts get recomputed.
   * @returns Whether a row was removed, plus the node's counts afterwards.
   * @throws {import('@web/data/api/types').ApiException} On 403, or 409 when
   *   the task has not settled yet.
   */
  dismissNodeTask(
    taskId: string,
    at: { projectId: string; spaceId: string; nodeId: string },
  ): Promise<{ removed: boolean; counts: NodeTaskCounts }> {
    return apiDelete<{ removed: boolean; counts: NodeTaskCounts }>(
      `/canvas/node-tasks/${taskId}`,
      {
        params: {
          project_id: at.projectId,
          space_id: at.spaceId,
          node_id: at.nodeId,
        },
      },
    );
  },

  /**
   * Say that an upload's bytes never reached the edge (#237).
   *
   * This is the one failure the server cannot hear about on its own: the
   * finish needs an upload id that only a completed transfer hands back, so it
   * was never asked for. Left unsaid the row runs to its budget and is
   * harvested as expired, which is not what happened.
   *
   * The report is the reason alone. Which project, space and node it belongs
   * to is read off the row by the server, since the task id in the path is
   * something the caller supplied.
   * @param taskId - The row this upload opened.
   * @returns The node's counts after the row settled.
   * @throws {import('@web/data/api/types').ApiException} On 403, 422 for a
   *   body the endpoint does not take, or 404 when the row is gone or is not
   *   an upload.
   */
  async reportNodeTaskFailure(taskId: string): Promise<NodeTaskCounts> {
    const { counts } = await apiPost<{ counts: NodeTaskCounts }>(
      `/canvas/node-tasks/${taskId}/failure`,
      { reason: 'aborted' },
    );
    return counts;
  },
};
