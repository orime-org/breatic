// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the pages may do about local Agents (inner#2487, design 4.9). A page
 * gives ids and never a command or an address; starting programs is for the
 * hidden page that runs local Agents alone, and the one path that page gives,
 * of a file to upload, has to lie in the Project's folder.
 */

import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { basename, join, sep } from "node:path";
import { z } from "zod";
import { LOCAL_ASK_OPTIONS, type DesktopProject } from "@breatic/shared";
import { defaultFolder, fileInside, isUsableFolder, takeFile } from "@desktop/main/local-agents/folders.js";
import type { Programs } from "@desktop/main/local-agents/programs.js";
import type { Runs } from "@desktop/main/local-agents/runs.js";
import type { Store } from "@desktop/main/local-agents/store.js";
import { existsSync, mkdirSync } from "node:fs";

/** What the handlers need of the client. */
export interface BridgeDeps<E> {
  store: Store;
  programs: Programs;
  runs: Runs;
  /** The user's home folder. */
  home: string;
  productName: string;
  computerName: string;
  /** Where files that come in pieces wait. */
  temp: string;
  /** Whether a call came from a page of the server. */
  fromServer(event: E): boolean;
  /** Whether it came from the hidden page. */
  fromHost(event: E): boolean;
  /** Write down what went wrong and was got over. */
  log(err: unknown, what: string): void;
  /** Tell the pages that something about local Agents changed. */
  changed(): void;
  /** Have the user pick a folder; null when they do not. */
  pickFolder(event: E): Promise<string | null>;
  openPath(path: string): Promise<string>;
  /** Open the hidden page for a user, or close it. */
  hostFor(userId: string | null): void;
  /** The hidden page came to work. */
  pageReady(): void;
  /** Put files into a file input of the hidden page. */
  fillFileInput(inputId: string, path: string): Promise<void>;
}

/** A handler of an IPC channel. */
export type Handler<E> = (event: E, ...args: unknown[]) => unknown;

const Id = z.string().min(1).max(200);
const Project = z.object({ userId: Id, projectId: Id, name: z.string().max(1000) });
const Step = z.enum(["install", "sign_in"]);
/** A file as the preload hands it over: where it lies, or what is in one that lies nowhere, such as a pasted picture. */
const Given = z.object({ name: z.string().max(1000), path: z.string().min(1) }).or(z.object({ name: z.string().max(1000), bytes: z.instanceof(Uint8Array) }));
const Tool = z.object({ name: Id, description: z.string(), inputSchema: z.unknown() });
const Start = z.object({
  runId: Id, conversationId: Id, turnIndex: z.number().int(), project: Project, instructions: z.string(), text: z.string(), history: z.string().optional(), tools: z.array(Tool),
});

/**
 * A Project's folder, the default one made when it has none.
 * @param deps - The store, the home folder, the app's name, and what tells the pages that the folder was made.
 * @param project - The Project.
 * @returns The folder; it may have gone missing since.
 */
export function folderOf(deps: Pick<BridgeDeps<unknown>, "store" | "home" | "productName" | "changed">, project: DesktopProject): string {
  const kept = deps.store.folder(project);
  if (kept) return kept;
  const folder = defaultFolder(deps.home, deps.productName, project.name, deps.store.hasFolder);
  mkdirSync(folder, { recursive: true });
  deps.store.setFolder(project, folder);
  deps.changed();
  return folder;
}

/**
 * The handlers of every channel about local Agents.
 * @param deps - What they need of the client.
 * @returns The handlers by channel.
 */
