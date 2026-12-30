// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What this computer keeps about local Agents (inner#2487, design 4.2, 4.7 and
 * 4.8): its own id, the chosen program, the Projects' folders and each Agent's
 * session of its program. Of these the server learns the id and, when a run
 * fails, the program's name and where the missing folder was.
 */

import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { DesktopProject } from "@breatic/shared";
import { readJson, writeJson } from "@desktop/main/local-agents/json-file.js";

const SessionSchema = z.object({ program: z.string(), id: z.string(), turn: z.number() });
/** An Agent's session: which program holds it, and the last turn it has heard. */
export type AgentSession = z.infer<typeof SessionSchema>;

const KeptSchema = z.object({
  computerId: z.uuid(),
  program: z.object({ id: z.string(), name: z.string() }).nullable().default(null),
  /** By user and Project. */
  folders: z.record(z.string(), z.string()).default({}),
  /** By Agent. */
  sessions: z.record(z.string(), SessionSchema).default({}),
});

/** What is kept. */
export interface Store {
  computerId(): string;
  program(): { id: string; name: string } | null;
  setProgram(program: { id: string; name: string }): void;
  folder(project: DesktopProject): string | null;
  setFolder(project: DesktopProject, path: string): void;
  /** Whether a path is some Project's folder. */
  hasFolder(path: string): boolean;
  session(conversationId: string): AgentSession | null;
  setSession(conversationId: string, session: AgentSession): void;
}

/**
 * Open what is kept; a file that is missing or cannot be read starts anew.
 * @param path - The file.
 * @returns What is kept.
 */
export function openStore(path: string): Store {
  const read = KeptSchema.safeParse(readJson(path));
  const kept = read.data ?? KeptSchema.parse({ computerId: randomUUID() });
  /**
   * Write it down.
   * @returns Nothing.
   */
  const save = (): void => writeJson(path, kept);
  if (!read.success) save();
  /**
   * Which of the folders is a Project's.
   * @param project - The Project.
   * @returns The key.
   */
  const keyOf = (project: DesktopProject): string => `${project.userId}/${project.projectId}`;
  return {
    computerId: () => kept.computerId,
    program: () => kept.program,
    setProgram: (program) => {
      kept.program = program;
      save();
    },
    folder: (project) => kept.folders[keyOf(project)] ?? null,
    setFolder: (project, folder) => {
      kept.folders[keyOf(project)] = folder;
      save();
    },
    hasFolder: (path) => Object.values(kept.folders).some((one) => one.toLowerCase() === path.toLowerCase()),
    session: (conversationId) => kept.sessions[conversationId] ?? null,
    setSession: (conversationId, session) => {
      kept.sessions[conversationId] = session;
      save();
    },
  };
}
