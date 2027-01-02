// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Shared @breatic/core mock for route-level tests.
 *
 * Call `vi.mock("@breatic/core", coreMock)` at the top of any test
 * file that exercises Hono routes. Provides fake db, redis, logger,
 * env, and service stubs. Individual tests can override specific
 * services via the returned mock references.
 *
 * Usage:
 *   import { coreMock, mocks } from "../helpers/mock-core.js";
 *   vi.mock("@breatic/core", coreMock);
 *   // then: mocks.projectService.assertAccess.mockRejectedValue(...)
 */

import { vi } from "vitest";
import type * as CoreModule from "@breatic/core";
import { ceilToCreditCent } from "@breatic/shared";
// The real names, read from the one file that holds them. A relative path
// because this stub must not pull the domain barrel (and the `ai` SDK behind
// it); test code is exempt from the alias rule.
import {
  ASK_USER as REAL_ASK_USER,
  AWAITS_USER as REAL_AWAITS_USER,
  REQUEST_SPACE_CONTENT as REAL_REQUEST_SPACE_CONTENT,
  PROPOSE_CANVAS_ACTION as REAL_PROPOSE_CANVAS_ACTION,
  LIST_GENERATION_MODELS as REAL_LIST_GENERATION_MODELS,
  GET_GENERATION_TEMPLATE as REAL_GET_GENERATION_TEMPLATE,
  PROPOSE_DOCUMENT_EDIT as REAL_PROPOSE_DOCUMENT_EDIT,
  PROPOSE_SCENE_GENERATION as REAL_PROPOSE_SCENE_GENERATION,
  SAVE_IMAGE as REAL_SAVE_IMAGE,
  RECORD_TOOL_NAMES as REAL_RECORD_TOOL_NAMES,
  MEMORY_TOOL_NAMES as REAL_MEMORY_TOOL_NAMES,
  UNDERSTAND_MEDIA as REAL_UNDERSTAND_MEDIA,
  WEB_FETCH as REAL_WEB_FETCH,
  GET_CANVAS_CAPABILITIES as REAL_GET_CANVAS_CAPABILITIES,
  GET_MODEL_USAGE as REAL_GET_MODEL_USAGE,
  GET_PRODUCT_GUIDE as REAL_GET_PRODUCT_GUIDE,
  GET_SKILL as REAL_GET_SKILL,
} from "../../../../domain/src/agent/tools/tool-names.js";
import { STOPPED_BY_USER as REAL_STOPPED_BY_USER } from "../../../../domain/src/agent/tools/failure.js";
// Pure rules about an address a caller hands over, which the routes read off
// the barrel since they moved there (inner#1315); real, so a route checks an
// address the way it does in production.
import {
  extFromUrl as REAL_EXT_FROM_URL,
  labelForUrl as REAL_LABEL_FOR_URL,
  userUrlSchema as REAL_USER_URL_SCHEMA,
  safeExt as REAL_SAFE_EXT,
} from "../../../../domain/src/asset/source-url.js";
// The reading's pinned model, passed through rather than typed out: the
// route names it on the row, on the job and against the charge, and a copy
// here would let all three drift from it while the suite stayed green.
import { UNDERSTAND_PINS as REAL_UNDERSTAND_PINS } from "../../../../domain/src/understand/types.js";
import { shortfallLine as REAL_SHORTFALL_LINE } from "../../../../domain/src/credit/shortfall-line.js";
import { creditsForUsd as REAL_CREDITS_FOR_USD } from "../../../../domain/src/credit/usage-cost.js";
import {
  instructionsText as REAL_INSTRUCTIONS_TEXT,
  instructionsForAgentMemory as REAL_INSTRUCTIONS_FOR_AGENT_MEMORY,
} from "../../../../domain/src/agent/instructions.js";
import { createAgentPicturePreparer as REAL_CREATE_AGENT_PICTURE_PREPARER } from "../../../../domain/src/agent/prepare-agent-pictures.js";
import {
  AGENT_PICTURE_PROJECTION_VERSION as REAL_AGENT_PICTURE_PROJECTION_VERSION,
  AGENT_TOOL_PICTURE_MARKER as REAL_AGENT_TOOL_PICTURE_MARKER,
  agentPictureLabelFor as REAL_AGENT_PICTURE_LABEL_FOR,
  agentPictureOutputOf as REAL_AGENT_PICTURE_OUTPUT_OF,
  expandAgentPictures as REAL_EXPAND_AGENT_PICTURES,
  projectAgentRequest as REAL_PROJECT_AGENT_REQUEST,
} from "../../../../domain/src/agent/project-agent-request.js";
import { pictureMiddleware as REAL_PICTURE_MIDDLEWARE } from "../../../../domain/src/agent/picture-middleware.js";
import { fakeProvider } from "./fake-provider.js";

const mockPipeline = {
  zremrangebyscore: () => mockPipeline,
  zcard: () => mockPipeline,
  zadd: () => mockPipeline,
  expire: () => mockPipeline,
  exec: () => Promise.resolve([[null, 0], [null, 0], [null, 1], [null, 1]]),
};

const mockRedis = {
  ping: () => Promise.resolve("PONG"),
  on: () => mockRedis,
  get: (key: string) => {
    if (key.includes("session:valid-token")) return Promise.resolve("user-1");
    return Promise.resolve(null);
  },
  set: () => Promise.resolve("OK"),
  del: () => Promise.resolve(1),
  sadd: () => Promise.resolve(1),
  smembers: () => Promise.resolve([]),
  incr: () => Promise.resolve(1),
  expire: () => Promise.resolve(1),
  pipeline: () => mockPipeline,
  // `runOnce`'s scripts: the claim (the one that sets with 'PX') answers
  // "nothing here yet", so the route runs; renew and finish answer success.
  eval: (script: string) => Promise.resolve(script.includes("'PX'") ? null : 1),
};

/** Shared `queue.add` mock — reused across all `createQueue()` calls so tests can
 *  assert BullMQ job payloads without needing access to the queue instance. */
export const mockQueueAdd = vi.fn().mockResolvedValue({ id: "job-1" });

/**
 * Tracks `createQueue(name)` calls so tests can assert the queue name —
 * regression guard for a Phase 2 wiring bug where mini-tools.ts created
 * `"mini-tools"` queue but the worker only listens on `"tasks"`. Caught
 * in dev smoke test (PR #16); guarded by tests now.
 */
export const mockCreateQueue = vi.fn();

