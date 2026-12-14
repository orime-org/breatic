// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * On Cloudflare a step's refusal is the platform's own `NonRetryableError`
 * (inner#2181 design 4.6): the Workflow modules import this file, and the
 * shared steps (`workflows/steps.ts`) then throw that class.
 */

import { NonRetryableError } from "cloudflare:workflows";

import { useRefusalClass } from "@ingest/workflows/steps.js";

useRefusalClass(NonRetryableError);
