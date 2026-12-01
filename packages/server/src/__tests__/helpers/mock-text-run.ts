// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Replace only accepted-run infrastructure in HTTP unit tests; drain, control,
 * the original model path and its original billing assertions stay real.
 * Real PG/Redis authorization and persistence are covered by integration tests.
 * @returns The service with account and persistence IO isolated.
 */
export async function textRunServiceMock(): Promise<Record<string, unknown>> {
  const actual = await import("@server/modules/text-tool-run/text-tool-run.service.js");
  const { createTextToolControl } = await import("@server/modules/text-tool-run/text-tool-control.js");
  return {
    ...actual,
    acceptTextRun: async () => {
      let active = true;
      return { control: createTextToolControl(), consumer: { isActive: (): boolean => active, release: async (): Promise<void> => { active = false; } } };
    },
    finalizeSavedRun: async (): Promise<boolean> => true,
  };
}