/** Mock references — tests can override behavior per-test. */
export const mocks = {
  /** The real collector is exercised by PG suites; unit callers observe its inputs. */
  accountActivityRepo: { recordActivity: vi.fn(async () => undefined) },
  /** Transaction identity shared by task/grant/node unit doubles. */
  activityTransaction: { unitActivityTransaction: true },
  /** The later-lookup hand-off; tests read what a turn handed off. */
  handOffLookups: vi.fn(async (..._args: unknown[]) => undefined),
  /**
   * core's real AppError, stashed by coreMock.
   *
   * domainMock is synchronous and importOriginal-free, so it cannot reach
   * the class itself — and the error handler identifies errors by
   * `instanceof`, so a look-alike with the same `.status` comes back a 500.
   */
  appError: Error as unknown as new (status: number, message: string) => Error,
  authService: {
    register: vi.fn(),
    loginEmail: vi.fn(),
    // The session payload is shown with the tier in force; these route tests
    // drive the payload's shape, so the account passes through unchanged.
    withTierInForce: vi.fn(async <T>(user: T) => user),
    loginOrCreateGoogle: vi.fn().mockResolvedValue({
      user: { id: "user-1", email: "u@x.com" },
      token: "sess-token",
    }),
    getUserByToken: vi.fn().mockResolvedValue({ id: "user-1", email: "u@x.com" }),
    // Thin pass-throughs to the user repo (prohibition #1: routes call
    // the service, not the repo). Aliased to the `userRepo` spies below
    // (see the assignment after the `mocks` literal) so a single
    // `mocks.userRepo.getUserById.mockResolvedValue(...)` drives the
    // route path that now goes through `authService.getUserById`.
    getUserById: vi.fn().mockResolvedValue({ id: "user-1", email: "u@x.com" }),
    getUsersByIds: vi.fn().mockResolvedValue([]),
    logout: vi.fn(),
    // Default discriminant matches the post-17B auth.service contract
    // (anti-enumeration "unknown_email" branch returns no userId).
    forgotPassword: vi.fn().mockResolvedValue({ status: "unknown_email" }),
    resetPassword: vi.fn().mockResolvedValue(undefined),
    resetPasswordWithRecoveryCode: vi.fn().mockResolvedValue({
      newRecoveryCode: "AAAA-BBBB-CCCC-DDDD",
      userId: "user-1",
    }),
  },
  projectService: {
    assertAccess: vi.fn().mockResolvedValue(undefined),
    // Default to a generic project so dispatch helpers that await
    // projectService.get(...).catch(() => null) don't blow up on
    // `.catch` of undefined (the vi.fn() default). Tests override
    // per-case when they need a specific project shape.
    get: vi.fn().mockResolvedValue({
      id: "p-1", name: "Test Project", description: null,
      createdByUserId: "u-1", studioId: "studio-1",
    }),
    list: vi.fn(),
    listByStudioSlug: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    duplicate: vi.fn(),
    saveCanvas: vi.fn(),
    archive: vi.fn(),
    restore: vi.fn(),
    assertMayManage: vi.fn().mockResolvedValue(undefined),
  },
  conversationService: {
    assertAccess: vi.fn().mockResolvedValue(undefined),
    list: vi.fn(),
    getWithMessages: vi.fn(),
    deleteConversation: vi.fn(),
    createConversation: vi.fn(),
    update: vi.fn(),
    move: vi.fn(),
    agentStatuses: vi.fn(),
    // Read by the turn for the links web_fetch may read (inner#1664).
    getMessagesForLlm: vi.fn().mockResolvedValue([]),
  },
  conversationRepo: {
    getConversation: vi.fn().mockResolvedValue({ id: "conv-1", lastConsolidatedTurn: 0 }),
    getMessagesForLlm: vi.fn().mockResolvedValue([]),
  },
  /**
   * The one admission of a generation request (inner#2193 design 4.5.1), whose gates, hold, storage check and rows are
   * pinned by its own suite in domain; a route suite drives what it answers.
   */
  admitGenerationRequest: vi.fn(),
  reportRefusal: vi.fn(async (): Promise<unknown[]> => []),
  /** A proposal card's run steps (inner#2193); pinned against Postgres by the canvas-run suite. */
  runStepService: { startRun: vi.fn(), releaseDependentsOf: vi.fn(), takeRunStep: vi.fn(), sweepRunSteps: vi.fn() },
  taskService: {
    create: vi.fn().mockResolvedValue({ id: "task-1", taskType: "image" }),
    setJobId: vi.fn(),
    list: vi.fn(),
    get: vi.fn(),
    markRunning: vi.fn(),
    markFailed: vi.fn(),
    softDelete: vi.fn(),
  },
  // #1675 server execute gate (i2i/edit needs a source image). Default: no
  // violation — existing task-create tests stay green; the #1675 test flips it.
  violatesSourceRequirementForModel: vi.fn().mockReturnValue(false),
  // #1735 server reference-count gate (too many reference images). Default: no
  // violation (null) — existing tests stay green; the #1735 test flips it.
  violatesReferenceCountForModel: vi.fn().mockReturnValue(null),
  // inner#1825 text-length gate: default no violation.
  violatesTextLengthForModel: vi.fn().mockReturnValue(null),
  // breatic#1393 server gate (a style prompt with Mureka composing from a
  // melody). Default: no violation; the breatic#1393 test flips it.
  sendsUntakenPrompt: vi.fn().mockReturnValue(false),
  // #1521 gate (no upstream here takes the run). Default: one does; the #1521 test flips it.
  inputRefusalFor: vi.fn().mockResolvedValue(null),
  nodeHistoryService: {
    listByNode: vi.fn(),
    recordGenerationSuccess: vi.fn(),
    recordGenerationFailure: vi.fn(),
    recordUpload: vi.fn(),
    recordSnapshot: vi.fn(),
  },
  // #186 — the task table behind a node's task counts.
  emitNodeTaskCounts: vi.fn(),
  nodeTaskService: {
    // Shaped like the real one returns. A bare `vi.fn()` hands back
    // `undefined`, and a route that reads the counts off it then throws a
    // TypeError — a failure about the double rather than about the route.
    open: vi.fn().mockResolvedValue({
      id: "node-task-1",
      counts: { running: 1, done: 0, failed: 0, expired: 0 },
    }),
    // Shaped like the real one for the same reason `open` is: a route that
    // reads the counts off a bare `vi.fn()` throws a TypeError, and the
    // failure then reads as a 500 about the route rather than about the
    // double.
    settle: vi.fn().mockResolvedValue({
      applied: true,
      landed: true,
      counts: { running: 0, done: 0, failed: 1, expired: 0 },
    }),
    dismiss: vi.fn(),
    findById: vi.fn().mockResolvedValue(null),
    countsFor: vi.fn().mockResolvedValue({
      running: 0, done: 0, failed: 0, expired: 0,
    }),
    listLive: vi.fn().mockResolvedValue([]),
    harvestAndList: vi.fn().mockResolvedValue({
      tasks: [],
      counts: { running: 0, done: 0, failed: 0, expired: 0 },
    }),
  },
  // Only the claim is doubled. `applyIngestReport` keeps its real
  // implementation (see `serverModulesMock`), because the suites that reach
  // it are about what it does, not about the route in front of it.
  ingestReportService: {
    claimFinalize: vi.fn().mockResolvedValue({ granted: true }),
  },
  attachmentService: {
    listByConversation: vi.fn().mockResolvedValue([]),
    create: vi.fn(),
    softDelete: vi.fn(),
  },
  uploadService: {
    prepare: vi.fn().mockResolvedValue({ upload_id: "u1", upload_url: "http://x/u1", key: "k" }),
    loadTicket: vi.fn(),
    consumeTicket: vi.fn(),
  },
  memoryService: {
    buildContext: vi.fn().mockResolvedValue({ entries: [], migrated: [], olderCount: 0, progress: "" }),
  },
  // User identity read fns. Routes reach these through `authService`
  // (prohibition #1 — routes call services, not repos); the auth service
  // is a thin pass-through to user.repo. We expose the SAME spy refs on
  // both `userRepo` (used by auth.service unit tests that mock the repo
  // directly) and `authService.getUserById` / `getUsersByIds` (used by
  // route tests) so a single `mockResolvedValue` drives both boundaries.
  userRepo: {
    getUserById: vi.fn().mockResolvedValue({ id: "user-1", email: "u@x.com" }),
    getUsersByIds: vi.fn().mockResolvedValue([]),
  },
  textToolService: {
    execute: vi.fn(),
  },
  // The lot engine (#11). Its shape follows the real module: the two reads
  // answer in credits, and a charge reports what it took and what it could
  // not. A route suite that leaves these unmocked reaches the real queries
  // against the empty mock `db` and 500s.
  // Credit holds (inner#1611). Admission passes unless a case says otherwise;
  // a refusal carries the figures the 402 sentence is built from.
  creditHoldService: {
    reserveCredits: vi.fn().mockResolvedValue({ ok: true }),
    releaseHold: vi.fn().mockResolvedValue(undefined),
    getCreditPosition: vi.fn().mockResolvedValue({ spendable: "100.000000", held: "0.000000", available: "100.000000" }),
    // The balance admission over this double's own balance, so a case that sets it still decides the answer; no monthly
    // spend limit is reached (inner#1968 design 3.10), which the integration suites pin.
    judgeBalanceAdmission: vi.fn(async (_projectId: string, _actorUserId: string, required: number) => {
      const spendable = String(await mocks.creditLotService.getSpendableCredits("studio-1"));
      return Number(spendable) >= required ? null : { reason: "no_credits", studioId: "studio-1", spendable };
    }),
  },
  creditLotService: {
    // Read at module evaluation by `routes/schemas.ts`, so a double without it
    // hands zod an undefined pattern: the schema still builds, and the first
    // request carrying the header dies inside the check rather than being
    // refused at the door.
    REFKEY_PATTERN: /^[A-Za-z0-9_:.-]{1,255}$/,
    getSpendableCredits: vi.fn().mockResolvedValue("100.000000"),
    getStudioDebt: vi.fn().mockResolvedValue("0.000000"),
    getOverview: vi.fn().mockResolvedValue({
      assignedCredits: "0.000000",
      unassignedCredits: "0.000000",
      studios: [],
    }),
    getUnassignedCredits: vi.fn().mockResolvedValue("0.000000"),
    getGrantedCredits: vi.fn().mockResolvedValue("0.000000"),
    chargeOnce: vi.fn().mockResolvedValue({
      billed: true,
      charged: "5.000000",
      shortfall: "0.000000",
      studioId: "s0000000-0000-4000-8000-000000000001",
      lotIds: ["l0000000-0000-4000-8000-000000000001"],
    }),
    grantFromPayment: vi.fn(),
    designateLot: vi.fn(),
  },
  taskRepo: {
    getById: vi.fn(),
    markCompletedAndBill: vi.fn(),
  },
  nodeHistoryRepo: {
    listByNode: vi.fn().mockResolvedValue([]),
  },
  // Stream publish (task-events). Shared ref so route tests can drive
  // publish failures (#1580 adversarial: the handling-OPEN is a hard
  // prerequisite of the gen echo chain, not best-effort).
  publishNodeEvent: vi.fn().mockResolvedValue(undefined),
  // The sliding window behind every throttled route. Shared ref so a route
  // test can read which action was counted — a route that carries no
  // throttle counts nothing, and nothing else in a test says so.
  checkRateLimit: vi.fn().mockResolvedValue({ allowed: true }),
  // The R2 storage adapter. Exposed on `mocks` so route tests can configure
  // publicUrl() per-test (e.g. the #1824 cover wire); default unconfigured
  // (resolves undefined) — only happy-path upload tests set it.
  getStorageAdapter: vi.fn(),
  // Upload dedup service (#1609). The real one hits assetService.resolveOwnerStudioId
  // + DB, so override it — route tests that exercise the dedup /uploaded path
  /**
   * The storage gate (#89). Answers with room by default — a route test that
   * did not set it up is not asking about storage, and a gate that refused by
   * default would make every such test fail for a reason it never named.
   */
  assertStorageAllowance: vi.fn(async () => undefined),
  assetUploadService: {
    checkUploadDedup: vi.fn(),
    // Reads the AUTHORITATIVE owner studio off the grant (#1826 §2.2 v15) —
    // /uploaded attributes the asset to it instead of re-deriving one from the
    // client-supplied project_id.
    resolveGrantForReport: vi.fn(),
  },
  // Domain asset registry (@breatic/domain). The /uploaded regular path calls
  // register() to write the studio_assets row; route tests that exercise
  // node-bound fail-closed / canonical-pin (#1826 §0 rule 3 / 铁律 2) set its
  // resolve / reject per-test.
  // Minting a key + its grant row (@breatic/domain, #181). Server and worker
  // both open uploads through it, so it lives with the ledger it writes.
  uploadGrantService: {
    issueUploadGrant: vi.fn(),
  },
  uploadGrantRepo: {
    issueGrant: vi.fn(),
    findGrantByKey: vi.fn().mockResolvedValue(null),
    consumeGrant: vi.fn().mockResolvedValue(true),
    voidGrant: vi.fn().mockResolvedValue(true),
    claimFinalize: vi.fn().mockResolvedValue({ granted: true }),
  },
  assetService: {
    register: vi.fn(),
    // The DEDUP path has no grant to read the owner studio off (nothing was
    // uploaded), so /uploaded derives it from the project — the one place that
    // is still correct, since register is never reached there.
    resolveOwnerStudioId: vi
      .fn()
      .mockResolvedValue("s0000000-0000-4000-8000-000000000001"),
    // What a queued up_ or ft_ instance is handed besides its deadline (inner#2072).
    instanceRunFor: (storageKey: string) => ({
      coverKey: `${storageKey}_cover.png`,
      limits: { uprightJpegQuality: 85, uprightMaxBytes: 1024 },
      retentionMs: 3_600_000,
    }),
  },
  // Application-layer logger. Exposed on `mocks` (rather than inlined in the
  // core mock) so route tests can assert that a best-effort failure the library
  // layer reported as a SENTINEL — it may not log itself (AGENTS.md#library-packages-do-not-log) —
  // actually gets logged here. A swallowed sentinel is a silent failure.
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
  // v10: project-scoped permission lookup. Default = caller is owner
  // on every project. Tests that exercise non-owner / non-member
  // paths override per-test.
  projectAuthService: {
    loadProjectRole: vi.fn().mockResolvedValue("owner"),
  },
  projectMembersService: {
    list: vi.fn().mockResolvedValue([]),
    invite: vi.fn().mockResolvedValue(undefined),
    changeRole: vi.fn().mockResolvedValue(undefined),
    remove: vi.fn().mockResolvedValue(undefined),
    getOwner: vi.fn().mockResolvedValue(null),
  },
  projectMembersRepo: {
    getOwner: vi.fn().mockResolvedValue("u-owner"),
    getRole: vi.fn().mockResolvedValue("viewer"),
    listByProjectId: vi.fn().mockResolvedValue([]),
    updateRole: vi.fn().mockResolvedValue(true),
    upsertMember: vi.fn().mockResolvedValue(undefined),
    softDelete: vi.fn().mockResolvedValue(true),
  },
  notificationService: {
    getById: vi.fn().mockResolvedValue(null),
    listUnread: vi.fn().mockResolvedValue([]),
    listAll: vi.fn().mockResolvedValue([]),
    countUnread: vi.fn().mockResolvedValue(0),
    markRead: vi.fn().mockResolvedValue(undefined),
    markAllRead: vi.fn().mockResolvedValue(0),
    createRoleUpgradeRequest: vi.fn().mockResolvedValue({
      id: "n-1", userId: "u-owner",
      type: "access.role_upgrade_request",
      payload: {}, projectId: "p-1",
      readAt: null, deletedAt: null,
      createdAt: new Date(), updatedAt: new Date(),
    }),
    createRoleUpgradeApproved: vi.fn().mockResolvedValue({}),
    createRoleUpgradeRejected: vi.fn().mockResolvedValue({}),
  },
  notificationRepo: {
    findById: vi.fn().mockResolvedValue(null),
    create: vi.fn(),
    listUnreadByUser: vi.fn().mockResolvedValue([]),
    listAllByUser: vi.fn().mockResolvedValue([]),
    countUnread: vi.fn().mockResolvedValue(0),
    markRead: vi.fn().mockResolvedValue(false),
    markAllRead: vi.fn().mockResolvedValue(0),
  },
  roleUpgradeRequestService: {
    request: vi.fn().mockResolvedValue({
      id: "n-1", userId: "u-owner",
      type: "access.role_upgrade_request",
      payload: {}, projectId: "p-1",
      readAt: null, deletedAt: null,
      createdAt: new Date(), updatedAt: new Date(),
    }),
    approve: vi.fn().mockResolvedValue(undefined),
    reject: vi.fn().mockResolvedValue(undefined),
  },
  // sendMail spy lives in `mocks` so tests can mockRejectedValueOnce
  // to verify dispatch try/catch graceful degradation, and assert
  // call args via expect(mocks.sendMail).toHaveBeenCalledWith(...).
  sendMail: vi.fn().mockResolvedValue({
    status: "skipped",
    reason: "backend_disabled",
  }),
  studioService: {
    createPersonalStudio: vi.fn().mockResolvedValue({
      id: "studio-1",
      createdByUserId: "user-1",
      slug: "personal-studio",
      type: "personal",
      name: "personal-studio",
    }),
    getPersonalStudio: vi.fn().mockResolvedValue({
      id: "studio-1",
      createdByUserId: "user-1",
      slug: "personal-studio",
      type: "personal",
      name: "Personal Studio",
    }),
    getPersonalStudioIdentitiesByUserIds: vi.fn().mockResolvedValue(new Map()),
  },
};

