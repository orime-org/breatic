// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the studio credits endpoint reads, per request.
 *
 * The tab reads its balance and packs here, which have to agree with each
 * other, and its ledger from an endpoint of its own. A cursor comes only from
 * a page opened before that endpoint existed, and must not re-read the
 * unbounded list of packs.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

const readStudioCredits = vi.fn();
const listLedgerByStudio = vi.fn();
const sumConsumed = vi.fn();

/** The isolation of the transaction open right now, and the one each read ran in. */
let open: string | undefined;
const readIn: Record<string, string | undefined> = {};

vi.mock("@breatic/core", async (importOriginal) => {
  const { coreMock } = await import("../../../__tests__/helpers/mock-core.js");
  return {
    ...(await coreMock(importOriginal)),
    db: {
      transaction: async (body: () => Promise<unknown>, config?: { isolationLevel?: string }) => {
        open = config?.isolationLevel ?? "default";
        try {
          return await body();
        } finally {
          open = undefined;
        }
      },
    },
  };
});

vi.mock("@breatic/domain", () => ({
  activityOf: () => null,
  modelDisplayName: () => null,
  taskRepo: { listMiniToolTaskTypes: vi.fn(async () => new Map()) },
  assetService: { resolveOwnerStudioId: vi.fn() },
  creditSourceRepo: { readReceiptDetails: vi.fn(async () => new Map()) },
  creditLotRepo: { listLedgerByStudio, sumConsumed, todayIn: vi.fn(async () => "2026-08-22") },
  creditLotService: { readStudioCredits },
}));

vi.mock("@server/config/limits.js", () => ({
  getCreditPageLimits: () => ({ default: 20, max: 100 }),
}));

const { getStudioCredits } = await import(
  "@server/modules/credit/credit-view.service.js"
);

/** A cursor of the shape the decoder accepts. */
const CURSOR = Buffer.from(
  JSON.stringify({
    c: "2026-08-22 10:00:00.123456+00",
    i: "0b8f8a52-9f1c-4f6e-9a52-1c2d3e4f5a6b",
  }),
).toString("base64url");

/**
 * 一行流水，够 `toStudioLedgerView` 和游标各取所需。
 * @param id - 行 id，也是游标的 tie-breaker。
 * @param time - 当天的时刻，微秒级。
 * @returns 一行 repo 形状的流水。
 */
function ledgerRow(
  id: string,
  time: string,
): Record<string, unknown> {
  return {
    id,
    cursorAt: `2026-08-22 ${time}+00`,
    kind: "generation",
    actorUserId: null,
    actorName: null,
    projectId: null,
    projectName: null,
    model: null,
    provider: null,
    charged: "-10.000000",
    consumed: "-10.000000",
    owed: "0.000000",
    createdAt: new Date(`2026-08-22T${time.slice(0, 8)}Z`),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  readStudioCredits.mockImplementation(async () => {
    readIn["balance"] = open;
    return { spendable: "100.000000", debt: "0.000000", lots: [], ledger: [] };
  });
  sumConsumed.mockImplementation(async () => {
    readIn["last30Days"] = open;
    return [];
  });
  listLedgerByStudio.mockResolvedValue([]);
});

