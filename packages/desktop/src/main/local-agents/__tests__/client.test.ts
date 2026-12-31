// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Filling a file input of the hidden page (inner#2487, design 4.9). */

import { expect, it, vi } from "vitest";
import type { BrowserWindow } from "electron";
import { fillFileInput } from "@desktop/main/local-agents/client.js";

vi.mock("electron", () => ({}));

/**
 * A page whose DevTools answer as Chromium's do: reading the document again
 * makes the node ids given before worthless, an object's id stays good.
 * @param filled - Takes what each input was given.
 * @returns The page's window.
 */
function pageWith(filled: Record<string, string[]>): BrowserWindow {
  let reads = 0;
  const answers: Record<string, (params: Record<string, unknown>) => unknown> = {
    "DOM.getDocument": () => ({ root: { nodeId: ++reads * 100 } }),
    "DOM.querySelector": ({ nodeId, selector }) => {
      if (nodeId !== reads * 100) throw new Error("Could not find node with given id");
      return { nodeId: `${reads}:${String(selector).slice(5, -2)}` };
    },
    "Runtime.evaluate": ({ expression }) => {
      const id = /"(.*)"/.exec(String(expression))![1]!;
      return { result: id in filled ? { objectId: id } : { subtype: "null" } };
    },
    "DOM.setFileInputFiles": ({ nodeId, objectId, files }) => {
      const [read, named] = String(nodeId).split(":");
      if (objectId === undefined && Number(read) !== reads) throw new Error("Could not find node with given id");
      filled[(objectId ?? named) as string] = files as string[];
    },
  };
  let attached = false;
  const tools = {
    isAttached: () => attached,
    attach: () => void (attached = true),
    sendCommand: async (method: string, params: Record<string, unknown> = {}) => answers[method]!(params),
  };
  return { webContents: { debugger: tools } } as unknown as BrowserWindow;
}

it("fills several inputs at once", async () => {
  const filled: Record<string, string[]> = { a: [], b: [], c: [] };
  const page = pageWith(filled);
  await Promise.all(["a", "b", "c"].map((id) => fillFileInput(page, id, `/f/${id}.png`)));
  expect(filled).toEqual({ a: ["/f/a.png"], b: ["/f/b.png"], c: ["/f/c.png"] });
});

it("says when the page has no such input", async () => {
  await expect(fillFileInput(pageWith({}), "gone", "/f/a.png")).rejects.toThrow("no input gone");
});
