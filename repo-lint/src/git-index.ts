// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { execFileSync } from "node:child_process";

/** Large enough for every blob of the repository read in one call. */
const MAX_BUFFER = 512 * 1024 * 1024;

/** One line `git grep --cached` matched. */
export interface IndexMatch {
  /** Repo-relative path. */
  readonly file: string;
  /** 1-based line number. */
  readonly line: number;
  /** The line's text. */
  readonly text: string;
}

/**
 * Lists the paths the index holds: what the next commit pushes, without
 * files written but never staged.
 * @param repoRoot Absolute path of the repository root.
 * @returns Repo-relative paths.
 * @throws {Error} If git is unavailable or the directory is not a repository.
 */
export function indexPaths(repoRoot: string): string[] {
  return execFileSync("git", ["ls-files", "-z", "--cached"], {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: MAX_BUFFER,
  })
    .split("\0")
    .filter((path) => path.length > 0);
}

/**
 * Reads files as the index holds them, so an unstaged edit is not what is
 * judged.
 * @param repoRoot Absolute path of the repository root.
 * @param paths Repo-relative paths the index holds.
 * @returns Each path's staged text.
 * @throws {Error} If a path is not in the index.
 */
export function indexContents(repoRoot: string, paths: readonly string[]): Map<string, string> {
  const contents = new Map<string, string>();
  if (paths.length === 0) return contents;
  const out = execFileSync("git", ["cat-file", "--batch"], {
    cwd: repoRoot,
    input: paths.map((path) => `:${path}\n`).join(""),
    maxBuffer: MAX_BUFFER,
  });
  let offset = 0;
  for (const path of paths) {
    const headerEnd = out.indexOf(0x0a, offset);
    const header = out.subarray(offset, headerEnd).toString("utf8");
    const size = /^\S+ blob (\d+)$/.exec(header)?.[1];
    if (size === undefined) throw new Error(`${path} is not in the index (${header})`);
    const start = headerEnd + 1;
    contents.set(path, out.subarray(start, start + Number(size)).toString("utf8"));
    offset = start + Number(size) + 1;
  }
  return contents;
}

/**
 * Searches the index's text files with `git grep --cached`.
 * @param repoRoot Absolute path of the repository root.
 * @param pattern An extended regular expression.
 * @returns Every matching line.
 * @throws {Error} If git fails for any reason other than finding nothing.
 */
export function indexGrep(repoRoot: string, pattern: string): IndexMatch[] {
  let out: string;
  try {
    out = execFileSync("git", ["grep", "--cached", "-z", "-n", "-I", "-E", "-e", pattern], {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: MAX_BUFFER,
    });
  } catch (error) {
    // git grep exits 1 when nothing matches.
    if ((error as { status?: number }).status === 1) return [];
    throw error;
  }
  return out
    .split("\n")
    .filter((row) => row.length > 0)
    .map((row) => {
      const [file = "", line = "0", ...text] = row.split("\0");
      return { file, line: Number(line), text: text.join("\0") };
    });
}