// Alias the auth service's user-read pass-throughs to the userRepo spies
// so route tests (which mock at the service boundary) and auth.service
// unit tests (which mock the repo directly) share a single control point.
mocks.authService.getUserById = mocks.userRepo.getUserById;
mocks.authService.getUsersByIds = mocks.userRepo.getUsersByIds;
// Notification read-by-id pass-through shares the repo spy for the same
// reason (the decision route now calls notificationService.getById).
mocks.notificationService.getById = mocks.notificationRepo.findById;

/** The one frontend origin the mocked `env` allows. */
const MOCK_FRONTEND_ORIGIN = "http://localhost:8000";

/** What `coreMock` built, once a suite's `@breatic/core` factory ran; the domain doubles below write through it. */
let mockedCore: Record<string, unknown> | undefined;

export const coreMock = async (importOriginal: () => Promise<Record<string, unknown>>) => {
  const actual = await importOriginal();
  return (mockedCore = {
    ...actual,
    // Infra
    rawPg: Object.assign(
      (_s: TemplateStringsArray) => Promise.resolve([]),
      { end: () => Promise.resolve() },
    ),
    db: { transaction: vi.fn(async (callback: (tx: typeof mocks.activityTransaction) => Promise<unknown>) => callback(mocks.activityTransaction)) },
    accountActivityRepo: mocks.accountActivityRepo,
    closeDb: () => Promise.resolve(),
    getRedis: () => mockRedis,
    // The stream client is only ever handed to an emitter, which these
    // suites mock. Real one needs an initialised core.
    getStreamRedis: () => mockRedis,
    closeRedis: () => Promise.resolve(),
    runMigrations: vi.fn(),
    createQueue: (name: string) => {
      mockCreateQueue(name);
      return { add: mockQueueAdd };
    },
    closeQueues: vi.fn(),
    defaultJobOpts: () => ({}),
    checkRateLimit: mocks.checkRateLimit,
    publishNodeEvent: mocks.publishNodeEvent,
    getStorageAdapter: mocks.getStorageAdapter,
    // The mailer lives in core again (#40): collab needs to alert ops on a
    // failed store, and the package-ownership rule sends anything two
    // backends share to core. Route tests keep asserting through
    // `mocks.sendMail`, so it has to be overridden here rather than left
    // to the real implementation that `...actual` would supply.
    sendMail: mocks.sendMail,
    setSession: vi.fn(),
    getSession: vi.fn(),
    // Unit route fixtures share one admitted identity; real PG suites verify
    // its account version, actor lock and consumer registry independently.
    readSessionIdentity: vi.fn(async () => ({ userId: "user-1", accessVersion: 0 })),
    registerAccountConsumer: vi.fn(async () => ({ isActive: () => true, release: async () => {} })),
    generationAdmissionRepo: { assertOpen: vi.fn(async () => {}), assertOpenNow: vi.fn(async () => {}), readPause: vi.fn(async () => null) },
    withActorAdmission: vi.fn(async <T>(userId: string, callback: (tx: typeof mocks.activityTransaction, identity: { userId: string; accessVersion: number }) => Promise<T>, expectedVersion = 0): Promise<T> => callback(mocks.activityTransaction, { userId, accessVersion: expectedVersion })),
    // Fixtures across this suite build cookie headers with the bare name;
    // the per-deployment suffix is covered by session-store's own test.
    sessionCookieName: () => "breatic_session",
    hostOnlySessionCookieName: () => "breatic_session",
    cookieDomainHost: () => "",
    // Config
    env: { ENV: "dev", PORT: 3000, CREDIT_MULTIPLIER: 2.5, BRAVE_SEARCH_API_KEY: "test-search-key", ALLOWED_ORIGINS: MOCK_FRONTEND_ORIGIN, COOKIE_DOMAIN: "", GOOGLE_CLIENT_ID: "test-client.apps.googleusercontent.com", PAYMENT_ENABLED: true, CHARGING_ENABLED: true, SELLING: true, EMAIL_BACKEND: "disabled", INGEST_SHARED_SECRET: "test-ingest-secret", INGEST_BASE_URL: "https://ingest.test.example" },
    // The real repository root, so a config loader the app runs on every
    // request (the request body limit reads config/limits.yaml) finds the
    // shipped yaml instead of ENOENT. Suites that need other values mock the
    // accessor, as setup.ts and canvas-limits.test.ts do.
    MONOREPO_ROOT: actual.MONOREPO_ROOT,
    // The real config underneath, so every field the code reads exists; only
    // the values these suites depend on are set here.
    getAgentConfig: () => ({ ...(actual.getAgentConfig as () => Record<string, unknown>)(), default_model: "test", main_model_sees_pictures: "no", max_tool_iterations: 5, memory_index_max_entries: 10, memory_progress_max_chars: 410, max_output_tokens: 16384, memory_keep_tokens: 500000, user_message_max_chars: 15000, user_message_max_references: 100, attachment_max_chars: 200000, attachment_max_items: 10, conversation_page_size: 30, image_search_timeout_ms: 10000 }),
    // Values intentionally differ from config/storage.yaml so route tests
    // prove the endpoint reads config instead of hardcoding. The removed
    // status interval stays in the stub so a route still sending it shows
    // (#1580 L-02).
    getStorageConfig: () => ({
      upload: { max_upload_bytes: 1024, client_max_attempts: 2, client_retry_base_delay_ms: 250, upload_idle_timeout_seconds: 45, upload_status_poll_seconds: 7 },
      download: { archive_part_bytes: 4096 },
    }),
    // Logger
    logger: { ...mocks.logger, child: () => mocks.logger },
    // Infra-adjacent services that STAY in @breatic/core.
    uploadService: mocks.uploadService,
    // Shared authentication kernel (project_members repo + loadProjectRole
    // primitive — collab + server share these). AIGC business (credit /
    // task / node-history / agent / model-catalog) moved to
    // @breatic/domain (PR4) — see domainMock below.
    projectMembersRepo: mocks.projectMembersRepo,
    projectAuthService: mocks.projectAuthService,
    runWithContext: vi.fn((_ctx: unknown, fn: () => unknown) => fn()),
    // Errors (keep actual error classes)
    AppError: (mocks.appError = actual.AppError as typeof mocks.appError),
    NotFoundError: actual.NotFoundError,
    ForbiddenError: actual.ForbiddenError,
    ConflictError: actual.ConflictError,
    ValidationError: actual.ValidationError,
    // Core's own copy reads core's unmocked `env`; its rule is tested in core.
    frontendOrigin: () => MOCK_FRONTEND_ORIGIN,
    frontendOriginFor: async () => MOCK_FRONTEND_ORIGIN,
    isTrustedFrontendOrigin: async (origin: string) => origin === MOCK_FRONTEND_ORIGIN,
    UnauthorizedError: actual.UnauthorizedError,
  });
};

