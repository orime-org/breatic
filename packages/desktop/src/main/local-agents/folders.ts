// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A Project's folder on this computer and the files that go into it
 * (inner#2487, design 4.7 and 4.9). The page never names a path: a folder is
 * the default one or picked in the system's dialog, and a file its program
 * names has to lie in the folder once links are followed.
 */

import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream, existsSync, mkdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { chmod, copyFile, cp, lstat, mkdir, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import { dirname, join, parse, relative, resolve } from "node:path";
import { under } from "@desktop/main/local-agents/limits.js";

/** Where the files the user gives are kept in the folder. */
const GIVEN = join("assets", "originals");
/** The longest a name may be. */
const MOST = 60;

/**
 * A name as every system takes it.
 * @param name - The name.
 * @param most - The longest it may be.
 * @returns The name to use.
 */
function safeName(name: string, most = MOST): string {
  // eslint-disable-next-line no-control-regex -- control characters are among what a folder cannot be called
  const safe = [...name.replace(/[\u0000-\u001f/\\:*?"<>|]/g, "-").replace(/^[. ]+/, "")].slice(0, most).join("").replace(/[. ]+$/, "");
  // Windows keeps these names for devices, whatever follows a dot.
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(safe) ? `-${safe}` : safe || "Project";
}

/**
 * Make the folder a Project gets by itself: under the app's name in the user's
 * home folder, with a number when the name is taken.
 * @param home - The home folder.
 * @param productName - The app's name.
 * @param projectName - The Project's name.
 * @param taken - Whether a path is another Project's folder, which may be missing for now.
 * @returns The folder.
 */
export function makeDefaultFolder(home: string, productName: string, projectName: string, taken: (path: string) => boolean = () => false): string {
  const parent = join(home, safeName(productName));
  mkdirSync(parent, { recursive: true });
  const name = safeName(projectName);
  for (let n = 1; ; n++) {
    const path = join(parent, n === 1 ? name : `${name} ${n}`);
    if (existsSync(path) || taken(path)) continue;
    mkdirSync(path);
    return path;
  }
}

/**
 * A path with its links followed and its name as the disk has it.
 * @param path - The path.
 * @returns The real path; null when nothing is there.
 */
function real(path: string): string | null {
  try {
    return realpathSync.native(path);
  } catch {
    return null;
  }
}

/**
 * Whether a folder the user picked can be a Project's: an Agent may do
 * anything in it, so not the home folder nor anything that holds it.
 * @param path - The folder.
 * @param home - The home folder.
 * @returns True when it can.
 */
export function isUsableFolder(path: string, home: string): boolean {
  const folder = real(path);
  return folder !== null && statSync(folder).isDirectory() && !under(real(home) ?? home, folder);
}

/**
 * Whether a path lies in a folder, once links are followed; what is not there
 * yet is judged by where it would go.
 * @param folder - The folder.
 * @param path - The path, in full.
 * @returns True when it does.
 */
export function isInside(folder: string, path: string): boolean {
  let there = path;
  while (real(there) === null && dirname(there) !== there) there = dirname(there);
  return under(real(there) ?? there, real(folder) ?? folder);
}

/**
 * A file in a Project's folder, as its program names it.
 * @param folder - The Project's folder.
 * @param path - The path, from the folder or in full.
 * @returns The file's real path; null when it is not a file in the folder.
 */
export function fileInside(folder: string, path: string): string | null {
  const [root, file] = [real(folder), real(resolve(folder, path))];
  return root && file && under(file, root) && statSync(file).isFile() ? file : null;
}

/**
 * Have a folder of the client's own there with nothing in it.
 * @param path - The folder.
 * @param failed - Hears why something in it stays.
 */
export function emptyFolder(path: string, failed: (err: unknown) => void): void {
  try {
    rmSync(path, { recursive: true, force: true });
  } catch (err) {
    failed(err);
  }
  mkdirSync(path, { recursive: true, mode: 0o700 });
}

/** What a copy is called until it is whole. */
const PART = /^\.[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
/** The copies going on. */
const copying = new Set<string>();

/**
 * Remove a copy that did not come to its end.
 * @param path - Where it is.
 */
async function discard(path: string): Promise<void> {
  // A copied folder that is read-only does not let go of what is in it.
  if ((await lstat(path).catch(() => null))?.isDirectory()) {
    await chmod(path, 0o700);
    for (const entry of await readdir(path, { recursive: true, withFileTypes: true })) if (entry.isDirectory()) await chmod(join(entry.parentPath, entry.name), 0o700);
  }
  await rm(path, { recursive: true, force: true });
}

/**
 * Keep a file or folder the user gave in the Project's folder, named after
 * what is in it so the same file is kept once; a folder is told apart by where
 * it was and when it changed. On a disk that can, the copy shares the
 * original's space.
 * @param folder - The Project's folder.
 * @param name - What it is called.
 * @param given - Where it is, or a link to it.
 * @param failed - Hears why a copy that did not come to its end stays.
 * @returns Where it is kept.
 * @throws {Error} when the Project's folder is missing.
 */
export async function takeFile(folder: string, name: string, given: string, failed: (err: unknown) => void): Promise<string> {
  if (!existsSync(folder)) throw new Error("the project folder is missing");
  const [root, from] = await Promise.all([realpath(folder), realpath(given)]);
  if (under(from, root)) return join(folder, relative(root, from));
  const hash = createHash("sha256");
  const info = await stat(from);
  if (info.isDirectory()) hash.update(`${from}\n${info.mtimeMs}`);
  else for await (const chunk of createReadStream(from)) hash.update(chunk as Buffer);
  const { name: whole, ext: end } = parse(safeName(name, Infinity));
  const ext = [...end].slice(0, 20);
  const stem = [...whole].slice(0, MOST - ext.length).join("");
  const path = join(folder, GIVEN, `${stem}-${hash.digest("hex").slice(0, 8)}${ext.join("")}`);
  if (existsSync(path)) return path;
  const kept = join(folder, GIVEN);
  await mkdir(kept, { recursive: true });
  // What copies left that were cut short with the client.
  for (const name of await readdir(kept)) if (PART.test(name) && !copying.has(join(kept, name))) await discard(join(kept, name)).catch(failed);
  // Written under another name first, so a copy cut short is never taken for the file.
  const part = join(kept, `.${randomUUID()}`);
  copying.add(part);
  try {
    if (info.isDirectory()) await cp(from, part, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
    else await copyFile(from, part, constants.COPYFILE_FICLONE);
    await rename(part, path);
  } finally {
    await discard(part).catch(failed);
    copying.delete(part);
  }
  return path;
}
