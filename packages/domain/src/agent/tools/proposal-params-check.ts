// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Whether the values a proposal sets on a generation are ones the panel offers.
 */
import { asFilled, checkParamCombination, extractPromptText, PANEL_EDITOR_PARAM, type ProposalNode } from "@breatic/shared";

import type { ProposalVerdict } from "@domain/agent/tools/proposal-input.js";
import { fixOn, forcedWords, gateWords, refuse, type NodeLabel, type Refusal } from "@domain/agent/tools/proposal-refusals.js";
import { boxReason, slotSentence, spaced } from "@domain/agent/tools/proposal-routing.js";
import { gateHoldsOn, type ModelInfo, type ParamInfo } from "@domain/model-catalog/mode-catalog.js";
import { onStep } from "@domain/model-catalog/param-declaration.js";

/**
 * Whether a parameter is one only the user can fill, in the panel.
 *
 * Exported because two readings turn on it and they have to agree: a value
 * set here is refused, and the fixtures build their proposals to match.
 * Answered differently, a fixture the check would turn away is the thing the
 * cases are written against.
 * @param name - The parameter's name.
 * @param info - What the catalog says about it.
 * @returns True when the user fills it once the group is placed.
 * @throws {never} Never.
 */
export function theirsToFill(name: string, info: ParamInfo): boolean {
  return info.valuesFrom !== undefined || name === PANEL_EDITOR_PARAM;
}

/**
 * Why a number sits between two steps of its slider, or null when it is on one.
 *
 * The slider only stops on steps, so a value between two is one the panel
 * cannot show and, for a model that rounds, not the one it runs with.
 * @param key - The param name, quoted in the reason.
 * @param value - The number the proposal filled in, already within range.
 * @param info - The param as the catalog projects it.
 * @returns The reason, or null.
 */
function offStepReason(key: string, value: number, info: ParamInfo): string | null {
  const { min, max, step } = info;
  if (min === undefined || max === undefined || step === undefined || step <= 0) return null;
  if (onStep(value, min, step)) return null;
  return `"${key}" moves in steps of ${String(step)} from ${String(min)}, so it takes values from ${String(min)} to ${String(max)}, not ${String(value)}.`;
}

/**
 * The refusal for a parameter that something other than a value set here
 * fills: the node's shots, nothing at all, the user in the panel, or a node
 * on the canvas. Undefined for a parameter a proposal sets itself.
 * @param chosen - The model.
 * @param node - The node.
 * @param key - The parameter's name.
 * @param info - What the catalog says about it.
 * @param at - The node, as a fix names it.
 * @returns The refusal, or undefined.
 * @throws {never} Never.
 */
function placedElsewhere(chosen: ModelInfo, node: ProposalNode, key: string, info: ParamInfo, at: NodeLabel): Refusal | undefined {
  const leaveOut = fixOn(at, `leave "${key}" out of params.`);
  if (info.fromStoryboard === true) {
    return chosen.storyboard === undefined
      ? refuse("param-storyboard-other-mode", `"${key}" is set by shots, and "${chosen.name}" takes no shots in "${node.mode ?? ""}".`, leaveOut)
      : refuse("param-storyboard", `"${key}" is set by the node's shots.`, leaveOut);
  }
  // Asked before anything that tells the agent how the user fills a
  // value: a value the panel draws no control for is one nobody fills.
  if (info.noControl === true) {
    return refuse("param-no-control", `The panel draws no control for "${key}", so the user can neither see it nor change it.`, leaveOut);
  }
  if (theirsToFill(key, info)) {
    return info.valuesFrom !== undefined
      ? refuse("param-from-list", `"${key}" is picked from a list only ${info.valuesFrom} holds, so it cannot be written here; which one to pick goes in a note.`, leaveOut)
      : refuse("param-box", boxReason(chosen, node, key), leaveOut);
  }
  if (info.filledBySource !== true) return undefined;
  // Two ways that material arrives, and the sentence names the one this
  // model uses: through the pool an edge carries it, through a slot the
  // user clicks a node on the canvas. Said the other way round, it
  // sends the model off to wire an edge the panel never reads.
  // The catalog refuses a place on the canvas that names no kind it takes.
  const reached = spaced(slotSentence(chosen, node, info.accepts ?? "", info.fromReferencePool === true ? "pool" : key));
  return info.fromReferencePool === true
    ? refuse("param-pool", `"${key}" is the reference pool, which nodes reach and nothing set here does.${reached}`, leaveOut)
    : refuse("param-slot", `"${key}" is a slot for the user's own material, which nodes reach and nothing set here does.${reached}`, leaveOut);
}

