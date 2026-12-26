// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** A Project's folder on this computer and the files that go into it (inner#2487, design 4.7 and 4.9). */

import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, parse } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { emptyFolder, fileInside, isInside, isUsableFolder, makeDefaultFolder, takeFile } from "@desktop/main/local-agents/folders.js";

let base = "";
let project = "";
beforeEach(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "folders-")));
  project = join(base, "Film");
  mkdirSync(project);
  writeFileSync(join(project, "cat.png"), "cat");
  writeFileSync(join(base, "secret.txt"), "secret");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

describe("the folder a Project gets by itself", () => {
  it("lies in the home folder under the app's name and carries the Project's name", () => {
    expect(makeDefaultFolder(base, "Partner", "My film")).toBe(join(base, "Partner", "My film"));
    expect(readdirSync(join(base, "Partner"))).toEqual(["My film"]);
  });

  it("gets a number when another folder has the name", () => {
    makeDefaultFolder(base, "Partner", "My film");
    expect(basename(makeDefaultFolder(base, "Partner", "My film"))).toBe("My film 2");
    expect(basename(makeDefaultFolder(base, "Partner", "My film"))).toBe("My film 3");
  });

  it("gets a number when another Project's folder had the name, though it is missing", () => {
    const taken = (path: string): boolean => path === join(base, "Partner", "My film");
    expect(basename(makeDefaultFolder(base, "Partner", "My film", taken))).toBe("My film 2");
  });

  it.each([
    ["a/b\\c: d?", "a-b-c- d-"],
    ["../../etc", "-..-etc"],
    ["..", "Project"],
    ["  . ", "Project"],
    ["CON", "-CON"],
    ["nul.txt", "-nul.txt"],
    ["\u98de\u5929\u732b", "\u98de\u5929\u732b"],
    ["x".repeat(300), "x".repeat(60)],
  ])("turns the name %j into one every system takes", (name, folder) => {
    const made = makeDefaultFolder(base, "Partner", name);
    expect(basename(made)).toBe(folder);
    expect(parse(made).dir).toBe(join(base, "Partner"));
  });
});

it("the client's own folder is emptied, and made when there is none", () => {
  const own = join(base, "own");
  emptyFolder(own, () => undefined);
  mkdirSync(join(own, "given-1"));
  writeFileSync(join(own, "given-1", "file"), "x");
  emptyFolder(own, () => undefined);
  expect(readdirSync(own)).toEqual([]);
});

describe("a folder the user picks", () => {
  it("may be any folder but the system's root, the home folder and what holds it", () => {
    expect(isUsableFolder(project, base)).toBe(true);
    for (const path of [base, parse(base).root, parse(base).dir]) expect(isUsableFolder(path, base)).toBe(false);
  });

  it("is judged by where a link leads", () => {
    symlinkSync(base, join(project, "home"), "junction");
    expect(isUsableFolder(join(project, "home"), base)).toBe(false);
  });

  it("has to be there and be a folder", () => {
    expect(isUsableFolder(join(base, "gone"), base)).toBe(false);
    expect(isUsableFolder(join(base, "secret.txt"), base)).toBe(false);
  });
});

describe("a file the program names for upload", () => {
  it("is found by its path in the folder or its full path", () => {
    expect(fileInside(project, "cat.png")).toBe(join(project, "cat.png"));
    expect(fileInside(project, join(project, "cat.png"))).toBe(join(project, "cat.png"));
  });

  it("is refused outside the folder, however it is named", () => {
    symlinkSync(join(base, "secret.txt"), join(project, "link.txt"));
    mkdirSync(join(base, "Film 2"));
    writeFileSync(join(base, "Film 2", "x.png"), "x");
    for (const path of ["../secret.txt", join(base, "secret.txt"), "link.txt", "../Film 2/x.png"]) expect(fileInside(project, path)).toBeNull();
  });

  it("is refused when it is missing or is a folder", () => {
    mkdirSync(join(project, "sub"));
    for (const path of ["gone.png", "sub", "", "."]) expect(fileInside(project, path)).toBeNull();
  });
});

describe("a path a program asks to touch", () => {
  it("is judged by where links lead, also when nothing is there yet", () => {
    symlinkSync(base, join(project, "up"), "junction");
    for (const path of [project, join(project, "cat.png"), join(project, "new", "a.txt")]) expect(isInside(project, path)).toBe(true);
    for (const path of [base, join(project, "up", "new.txt"), join(base, "Film 2")]) expect(isInside(project, path)).toBe(false);
  });
});