describe("GET a studio's credits", () => {
  it("takes the four figures from one snapshot on the first page", async () => {
    await getStudioCredits("s-1", undefined, undefined);

    // One row over the page size is what tells a full page from a last one.
    expect(readStudioCredits).toHaveBeenCalledWith("s-1", 21);
    expect(listLedgerByStudio).not.toHaveBeenCalled();
  });

  it("takes the last 30 days from the balance's own snapshot", async () => {
    await getStudioCredits("s-1");
    expect(readIn).toEqual({ balance: "repeatable read", last30Days: "repeatable read" });
  });

  it("reads only the ledger for a cursor", async () => {
    // A continuation asks for one more page of ledger lines. The other three
    // figures are already on the client's screen and the request throws them
    // away — one of them is the studio's whole list of lots, which has no
    // limit and grows with every top-up it is ever given.
    await getStudioCredits("s-1", undefined, CURSOR);

    expect(readStudioCredits).not.toHaveBeenCalled();
    // The decoded cursor reaches the query. Dropping it here would serve the
    // first page forever, silently, to a client that is scrolling.
    expect(listLedgerByStudio).toHaveBeenCalledWith("s-1", 21, {
      createdAt: "2026-08-22 10:00:00.123456+00",
      id: "0b8f8a52-9f1c-4f6e-9a52-1c2d3e4f5a6b",
    }, { filter: {} });
  });

  it("carries the ledger page and its next cursor back out", async () => {
    // Two rows for a page of one: the extra says there is more. The cursor is
    // built from the last row the client actually receives, so the next page
    // continues from there rather than skipping the one held back.
    listLedgerByStudio.mockResolvedValue([
      ledgerRow("0b8f8a52-9f1c-4f6e-9a52-1c2d3e4f5a6b", "10:00:00.123456"),
      ledgerRow("1c9f9b63-af2d-5f7f-ab63-2d3e4f5a6b7c", "09:00:00.654321"),
    ]);

    const view = await getStudioCredits("s-1", "1", CURSOR);

    expect(view.ledger?.items).toHaveLength(1);
    expect(view.ledger?.items[0]).toMatchObject({ charged: "-10.000000" });
    expect(view.ledger?.nextCursor).not.toBeNull();
    const decoded = JSON.parse(
      Buffer.from(view.ledger.nextCursor as string, "base64url").toString("utf8"),
    ) as { c: string; i: string };
    expect(decoded.c).toBe("2026-08-22 10:00:00.123456+00");
    expect(decoded.i).toBe("0b8f8a52-9f1c-4f6e-9a52-1c2d3e4f5a6b");
  });

  it("keeps the fields the tab opens with off a continuation", async () => {
    const view = await getStudioCredits("s-1", undefined, CURSOR);

    expect(view.spendable).toBeUndefined();
    expect(view.debt).toBeUndefined();
    expect(view.lots).toBeUndefined();
    expect(view.ledger).toBeDefined();
  });

  it("starts from the beginning when the cursor is unusable", async () => {
    const unusable = Buffer.from(
      JSON.stringify({ c: "2026-02-30 00:00:00+00", i: "not-a-uuid" }),
    ).toString("base64url");

    await getStudioCredits("s-1", undefined, unusable);

    expect(readStudioCredits).toHaveBeenCalledTimes(1);
    expect(listLedgerByStudio).not.toHaveBeenCalled();
  });
});

describe("a lot on a studio's credits page (inner#1052)", () => {
  /**
   * A stored lot with every entity field set away from its default, so a
   * mapper that spreads the row or forgets a conversion shows up.
   * @param buyerName - Who bought it, or null when their personal studio is gone.
   * @returns A lot of the shape the snapshot hands the view.
   */
  function storedLot(buyerName: string | null): Record<string, unknown> {
    return {
      id: "lot-1",
      sourceId: "payment-1",
      sourceKind: "payment",
      userId: "buyer-1",
      purchasedCredits: "120.500000",
      remainingCredits: "37.250000",
      designatedStudioId: "s-1",
      lifecycle: "depleted",
      refundAttempts: 2,
      createdAt: new Date("2026-10-01T08:09:10.123Z"),
      updatedAt: new Date("2026-10-02T00:00:00.000Z"),
      buyerName,
      buyerAvatarUrl: buyerName === null ? null : "https://cdn.test/alice.png",
    };
  }

  const PAGE_FIELDS = ["buyerAvatarUrl", "buyerName", "createdAt", "id", "purchasedCredits", "remainingCredits", "sourceKind"];

  it("carries exactly what the page shows: who bought it, when, and what is left of it", async () => {
    readStudioCredits.mockResolvedValue({
      spendable: "37.250000", debt: "0.000000", held: "0.000000", available: "37.250000", lots: [storedLot("Alice")], ledger: [],
    });
    const view = await getStudioCredits("s-1", undefined, undefined);
    const lot = view.lots![0]!;
    expect(Object.keys(lot).sort()).toEqual(PAGE_FIELDS);
    expect(lot).toStrictEqual({
      id: "lot-1",
      sourceKind: "payment",
      purchasedCredits: "120.500000",
      remainingCredits: "37.250000",
      createdAt: "2026-10-01T08:09:10.123Z",
      buyerName: "Alice",
      buyerAvatarUrl: "https://cdn.test/alice.png",
    });
  });

  it("keeps the buyer key, as null, when the buyer's personal studio is gone", async () => {
    readStudioCredits.mockResolvedValue({
      spendable: "37.250000", debt: "0.000000", held: "0.000000", available: "37.250000", lots: [storedLot(null)], ledger: [],
    });
    const view = await getStudioCredits("s-1", undefined, undefined);
    const lot = view.lots![0]!;
    expect(Object.keys(lot).sort()).toEqual(PAGE_FIELDS);
    expect(lot.buyerName).toBeNull();
  });
});