/**
 * Mock for `@breatic/domain` — the AIGC business kernel (credit / task /
 * node-history / agent / model-catalog) extracted from
 * @breatic/core in PR4. Route tests that reach these pair it with
 * coreMock + serverModulesMock:
 *
 *   vi.mock("@breatic/core", coreMock);
 *   vi.mock("@breatic/domain", domainMock);
 *   vi.mock("@server/modules", serverModulesMock);
 *
 * Explicit (no importOriginal) so loading it never pulls the real agent
 * llm and the `ai` SDK behind it. Per-test overrides go through the
 * shared `mocks` refs (creditLotService / taskService / ...).
 */
/**
 * A usage recorder for turns built on `domainMock` (#296): it writes nothing
 * and counts a credit per token a model call reports, so a turn that spent
 * something settles to a positive amount and one that spent nothing to zero.
 * What a call really costs is provider's to say and is tested there.
 * @returns A recorder with the real interface.
 */
function usageRecorderDouble(options: {
  operationKey: string;
  feature: string;
  actorUserId: string;
  projectId: string | null;
}): {
  operation: { operationKey: string; feature: string; actorUserId: string; projectId: string | null };
  recordModelCall: (call: { cost: { tokens?: { input: number; output: number } } }) => void;
  recordServiceCall: () => void;
  recordLookedUpCall: () => void;
  awaitingLookup: () => readonly unknown[];
  settle: () => Promise<number>;
  settleForCharge: () => Promise<{ credits: number; writeFailures: unknown[] }>;
} {
  let credits = 0;
  const { operationKey, feature, actorUserId, projectId } = options;
  return {
    operation: { operationKey, feature, actorUserId, projectId },
    recordModelCall: (call) => {
      credits += (call.cost.tokens?.input ?? 0) + (call.cost.tokens?.output ?? 0);
    },
    recordServiceCall: () => {},
    recordLookedUpCall: () => {},
    awaitingLookup: () => [],
    settle: async () => credits,
    settleForCharge: async () => ({ credits, writeFailures: [] }),
  };
}