/**
 * Judge the values a proposal filled in against what the model declares.
 *
 * The panel offers a control per parameter and that control is what a user
 * would have used; a value it would not have offered is one that reaches the
 * upstream unchecked.
 * @param chosen - The model the proposal picked, as the catalog projects it.
 * @param node - The node being judged.
 * @param at - The node, as a fix names it.
 * @param sent - The params the proposal sends; every one the node carries when not given.
 * @returns Whether every value stands, and which one does not.
 * @throws {never} Never.
 */
export function checkParams(chosen: ModelInfo, node: ProposalNode, at: NodeLabel, sent?: ReadonlySet<string>): ProposalVerdict {
  for (const [key, value] of Object.entries(node.params ?? {})) {
    if (sent !== undefined && !sent.has(key)) continue;
    const info = chosen.params[key];
    if (!info) {
      const settable = Object.entries(chosen.params).filter(([name, declared]) => placedElsewhere(chosen, node, name, declared, at) === undefined).map(([name]) => name);
      return refuse("param-undeclared", `"${chosen.name}" declares no ${key}. ${settable.length > 0 ? `The ones set here: ${settable.join(", ")}.` : "Nothing is set here."}`, fixOn(at, `leave "${key}" out of params.`));
    }
    const elsewhere = placedElsewhere(chosen, node, key, info, at);
    if (elsewhere !== undefined) return elsewhere;
    if (info.gate !== undefined && !gateHoldsOn(chosen, node.params ?? {}, info.gate)) {
      return refuse("param-gated-off", `"${key}" only counts while ${gateWords(info.gate ?? {})}, and this proposal leaves it off.`);
    }
    if (info.minLength !== undefined && typeof value === "string" && [...extractPromptText(value)].length < info.minLength) {
      return refuse("param-too-short", `"${key}" takes at least ${String(info.minLength)} character${info.minLength === 1 ? "" : "s"} once cleaned, and this one has ${String([...extractPromptText(value)].length)}.`);
    }
    const options = info.options ?? [];
    if (options.length > 0 && !options.some((offered) => offered === value)) {
      return refuse("param-option", `The control for "${key}" offers ${options.map((o) => JSON.stringify(o)).join(", ")}, not ${JSON.stringify(value)}.`);
    }
    if (info.min === undefined && info.max === undefined) continue;
    if (typeof value !== "number") {
      return refuse("param-not-number", `"${key}" takes a number, not ${JSON.stringify(value)}.`);
    }
    if ((info.min !== undefined && value < info.min) || (info.max !== undefined && value > info.max)) {
      return refuse("param-out-of-range", `"${key}" runs from ${String(info.min ?? "?")} to ${String(info.max ?? "?")}, and this one is ${String(value)}.`);
    }
    const offStep = offStepReason(key, value, info);
    if (offStep !== null) return refuse("param-off-step", offStep);
  }
  return { ok: true };
}

/**
 * Judge the values a proposal sends against the ones the model forces over them (inner#2496): a value sent now that
 * would never run is refused, all of them at once. A value the node keeps from before stands, since it comes back once
 * nothing forces it. A price is asked past this check, for the run applies the forced values itself.
 * @param chosen - The model the proposal picked.
 * @param node - The node being judged.
 * @param sent - The params the proposal sends; every one the node carries when not given.
 * @returns Whether every value sent runs as sent, and which ones do not.
 * @throws {never} Never.
 */
export function checkForced(chosen: ModelInfo, node: ProposalNode, sent?: ReadonlySet<string>): ProposalVerdict {
  const said = checkParamCombination({ params: chosen.params, forces: chosen.forces }, { ...node.params, ...asFilled(chosen.needs) }).flatMap((violation) =>
    violation.rule === "forced" && (sent === undefined || sent.has(violation.param)) ? [forcedWords(violation)] : []);
  return said.length > 0 ? refuse("param-forced", said.join(" ")) : { ok: true };
}
