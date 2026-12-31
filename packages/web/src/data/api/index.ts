// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * data/api barrel — single import surface for all REST clients.
 *
 * Stores / hooks should `import { projectsApi, membersApi } from '@web/data/api'`
 * rather than importing each file directly. Space lifecycle no longer
 * lives here — it moved to collab stateless RPC (see space-rpc-client).
 */

export { request, apiGet, apiPost, apiPatch, apiDelete } from '@web/data/api/request';
export { ApiException, type ApiError, type Pagination, type PageMeta } from '@web/data/api/types';

export { accountApi } from '@web/data/api/account';
export { authApi, type AuthUser } from '@web/data/api/auth';
export { usersApi, type UserSummary } from '@web/data/api/users';
export { invalidateProjectListings, projectsApi, type ProjectSummary, type ProjectDetail } from '@web/data/api/projects';
export { studiosApi } from '@web/data/api/studios';
// spacesApi removed 2026-05-23: see ADR yjs-collab-only-write-authz.
// Space lifecycle (create / delete / lock / restore) now routes through
// `sendSpaceRpc` in `@/data/yjs/space-rpc-client`.
export { membersApi, type Member, type MemberRole, type ProjectMembership } from '@web/data/api/members';
// The chat stream's event type is not re-exported here: it is the shared
// contract (`SSEEventEnvelope` from `@breatic/shared`), so a second name for
// it in this barrel would be exactly the duplicate that let the two sides
// drift in the first place.
export {
  chatApi,
  type ConversationOnTheWire,
  type ConversationRead,
} from '@web/data/api/chat';
export { localAgentApi, type LocalRunEnding, type LocalToolAnswer, type LocalToolCall } from '@web/data/api/local-agent';
export { canvasApi, type CanvasTask } from '@web/data/api/canvas';
export { miniToolsApi } from '@web/data/api/mini-tools';
export { textToolsApi, type TextStreamEvent } from '@web/data/api/text-tools';
export { tasksApi } from '@web/data/api/tasks';
export { paymentApi, type CreditPack, type PackList } from '@web/data/api/payment';
export { assetsApi } from '@web/data/api/assets';
export { modelsApi } from '@web/data/api/models';