describe("a file the user gives", () => {
  it("is copied into assets/originals under its name and what is in it, once", async () => {
    const first = await takeFile(project, "secret.txt", join(base, "secret.txt"), vi.fn());
    expect(first).toMatch(/assets[/\\]originals[/\\]secret-[0-9a-f]{8}\.txt$/);
    expect(readFileSync(first, "utf8")).toBe("secret");
    expect(await takeFile(project, "secret.txt", join(base, "secret.txt"), vi.fn())).toBe(first);
    expect(readdirSync(join(project, "assets", "originals"))).toHaveLength(1);
  });

  it("stays where it is when it already lies in the folder", async () => {
    expect(await takeFile(project, "cat.png", join(project, "cat.png"), vi.fn())).toBe(join(project, "cat.png"));
  });

  it("stays where it is when a link leads to it there, and is copied when a link in the folder leads out of it", async () => {
    mkdirSync(join(project, "assets", "shots"), { recursive: true });
    symlinkSync(join(project, "assets"), join(base, "shortcut"), "junction");
    symlinkSync(base, join(project, "out"), "junction");
    expect(await takeFile(project, "shortcut", join(base, "shortcut"), vi.fn())).toBe(join(project, "assets"));
    expect(await takeFile(project, "shots", join(base, "shortcut", "shots"), vi.fn())).toBe(join(project, "assets", "shots"));
    expect(parse(await takeFile(project, "secret.txt", join(project, "out", "secret.txt"), vi.fn())).dir).toBe(join(project, "assets", "originals"));
  });

  it("cannot name its way out of the folder", async () => {
    const path = await takeFile(project, "../../out.txt", join(base, "secret.txt"), vi.fn());
    expect(parse(path).dir).toBe(join(project, "assets", "originals"));
  });

  it("keeps its extension however long its name is", async () => {
    expect(await takeFile(project, `${"x".repeat(80)}.mp4`, join(base, "secret.txt"), vi.fn())).toMatch(/[/\\]x{56}-[0-9a-f]{8}\.mp4$/);
  });

  it("is not kept in a folder that is missing, which is not made again", async () => {
    rmSync(project, { recursive: true });
    await expect(takeFile(project, "secret.txt", join(base, "secret.txt"), vi.fn())).rejects.toThrow("missing");
    expect(existsSync(project)).toBe(false);
  });

  it("may be a folder, whose links lead where they did in it", async () => {
    mkdirSync(join(base, "pack"));
    writeFileSync(join(base, "pack", "1.png"), "1");
    symlinkSync("1.png", join(base, "pack", "first.png"));
    expect(readlinkSync(join(await takeFile(project, "pack", join(base, "pack"), vi.fn()), "first.png"))).toBe("1.png");
  });

  it("may be a folder the user names by a link to it", async () => {
    mkdirSync(join(base, "pack"));
    writeFileSync(join(base, "pack", "1.png"), "1");
    symlinkSync(join(base, "pack"), join(base, "shortcut"), "junction");
    const path = await takeFile(project, "shortcut", join(base, "shortcut"), vi.fn());
    expect(lstatSync(path).isDirectory()).toBe(true);
    expect(readdirSync(path)).toEqual(["1.png"]);
  });

  it.skipIf(process.platform === "win32")("leaves nothing behind when it cannot be copied", async () => {
    mkdirSync(join(base, "pack"));
    writeFileSync(join(base, "pack", "1.png"), "1");
    writeFileSync(join(base, "pack", "2.png"), "2", { mode: 0o000 });
    await expect(takeFile(project, "pack", join(base, "pack"), vi.fn())).rejects.toThrow();
    expect(readdirSync(join(project, "assets", "originals"))).toEqual([]);
  });

  it("clears away what a copy cut short by the client's end left, but not a copy going on nor a file of the user's", async () => {
    const originals = join(project, "assets", "originals");
    mkdirSync(join(originals, ".0f8fad5b-d9cb-469f-a165-70867728950e"), { recursive: true });
    writeFileSync(join(originals, ".notes"), "mine");
    for (const name of ["a", "b"]) {
      mkdirSync(join(base, name));
      for (let i = 0; i < 50; i++) writeFileSync(join(base, name, `${i}.png`), "1");
    }
    const kept = await Promise.all(["a", "b"].map((name) => takeFile(project, name, join(base, name), vi.fn())));
    for (const path of kept) expect(readdirSync(path)).toHaveLength(50);
    expect(readdirSync(originals).sort()).toEqual([".notes", ...kept.map((path) => basename(path))].sort());
  });

  it.skipIf(process.platform === "win32")("is kept whatever a copy cut short left, also a read-only folder, and says what cannot be cleared", async () => {
    const originals = join(project, "assets", "originals");
    const [readOnly, shut] = [join(originals, ".0f8fad5b-d9cb-469f-a165-70867728950e"), join(originals, ".1f8fad5b-d9cb-469f-a165-70867728950e")];
    for (const left of [readOnly, shut]) mkdirSync(join(left, "deep"), { recursive: true });
    writeFileSync(join(readOnly, "deep", "1.png"), "1");
    chmodSync(join(readOnly, "deep"), 0o555);
    chmodSync(join(shut, "deep"), 0o000);
    const failed = vi.fn();
    try {
      const path = await takeFile(project, "secret.txt", join(base, "secret.txt"), failed);
      expect(readdirSync(originals).sort()).toEqual([basename(shut), basename(path)].sort());
      expect(failed).toHaveBeenCalledOnce();
    } finally {
      chmodSync(join(shut, "deep"), 0o700);
    }
  });

  it("may be a folder", async () => {
    mkdirSync(join(base, "shots"));
    writeFileSync(join(base, "shots", "1.png"), "1");
    const path = await takeFile(project, "shots", join(base, "shots"), vi.fn());
    expect(readFileSync(join(path, "1.png"), "utf8")).toBe("1");
  });
});