/** Which keys a call runs on (inner#1953): the deployment's, unless a suite says otherwise. */
const DEPLOYMENT_KEYS = async (): Promise<Record<string, unknown>> => ({ keys: { owner: "deployment", keyOf: () => undefined }, route: { mode: "default" }, keyId: null });

/** The running-slot double every route suite shares: a pending task's writes run as asked. */
const RUNNING_SLOT = { withPendingTask: vi.fn(async <T>(_taskId: string, callback: () => Promise<T>): Promise<T | null> => callback()) };

/**
 * Doubles of the domain modules a route reaches for a run's task row, node rows and queue (inner#2193 design 4.5.1),
 * written through this file's shared doubles so the suites keep observing `mocks.taskService`, `mocks.nodeTaskService`,
 * `mocks.creditHoldService` and `mockQueueAdd`. Their own rules are pinned by domain's suites; domain source cannot be
 * loaded here, because its own `@breatic/core` import does not reach `coreMock`. The key and refusal helpers that only
 * read are loaded from source over doubled collaborators.
 * @returns Their exports.
 */
async function domainWithDoubles(): Promise<Record<string, unknown>> {
  vi.doMock("@domain/credit/creditHold.service.js", () => mocks.creditHoldService);
  vi.doMock("@domain/provider/provider-keys.js", () => ({ resolveKeys: DEPLOYMENT_KEYS, runCallsLlm: () => false }));
  /**
   * The core the suite mocked, read when called: an import of `@breatic/core` from inside a mock factory reaches the
   * unmocked module.
   * @returns Its doubles.
   * @throws {Error} When the suite did not mock core with `coreMock`.
   */
  const core = async (): Promise<typeof CoreModule> => {
    if (mockedCore === undefined) throw new Error("domainMock's run doubles need coreMock");
    return mockedCore as unknown as typeof CoreModule;
  };
  const { RowOpenFailed } = await import("../../../../domain/src/task/generation-rows.js");
  /**
   * Publish a node's counts through the shared emitter double, keeping a failure.
   * @param docName - The canvas document.
   * @param nodeId - The node.
   * @param counts - Its counts.
   * @param failures - Where a failure goes.
   */
  const publish = async (docName: string, nodeId: string, counts: unknown, failures: unknown[]): Promise<void> => {
    try {
      await mocks.emitNodeTaskCounts(mockRedis, docName, nodeId, counts, undefined);
    } catch (err) {
      failures.push(err);
    }
  };
  return {
    // The hold every run takes, over the shared `reserveCredits` double so a suite's hold figures still decide it, and
    // the real cause a refusal is told as (it reads no config).
    runHoldService: {
      holdRefusalCause: (await import("../../../../domain/src/credit/run-hold.service.js")).holdRefusalCause,
      holdRun: async (request: { projectId: string; userId: string; referenceId: string; required: number }, outer?: unknown): Promise<void> => {
        const { env, getNodeTaskConfig, HoldRefused, SpendCapReachedError } = await core();
        if (!env.CHARGING_ENABLED) return;
        const amount = ceilToCreditCent(request.required);
        const outcome = await mocks.creditHoldService.reserveCredits({
          projectId: request.projectId, actorUserId: request.userId, referenceId: request.referenceId, amount, ttlMs: getNodeTaskConfig().default_budget_ms,
        }, outer) as { ok: boolean; cap?: unknown; studioId: string; spendable: string; held: string; available: string };
        if (outcome.ok) return;
        if (outcome.cap !== undefined) throw new SpendCapReachedError(outcome.cap as never);
        throw new HoldRefused(request.userId, amount, outcome as never);
      },
    },
    ...(await import("../../../../domain/src/provider/media-run-keys.js")),
    ...(await import("../../../../domain/src/model-catalog/run-refusals.js")),
    ...(await import("../../../../domain/src/log-line.js")),
    RowOpenFailed,
    tasksQueue: () => {
      mockCreateQueue("tasks");
      return { add: mockQueueAdd };
    },
    admitGeneration: async (...args: unknown[]) => {
      const [userId, projectId, spaceId, taskType, mode, params, model, source, id, keys, accessVersion = 0] = args as [string, string | undefined, ...unknown[]];
      const { withActorAdmission, accountActivityRepo } = await core();
      return withActorAdmission(userId, async (tx, identity) => {
        const task = await mocks.taskService.create(userId, projectId, spaceId, taskType, mode, params, model, source, id, tx, keys, identity.accessVersion);
        await accountActivityRepo.recordActivity({ userId, projectId: projectId ?? null, kind: "generation_started" }, tx);
        return task;
      }, accessVersion as number);
    },
    openGenerationRows: async (opts: { projectId: string; spaceId: string; nodeIds: string[]; startedByUserId: string; taskId: string; action: string; label: string }) => {
      const docName = `project-${opts.projectId}/canvas-${opts.spaceId}`;
      type Opened = Array<{ nodeId: string; rowId: string; counts: unknown }>;
      const budgetMs = (await core()).getNodeTaskConfig().default_budget_ms;
      const opened = (await RUNNING_SLOT.withPendingTask(opts.taskId, async () => {
        const rows: Opened = [];
        for (const nodeId of opts.nodeIds) {
          try {
            const row = await mocks.nodeTaskService.open({
              projectId: opts.projectId, spaceId: opts.spaceId, nodeId, kind: "generation", action: opts.action,
              startedByUserId: opts.startedByUserId, budgetMs, label: opts.label, taskId: opts.taskId,
            }) as { id: string; counts: unknown };
            rows.push({ nodeId, rowId: row.id, counts: row.counts });
          } catch (err) {
            throw new RowOpenFailed(nodeId, err);
          }
        }
        return rows;
      })) as Opened | null;
      const publishFailures: unknown[] = [];
      for (const row of opened ?? []) await publish(docName, row.nodeId, row.counts, publishFailures);
      return { rows: (opened ?? []).map(({ nodeId, rowId }) => ({ nodeId, rowId })), publishFailures };
    },
    failOpenedRows: async (projectId: string, spaceId: string, rows: Array<{ nodeId: string; rowId: string }>, reason: string) => {
      const failures: unknown[] = [];
      for (const row of rows) {
        const settled = await mocks.nodeTaskService.settle({ taskId: row.rowId, outcome: "failed", errorMessage: reason }) as { counts: unknown };
        await publish(`project-${projectId}/canvas-${spaceId}`, row.nodeId, settled.counts, failures);
      }
      return failures;
    },
    recordJobId: async (taskId: string, jobId: string | undefined, event: string): Promise<unknown[]> => {
      try {
        await mocks.taskService.setJobId(taskId, jobId ?? "");
        return [];
      } catch (err) {
        return [{ level: "error", event, fields: { err } }];
      }
    },
    settleUnqueuedRun: async (taskId: string, reason: string, settleRows: () => Promise<void>) => {
      const failures: unknown[] = [];
      for (const settle of [() => mocks.creditHoldService.releaseHold(taskId), () => mocks.taskService.markFailed(taskId, reason), settleRows]) {
        try {
          await settle();
        } catch (err) {
          failures.push(err);
        }
      }
      return failures;
    },
  };
}

