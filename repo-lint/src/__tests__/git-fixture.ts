// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const created: string[] = [];

/**
 * Writes files under a directory, creating their parent directories.
 * @param root Absolute directory to write under.
 * @param files Repo-relative path to contents.
 */
export function writeFiles(root: string, files: Record<string, string>): void {
  for (const [path, contents] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  }
}

/**
 * Builds a throwaway git repository whose index holds exactly these files.
 *
 * Staged, not committed: the checks that use it read the index, and staging
 * is what makes a file tracked. Skipping the commit also skips whatever
 * signing or hooks the machine's global git configuration would add.
 * @param files Repo-relative path to contents.
 * @returns Absolute path of the repository root.
 */
export function gitFixture(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), "repo-lint-fixture-"));
  created.push(root);
  writeFiles(root, files);
  execFileSync("git", ["init", "-q"], { cwd: root, stdio: "pipe" });
  execFileSync("git", ["add", "-A"], { cwd: root, stdio: "pipe" });
  return root;
}

/** Removes every repository `gitFixture` has built so far. */
export function removeGitFixtures(): void {
  for (const root of created.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
}
