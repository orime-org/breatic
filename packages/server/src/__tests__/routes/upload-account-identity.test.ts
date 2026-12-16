// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { beforeEach, describe, expect, it, vi } from "vitest";
import type * as Domain from "@breatic/domain";
import { MINI_TOOLS } from "@breatic/shared/mini-tools";

const h = vi.hoisted(() => ({ ticket: vi.fn(), batch: vi.fn(), transfer: vi.fn(), url: vi.fn() }));
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()), tool: (value: unknown) => value, streamText: vi.fn(), generateText: vi.fn(), stepCountIs: vi.fn() }));
vi.mock("@breatic/core", async (original) => {
  const { coreMock } = await import("../helpers/mock-core.js");
  return { ...(await coreMock(original)), readSessionIdentity: async () => ({ userId: "user-1", accessVersion: 47 }) };
});
vi.mock("@breatic/domain", async (original) => { const actual = await original<typeof Domain>(); const { domainMock } = await import("../helpers/mock-core.js"); return { ...actual, ...(await domainMock()), mediaReadService: actual.mediaReadService, studioAuthService: { ...actual.studioAuthService, assertStudioRole: async () => undefined } }; });
vi.mock("@server/modules", async (original) => { const { serverModulesMock } = await import("../helpers/mock-core.js"); return serverModulesMock(original); });
vi.mock("@server/modules/asset/upload-ticket.service.js", () => ({ issueUploadTicket: h.ticket, issueUploadTicketBatch: h.batch, issueTransferTicket: h.transfer, transferTicketMaxBytes: () => 100000 }));
vi.mock("@server/modules/asset/url-ingest.js", () => ({ startUrlIngest: h.url }));

import { createApp } from "@server/app.js";

const PROJECT = "11111111-1111-4111-8111-111111111111", SPACE = "22222222-2222-4222-8222-222222222222", NODE = "33333333-3333-4333-8333-333333333333", STUDIO = "44444444-4444-4444-8444-444444444444";
const FILE = { filename: "picture.png", content_type: "image/png", size: 128, client_hash: "a".repeat(64) };
const HIT = { kind: "alreadyExists", assetId: "asset-one", fileUrl: "https://assets.example.test/picture.png", assetKind: "image", width: 40, height: 30, coverUrl: null, durationSeconds: null, mimeType: "image/png", sizeBytes: 128 };
const grouped = MINI_TOOLS.find((tool) => tool.run.kind === "browser" && tool.groupOutputs === true);
if (!grouped) throw new Error("No grouped browser tool fixture");

beforeEach(() => { vi.clearAllMocks(); h.ticket.mockResolvedValue(HIT); h.batch.mockResolvedValue([HIT]); h.transfer.mockResolvedValue(HIT); h.url.mockResolvedValue({ key: "original-key", taskId: "original-task" }); });

describe("public upload entrances retain requireAuth's fixed account identity", () => {
  it.each([
    { name: "single and multipart media", path: "/assets/upload-ticket", body: { ...FILE, project_id: PROJECT, node_id: NODE, space_id: SPACE }, call: h.ticket, status: 200 },
    { name: "Project cover", path: "/assets/upload-ticket", body: { ...FILE, project_id: PROJECT, purpose: "project_cover" }, call: h.ticket, status: 200 },
    { name: "Studio avatar", path: "/assets/upload-ticket", body: { ...FILE, studio_id: STUDIO, purpose: "studio_avatar" }, call: h.ticket, status: 200 },
    { name: "batch browser exports", path: "/assets/upload-ticket", body: { project_id: PROJECT, space_id: SPACE, source: "mini_tool", tool_name: grouped.id, items: [{ ...FILE, node_id: NODE }] }, call: h.batch, status: 200 },
    { name: "transfer body", path: "/assets/transfer-ticket", body: { project_id: PROJECT, size: 128 }, call: h.transfer, status: 201 },
    { name: "Canvas user link", path: "/canvas/ingest-url", body: { project_id: PROJECT, space_id: SPACE, node_id: NODE, url: "https://images.example.test/picture.png" }, call: h.url, status: 201 },
    { name: "Document user link", path: "/assets/ingest-url", body: { project_id: PROJECT, space_id: SPACE, upload_id: NODE, url: "https://images.example.test/picture.png" }, call: h.url, status: 201 },
  ])("passes the same original epoch for $name", async ({ path, body, call, status }) => {
    const response = await createApp().request(`/api/v1${path}`, { method: "POST", headers: { Cookie: "breatic_session=valid-token", "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const payload: unknown = await response.json();
    expect(response.status, JSON.stringify(payload)).toBe(status);
    expect(call).toHaveBeenCalledTimes(1);
    expect(call.mock.calls[0]?.[0]).toMatchObject({ accountIdentity: { userId: "user-1", accessVersion: 47 } });
  });
});
