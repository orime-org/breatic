// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** A desktop client's local Agents for unit tests (inner#2487): this computer, its programs and folders, held in memory. */

import { vi, type Mock } from 'vitest';
import type { DesktopAgentProgram, DesktopLocalAgents, DesktopProgramState, DesktopProjectFolder } from '@breatic/shared';

/** The computer the client under test runs on. */
export const THIS_COMPUTER = { id: '6b0f2c1e-6a3e-4a55-9b6e-0f6f0b0f6a01', name: 'Studio Mac' };

/** What a test sets and reads of the client. */
export interface FakeLocalAgents {
  bridge: { [K in keyof DesktopLocalAgents]: Mock<DesktopLocalAgents[K]> };
  /** How each program stands. */
  states: Map<string, DesktopProgramState>;
  /** The chosen program. */
  chosen: { id: string; name: string } | null;
  /** The Project's folder. */
  folder: DesktopProjectFolder;
  /** Change something and tell the page, as the client does. */
  change(program?: string, state?: DesktopProgramState): void;
}

/** The programs the client lists. */
const PROGRAMS: DesktopAgentProgram[] = [
  { id: 'claude', name: 'Claude Code', tried: true, found: true },
  { id: 'codex', name: 'Codex', tried: true, found: false },
  { id: 'opencode', name: 'OpenCode', tried: false, found: false },
  { id: 'goose', name: 'goose', tried: false, found: false },
  { id: 'qwen-code', name: 'Qwen Code', tried: false, found: false },
];

/**
 * Put a desktop client with local Agents on `window`; `uninstallLocalAgents` takes it off.
 * @returns What the test sets and reads.
 */
export function installLocalAgents(): FakeLocalAgents {
  const listeners = new Set<(program?: string) => void>();
  const fake: FakeLocalAgents = {
    states: new Map<string, DesktopProgramState>([['claude', { state: 'ready' }]]),
    chosen: null,
    folder: { path: '/Users/mei/Breatic/Film', shown: '~/Breatic/Film', missing: false, made: false },
    change: (program, state) => {
      if (program !== undefined && state !== undefined) fake.states.set(program, state);
      for (const listener of listeners) listener(program);
    },
    bridge: {
      computer: vi.fn(async () => THIS_COMPUTER),
      programs: vi.fn(async () => PROGRAMS),
      programState: vi.fn(async (id: string) => fake.states.get(id) ?? { state: 'missing' as const }),
      prepare: vi.fn(async () => undefined),
      cancelPreparing: vi.fn(async () => undefined),
      chosen: vi.fn(async () => fake.chosen),
      choose: vi.fn(async (id: string) => {
        fake.chosen = { id, name: PROGRAMS.find((one) => one.id === id)!.name };
        fake.change();
      }),
      onChanged: vi.fn((listener: (program?: string) => void) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      }),
      folder: vi.fn(async () => fake.folder),
      openFolder: vi.fn(async () => true),
      makeFolder: vi.fn(async () => {
        fake.folder = { ...fake.folder, made: true };
        fake.change();
      }),
      chooseFolder: vi.fn(async () => 'chosen' as const),
      giveFiles: vi.fn(async (_project, files: File[]) => files.map((file) => `assets/originals/${file.name}`)),
      signedIn: vi.fn(async () => undefined),
    },
  };
  Object.assign(window, { breaticDesktop: { platform: 'darwin', localAgents: fake.bridge } });
  return fake;
}

/** Take the client off `window`: the page is in a browser again. */
export function uninstallLocalAgents(): void {
  delete (window as { breaticDesktop?: unknown }).breaticDesktop;
}