export function localAgentHandlers<E>(deps: BridgeDeps<E>): Record<string, Handler<E>> {
  const { store, programs, runs } = deps;
  /** Files that come in pieces, by the page's id for each. */
  const parts = new Map<string, string>();

  /**
   * A handler that takes only calls from the right page with arguments of the right shape.
   * @param from - Whether the call came from the right page.
   * @param shape - The arguments.
   * @param act - What it does.
   * @returns The handler.
   */
  const checked =
    <T extends z.ZodTuple>(from: (event: E) => boolean, shape: T, act: (event: E, ...args: z.infer<T>) => unknown): Handler<E> =>
      (event, ...args) => {
        if (!from(event)) throw new Error("not allowed from this page");
        return act(event, ...shape.parse(args.slice(0, shape.def.items.length)));
      };
  /**
   * A handler for any page of the server.
   * @param shape - The arguments.
   * @param act - What it does.
   * @returns The handler.
   */
  const page = <T extends z.ZodTuple>(shape: T, act: (event: E, ...args: z.infer<T>) => unknown): Handler<E> => checked(deps.fromServer, shape, act);
  /**
   * A handler for the hidden page alone.
   * @param shape - The arguments.
   * @param act - What it does.
   * @returns The handler.
   */
  const host = <T extends z.ZodTuple>(shape: T, act: (event: E, ...args: z.infer<T>) => unknown): Handler<E> => checked((event) => deps.fromServer(event) && deps.fromHost(event), shape, act);

  /**
   * Keep a file or folder in a Project's folder.
   * @param project - The Project.
   * @param name - What it is called.
   * @param from - Where it is.
   * @returns Where it is kept.
   */
  const take = (project: DesktopProject, name: string, from: string): Promise<string> => takeFile(folderOf(deps, project), name, from, (err) => deps.log(err, "local_agent_copy_not_removed"));

  /**
   * Keep a file that has no place of its own in a Project's folder.
   * @param project - The Project.
   * @param name - The file's name.
   * @param write - Writes it to the path it is given.
   * @returns Where it is kept.
   */
  const keep = async (project: DesktopProject, name: string, write: (path: string) => Promise<void>): Promise<string> => {
    const dir = await mkdtemp(join(deps.temp, "given-"));
    try {
      await write(join(dir, "file"));
      return await take(project, name, join(dir, "file"));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };

  /**
   * Remove what came of a file in pieces.
   * @param id - The page's id for it.
   */
  const drop = async (id: string): Promise<void> => {
    const dir = parts.get(id);
    parts.delete(id);
    if (dir !== undefined) await rm(dir, { recursive: true, force: true });
  };

  return {
    "local-agents:computer": page(z.tuple([]), () => ({ id: store.computerId(), name: deps.computerName })),
    "local-agents:programs": page(z.tuple([]), () => programs.list()),
    "local-agents:program-state": page(z.tuple([Id]), (_event, id) => programs.state(id)),
    "local-agents:prepare": page(z.tuple([Id, Step, Id.optional()]), (_event, id, step, method) => void programs.prepare(id, step, method)),
    "local-agents:cancel-preparing": page(z.tuple([Id]), (_event, id) => programs.cancel(id)),
    "local-agents:chosen": page(z.tuple([]), () => store.program()),
    "local-agents:choose": page(z.tuple([Id]), async (_event, id) => {
      const program = (await programs.list()).find((one) => one.id === id);
      if (!program) throw new Error(`${id} is not in the list of programs`);
      store.setProgram({ id, name: program.name });
      deps.changed();
    }),
    "local-agents:folder": page(z.tuple([Project]), (_event, project) => {
      const kept = store.folder(project);
      const path = kept ?? defaultFolder(deps.home, deps.productName, project.name, store.hasFolder);
      // Windows has no short way to write the home folder.
      const shown = process.platform !== "win32" && path.startsWith(deps.home + sep) ? `~${path.slice(deps.home.length)}` : path;
      return { path, shown, missing: kept !== null && !existsSync(path), made: kept !== null };
    }),
    "local-agents:make-folder": page(z.tuple([Project]), (_event, project) => void folderOf(deps, project)),
    "local-agents:open-folder": page(z.tuple([Project]), async (_event, project) => {
      const folder = folderOf(deps, project);
      return existsSync(folder) && (await deps.openPath(folder)) === "";
    }),
    "local-agents:choose-folder": page(z.tuple([Project]), async (event, project) => {
      const path = await deps.pickFolder(event);
      if (path === null) return "canceled";
      if (!isUsableFolder(path, deps.home)) return "refused";
      store.setFolder(project, path);
      deps.changed();
      return "chosen";
    }),
    "local-agents:give-files": page(z.tuple([Project, z.array(Given).max(1000)]), async (_event, project, files) => {
      const kept: string[] = [];
      // One after another: the same file twice is copied once.
      for (const file of files) {
        kept.push("path" in file ? await take(project, basename(file.path), file.path) : await keep(project, file.name, (path) => appendFile(path, file.bytes)));
      }
      return kept;
    }),
    "local-agents:signed-in": page(z.tuple([Id.nullable()]), (_event, userId) => deps.hostFor(userId)),

    "agent-host:ready": host(z.tuple([]), async () => {
      deps.pageReady();
      runs.stopAll();
      await Promise.all([...parts.keys()].map(drop));
    }),
    "agent-host:start": host(z.tuple([Start]), (_event, run) => runs.start({ ...run, history: run.history ?? "" })),
    "agent-host:say": host(z.tuple([Id, z.string()]), (_event, runId, text) => runs.say(runId, text)),
    "agent-host:stop": host(z.tuple([Id]), (_event, runId) => runs.stop(runId)),
    "agent-host:answer": host(z.tuple([Id, Id, z.enum(LOCAL_ASK_OPTIONS)]), (_event, runId, askId, option) => runs.answer(runId, askId, option)),
    "agent-host:tool-result": host(z.tuple([Id, Id, z.object({ text: z.string(), error: z.boolean().default(false), png: z.base64().optional() })]), (_event, runId, callId, result) => runs.toolResult(runId, callId, result)),
    "agent-host:give-bytes": host(z.tuple([Project, z.object({ id: Id, name: z.string().max(1000), last: z.boolean() }), z.instanceof(Uint8Array).nullable()]), async (_event, project, file, bytes) => {
      if (bytes === null) {
        await drop(file.id);
        return null;
      }
      const dir = parts.get(file.id) ?? (await mkdtemp(join(deps.temp, "given-")));
      parts.set(file.id, dir);
      await appendFile(join(dir, "file"), bytes);
      if (!file.last) return null;
      try {
        return await take(project, file.name, join(dir, "file"));
      } finally {
        await drop(file.id);
      }
    }),
    "agent-host:fill-file-input": host(z.tuple([Id, z.string(), Id]), async (_event, runId, path, inputId) => {
      const folder = runs.folder(runId);
      const file = folder && fileInside(folder, path);
      if (!file) return false;
      await deps.fillFileInput(inputId, file);
      return true;
    }),
  };
}
