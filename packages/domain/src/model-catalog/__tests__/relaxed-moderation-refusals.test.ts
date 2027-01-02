// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2496: a run with relaxed moderation on is refused with the setting to change named, and a user who keeps
 * changing the setting named gets to a run. Read as the submit reads it, through {@link inputRefusalFor}, with the
 * sources nobody picked yet left empty.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { findCatalogEntry, getFullModelConfig, inputRefusalFor, MODALITIES, violatesSourceRequirementForModel } from "../model-catalog.js";
import { restoreProcessEnv, useEnvWithKeys } from "./catalog-env.js";

type Params = Record<string, unknown>;
type Entry = NonNullable<ReturnType<typeof findCatalogEntry>>;
type Said = { reason?: string; relaxed?: string } | null;

beforeAll(() => {
  useEnvWithKeys(["ORIME_API_KEY"]);
});
afterAll(() => {
  restoreProcessEnv();
});

const FILE = "https://a.example/a";
const isSource = (spec: Entry["params"][string]): boolean => spec.fill === "canvas" || spec.fill === "pool";

/**
 * What a user can leave on a setting: its values, or for a source no file, one or two.
 * @param entry - The model.
 * @param param - The setting.
 * @returns The choices.
 */
function choices(entry: Entry, param: string): unknown[] {
  const spec = entry.params[param]!;
  if (isSource(spec)) return spec.type === "list" ? [undefined, [FILE], [FILE, FILE]] : [undefined, FILE];
  return [...(spec.values ?? [])];
}

/** What each run was answered: the walks below meet the same runs over and over. */
const answers = new Map<string, Promise<Said>>();

/**
 * Why the submit refuses a run.
 * @param model - The model.
 * @param params - Its settings.
 * @returns The refusal, or null.
 */
function refused(model: string, params: Params): Promise<Said> {
  const key = JSON.stringify([model, Object.entries(params).filter(([, value]) => value !== undefined).sort(([a], [b]) => (a < b ? -1 : 1))]);
  const answer = answers.get(key) ?? (inputRefusalFor(model, { params, prompt: "a fox" }) as Promise<Said>);
  answers.set(key, answer);
  return answer;
}

/**
 * Whether a run goes with a setting left as it is and a source beside it changed: the setting is then not what stops it.
 * @param entry - The model.
 * @param params - The run's settings.
 * @param kept - The setting.
 * @returns True when it does.
 */
async function runsKeeping(entry: Entry, params: Params, kept: string): Promise<boolean> {
  for (const name of Object.keys(entry.params).filter((one) => one !== kept && isSource(entry.params[one]!))) {
    for (const value of choices(entry, name)) if ((await refused(entry.name, { ...params, [name]: value })) === null) return true;
  }
  return false;
}

/**
 * Whether changing the setting each refusal names gets to a run: no value of a setting named leads to a refusal naming
 * none, and one of them runs or names another setting that does.
 * @param entry - The model.
 * @param params - The run's settings.
 * @param changed - The settings changed so far.
 * @returns What stops the user, or undefined once a run goes.
 */
async function stuck(entry: Entry, params: Params, changed: readonly string[] = []): Promise<string | undefined> {
  const said = await refused(entry.name, params);
  // With no source left, the submit's source check says which one to add.
  if (said === null) return undefined;
  if (said.relaxed === undefined) return `no setting named: ${String(said.reason)}`;
  if (changed.includes(said.relaxed)) return `${said.relaxed} named again: ${String(said.reason)}`;
  if (said.relaxed !== "references" && (await runsKeeping(entry, params, said.relaxed))) return `${said.relaxed} is not what stops it: ${String(said.reason)}`;
  const named = said.relaxed === "references" ? Object.keys(entry.params).filter((name) => entry.params[name]!.fill === "pool") : [said.relaxed];
  let runs = false;
  let last = `${said.relaxed} has no other value`;
  for (const name of named) {
    for (const value of choices(entry, name)) {
      if (JSON.stringify(value) === JSON.stringify(params[name])) continue;
      const next = await stuck(entry, { ...params, [name]: value }, [...changed, said.relaxed]);
      if (next !== undefined && !next.includes("named again") && !next.includes("no other value")) return next;
      if (next === undefined) runs = true;
      else last = next;
    }
  }
  return runs ? undefined : last;
}

const relaxedModels = (): Entry[] => MODALITIES.flatMap((modality) => getFullModelConfig(modality).models)
  .flatMap(({ name }) => findCatalogEntry(name) ?? []).filter((entry) => entry.params.relaxed_moderation !== undefined);

describe("relaxed moderation at the submit", () => {
  it("runs every model on its own defaults, in each mode, with only what the mode asks for", async () => {
    const models = relaxedModels();
    expect(models.length).toBeGreaterThan(20);
    const stopped: unknown[] = [];
    for (const entry of models) {
      for (const mode of [entry.mode].flat()) {
        const sources = Object.entries(entry.params).filter(([, spec]) => isSource(spec) && spec.optional !== true && (spec.modes === undefined || spec.modes.includes(mode)));
        const said = await refused(entry.name, { relaxed_moderation: true, ...Object.fromEntries(sources.map(([name, spec]) => [name, spec.type === "list" ? [FILE] : FILE])) });
        if (said !== null) stopped.push([entry.name, mode, said.relaxed]);
      }
    }
    // Its end frame is what the mode is for, so relaxed moderation is what the user turns off there.
    expect(stopped).toEqual([["kling-v4.0-image-to-video", "first_last", "end_image"]]);
  });

  it("names, for every refusal the switch adds, a setting whose change gets to a run", async () => {
    const found: string[] = [];
    let met = 0;
    for (const entry of relaxedModels()) {
      const read = Object.keys(entry.params).filter((name) => name !== "relaxed_moderation" && (isSource(entry.params[name]!) || entry.params[name]!.values !== undefined));
      let runs: Params[] = [{}];
      for (const name of read) runs = runs.flatMap((run) => choices(entry, name).map((value) => (value === undefined ? run : { ...run, [name]: value })));
      for (const run of runs) {
        if (violatesSourceRequirementForModel(entry.name, run) || (await refused(entry.name, run)) !== null) continue;
        const on = { ...run, relaxed_moderation: true };
        if ((await refused(entry.name, on)) === null) continue;
        met += 1;
        const why = await stuck(entry, on);
        if (why !== undefined) found.push(`${entry.name} ${JSON.stringify(run)}: ${why}`);
      }
    }
    expect(met).toBeGreaterThan(100);
    expect(found).toEqual([]);
  }, 120_000);
});