export const domainMock = async () => ({
  ...(await domainWithDoubles()),
  admitGenerationRequest: mocks.admitGenerationRequest,
  reportRefusal: mocks.reportRefusal,
  runStepService: mocks.runStepService,
  // The real entry schemas and MemoryRefused. Loaded here: that file imports
  // @breatic/core, whose mock factory lives in this file, so a top-level
  // import waits on itself and the suite hangs.
  ...(await import("../../../../domain/src/agent/memory-entries.js")),
  // The real grading of a failed model call, so a turn logs it at the level it would (inner#2417).
  ...(await import("../../../../domain/src/provider/grade-failure.js")),
  // The real texts a charge is written with.
  ...(await import("../../../../domain/src/credit/charge-activity.js")),
  createUsageRecorder: vi.fn(usageRecorderDouble),
  handOffLookups: mocks.handOffLookups,
  // The real watch, priced on the provider the turn hands it; its hand-off runs only when a call left a lookup.
  watchModelCalls: (await import("../../../../domain/src/credit/model-call-watch.js")).watchModelCalls,
  // Which keys a call runs on (inner#1953): the deployment's, unless a suite says otherwise.
  // Plain functions, so a suite's `vi.resetAllMocks` leaves them answering.
  resolveKeys: DEPLOYMENT_KEYS,
  keysById: async () => null,
  // The real key helpers a run's admission reads (moved to domain, inner#2048 §12.4); they import types only.
  ...(await import("../../../../domain/src/provider/run-keys.js")),
  runCallsLlm: () => false,
  // The same shape as the real one: every tool in the set gets the recorder.
  usageContextFor: (tools: Record<string, unknown>, usage: unknown) =>
    Object.fromEntries(Object.keys(tools).map((name) => [name, { usage }])),
  SMALLEST_CREDIT: 0.000001,
  UPLOAD_FINISH_QUEUE: "upload-finish",
  uploadStatusService: { statusOf: vi.fn().mockResolvedValue([]) },
  uploadDeadlineByKey: vi.fn().mockResolvedValue(Date.now() + 7_200_000),
  assetService: mocks.assetService,
  uploadGrantService: mocks.uploadGrantService,
  uploadGrantRepo: mocks.uploadGrantRepo,
  // A container video tool reads its inputs' presentations (inner#2261); with none named, nothing failed to pack.
  readPresentation: vi.fn().mockResolvedValue({ presentation: null, preparation: null }),
  selectedToolInput: vi.fn(),
  presentsTransparent: vi.fn().mockReturnValue(false),
  assetRepo: {
    findByStudioAndHash: vi.fn().mockResolvedValue(null),
    findCoverUrlOf: vi.fn().mockResolvedValue(null),
    setCoverAsset: vi.fn(),
    findLiveByStorageKey: vi.fn().mockResolvedValue(null),
    findLiveByKeyInStudio: vi.fn().mockResolvedValue(null),
  },
  // The cover queue's contract. Constants rather than doubles: the report
  // service names them at module scope, so a mock without them fails the
  // whole suite at import time.
  emitNodeTaskCounts: mocks.emitNodeTaskCounts,
  nodeTaskService: mocks.nodeTaskService,
  taskService: mocks.taskService,
  runningSlotService: RUNNING_SLOT,
  taskRepo: mocks.taskRepo,
  UNDERSTAND_PINS: REAL_UNDERSTAND_PINS,
  creditLotService: mocks.creditLotService,
  creditHoldService: mocks.creditHoldService,
  nodeHistoryService: mocks.nodeHistoryService,
  nodeHistoryRepo: mocks.nodeHistoryRepo,
  modelCatalog: {
    getModelCatalog: vi.fn().mockReturnValue({ image: [], video: [], audio: [], tts: [], three_d: [], total: 0 }),
    getPricedModelCatalog: vi.fn().mockReturnValue({ image: [], video: [], audio: [], tts: [], three_d: [], total: 0 }),
  },
  // #1580 #7 credit pre-check inputs (canvas + mini-tools routes).
  MIN_TASK_CREDIT_COST: 5,
  // Arithmetic, so the real one: a double would be a second copy of the rate.
  creditsForUsd: REAL_CREDITS_FOR_USD,
  shortfallLine: REAL_SHORTFALL_LINE,
  // Imported here, not at the top: the billing rule reads the deployment's
  // cloud from `@breatic/core`, which this file's `coreMock` stands in for.
  containerCostUsd: (await import("../../../../domain/src/credit/container-cost.js")).containerCostUsd,
  estimateTaskCredits: vi.fn().mockResolvedValue(5),
  // Every model here is servable; the refusal of one that is not is tested on its own (model-servable.test.ts).
  servability: vi.fn(() => ({ servable: true })),
  llmServability: vi.fn(() => ({ servable: true })),
  violatesSourceRequirementForModel: mocks.violatesSourceRequirementForModel,
  violatesReferenceCountForModel: mocks.violatesReferenceCountForModel,
  violatesTextLengthForModel: mocks.violatesTextLengthForModel,
  sendsUntakenPrompt: mocks.sendsUntakenPrompt,
  inputRefusalFor: mocks.inputRefusalFor,
  // A provider whose calls run on no model until a test hands one over.
  provider: fakeProvider(() => undefined),
  instructionsText: REAL_INSTRUCTIONS_TEXT,
  instructionsForAgentMemory: REAL_INSTRUCTIONS_FOR_AGENT_MEMORY,
  createAgentPicturePreparer: REAL_CREATE_AGENT_PICTURE_PREPARER,
  projectAgentRequest: REAL_PROJECT_AGENT_REQUEST,
  expandAgentPictures: REAL_EXPAND_AGENT_PICTURES,
  agentPictureOutputOf: REAL_AGENT_PICTURE_OUTPUT_OF,
  agentPictureLabelFor: REAL_AGENT_PICTURE_LABEL_FOR,
  pictureMiddleware: REAL_PICTURE_MIDDLEWARE,
  AGENT_PICTURE_PROJECTION_VERSION: REAL_AGENT_PICTURE_PROJECTION_VERSION,
  AGENT_TOOL_PICTURE_MARKER: REAL_AGENT_TOOL_PICTURE_MARKER,
  buildToolSet: vi.fn().mockReturnValue({}),
  BASELINE_TOOLS: [],
  // Not a placeholder and not written out by hand. What the turn does with
  // this name is match it against the name the model was offered, so a stub
  // that spells it itself is a second copy of the very thing being matched,
  // and a copy that drifts throws nothing: the match simply never happens and
  // a turn carries on talking past the question it just asked.
  ASK_USER: REAL_ASK_USER,
  // The same reason: the tools a turn stops at for the user (inner#1552).
  AWAITS_USER: REAL_AWAITS_USER,
  REQUEST_SPACE_CONTENT: REAL_REQUEST_SPACE_CONTENT,
  // Read by the turn when it hands the tools their context.
  PROPOSE_CANVAS_ACTION: REAL_PROPOSE_CANVAS_ACTION,
  // Read by the turn when it hands the catalog tools the studio (inner#1953).
  LIST_GENERATION_MODELS: REAL_LIST_GENERATION_MODELS,
  GET_GENERATION_TEMPLATE: REAL_GET_GENERATION_TEMPLATE,
  // Read by the turn when it hands the document proposal the open document (inner#1509).
  PROPOSE_DOCUMENT_EDIT: REAL_PROPOSE_DOCUMENT_EDIT,
  // Read by the turn when it hands the 3D generation proposal the project (inner#1691).
  PROPOSE_SCENE_GENERATION: REAL_PROPOSE_SCENE_GENERATION,
  // Read by the turn when it hands the save its context (inner#1315).
  SAVE_IMAGE: REAL_SAVE_IMAGE,
  // Read by the turn when it hands the media tool its project and owner context.
  UNDERSTAND_MEDIA: REAL_UNDERSTAND_MEDIA,
  // Read by the turn when it hands the page read its reader (inner#1664).
  WEB_FETCH: REAL_WEB_FETCH,
  // Read by the turn when it hands the record tools the turn's records (inner#1469).
  RECORD_TOOL_NAMES: REAL_RECORD_TOOL_NAMES,
  // Read by the turn when it hands the memory tools the turn's memory (#1363).
  MEMORY_TOOL_NAMES: REAL_MEMORY_TOOL_NAMES,
  // Read by the list of tools a local Agent is lent (inner#2487).
  GET_CANVAS_CAPABILITIES: REAL_GET_CANVAS_CAPABILITIES,
  GET_MODEL_USAGE: REAL_GET_MODEL_USAGE,
  GET_PRODUCT_GUIDE: REAL_GET_PRODUCT_GUIDE,
  GET_SKILL: REAL_GET_SKILL,
  extFromUrl: REAL_EXT_FROM_URL,
  labelForUrl: REAL_LABEL_FOR_URL,
  userUrlSchema: REAL_USER_URL_SCHEMA,
  safeExt: REAL_SAFE_EXT,
  // Real so that a turn built on this stub throws the same detail the real
  // one does when a tool reports the stop itself.
  STOPPED_BY_USER: REAL_STOPPED_BY_USER,
  extractPromptText: vi.fn((s: string) => s),
});

