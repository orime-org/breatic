// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** What a local Agent's page sends with a call of one of the server's tools (inner#2487). */
import { z } from "zod";
import { readCanvasSchema } from "@shared/types/read-canvas.js";
import { readDocumentSchema } from "@shared/types/read-document.js";

/** Body of `POST /local-agent/runs/:id/tools/:name`: the arguments, and what the program has read of the Spaces it proposes on. */
export const localToolCallSchema = z.object({
  input: z.unknown(),
  read_canvases: z.array(readCanvasSchema).default([]),
  read_documents: z.array(readDocumentSchema).default([]),
});
