// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { captureException } from '@sentry/react';

/**
 * Report work a mini-tool could not do in the browser (inner#1558): the user
 * reads only that it failed, so the cause is kept here.
 * @param err - What it failed with.
 * @param tool - The tool's id.
 * @param step - Whether it was drawing its preview or making its file.
 */
export function reportMiniToolFailure(err: unknown, tool: string, step: 'preview' | 'export'): void {
  captureException(err, { tags: { area: 'mini_tool', tool, step } });
}