/**
 * Mock for `@server/modules/auth/user.repo.js` — the identity repo moved from
 * @breatic/core to @server in PR4. Tests that hit a route reading user
 * rows directly (canvas lock-holder lookup, batch /users) mock this path:
 *
 *   vi.mock("@server/modules/auth/user.repo.js", userRepoMock);
 */
export const userRepoMock = () => mocks.userRepo;

/**
 * Mock for `@server/modules` — the server-private domain (auth /
 * project / conversation / notification / ...) that moved
 * out of @breatic/core in the modular-monolith convergence (ADR 后端收敛
 * 为模块化单体). Route tests pair this with coreMock:
 *
 *   vi.mock("@breatic/core", coreMock);
 *   vi.mock("@server/modules", serverModulesMock);
 *
 * Per-test overrides still go through the same shared `mocks` refs.
 */
export const serverModulesMock = async (importOriginal: () => Promise<Record<string, unknown>>) => {
  const actual = await importOriginal();
  return {
    ...actual,
    authService: mocks.authService,
    assetUploadService: mocks.assetUploadService,
    // #89: the storage gate now sits on presign and task creation. Route
    // tests are about routing, so it answers "there is room" by default;
    // its own behaviour is pinned by the integration suites.
    assertStorageAllowance: mocks.assertStorageAllowance,
    // Half doubled on purpose: the claim is what route tests drive, while
    // `applyIngestReport` stays real so nothing that reaches it silently
    // starts testing a double instead.
    ingestReportService: {
      ...(actual.ingestReportService as Record<string, unknown>),
      claimFinalize: mocks.ingestReportService.claimFinalize,
    },
    projectService: mocks.projectService,
    conversationService: mocks.conversationService,
    conversationRepo: mocks.conversationRepo,
    attachmentService: mocks.attachmentService,
    memoryService: mocks.memoryService,
    textToolService: mocks.textToolService,
    // projectAuthService + projectMembersRepo moved to @breatic/core
    // (auth-unification PR) — they now live in coreMock, not here.
    projectMembersService: mocks.projectMembersService,
    notificationService: mocks.notificationService,
    notificationRepo: mocks.notificationRepo,
    roleUpgradeRequestService: mocks.roleUpgradeRequestService,
    studioService: mocks.studioService,
  };
};
