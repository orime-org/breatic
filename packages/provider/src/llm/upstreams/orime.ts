// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Our own gateway (inner#2339), spoken to as OpenRouter is: it takes OpenRouter's chat request, reports each answer's
 * cost in OpenRouter's fields and keeps a generation to look a cost up by. It routes every call itself, so it is sent
 * no routing field, which it refuses, and no price ranks it; its decisions endpoint sits under its API base.
 */

import type { Vendor } from "@provider/llm/upstreams/common.js";
import { JEV_MODEL, openrouter } from "@provider/llm/upstreams/openrouter.js";
import { orimeRefusal } from "@provider/llm/upstreams/orime.messages.js";

const { listedPrice: _listedPrice, routing: _routing, catalog: _catalog, decisions: _decisions, ...asOpenRouter } = openrouter;

export const orime: Vendor = {
  ...asOpenRouter,
  refusal: orimeRefusal,
  decisions: { model: JEV_MODEL, url: (decl) => `${decl.base_url}/alpha/decisions` },
};
