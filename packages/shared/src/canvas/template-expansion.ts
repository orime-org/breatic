// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * How a generation template becomes nodes, shared by the generate panel and
 * the agent (inner#1345): the template's structure, one node's defaults, which
 * nodes on a graph belong to one applied instance, the guide text node, and
 * the panel's own expansion.
 */

import { templateAnchor, templateNodeWords, type GenerationTemplate, type TemplateGenerateNode, type TemplateNodeKey } from "@shared/canvas/generation-templates.js";
import { templateStyleWords } from "@shared/canvas/template-styles.js";
import { t } from "@shared/i18n/index.js";
import {
  TEMPLATE_GUIDE_KEY,
  markedSegments,
  styleSegment,
  type CanvasProposal,
  type PromptSegment,
  type ProposalNode,
  type ProposalNodeType,
} from "@shared/types/canvas-proposal.js";
import type { GenerationNodeType } from "@shared/types/model-catalog.js";

/** A template's structure, by key. */
export interface TemplateSkeleton {
  id: string;
  anchor: TemplateNodeKey;
  nodes: ReadonlyMap<TemplateNodeKey, { role: "generate" | "source" | "written"; type: GenerationNodeType | "text"; resource?: string }>;
  edges: readonly { from: TemplateNodeKey; to: TemplateNodeKey; into?: string }[];
  /** `into`: the slot of its one fed node it goes into in place of the pool. */
  inputs: readonly { key: string; type: GenerationNodeType; feeds: readonly TemplateNodeKey[]; into?: string }[];
  steps: readonly string[];
}

/** One node of the graph a match reads. */
export interface TemplateGraphNode {
  id: string;
  type: ProposalNodeType;
  /**
   * Set on a non-anchor template node: which template and key it stands for,
   * and the id of the anchor of its instance when the tag names one (a
   * standalone node's always does).
   */
  tag?: { template: string; key: TemplateNodeKey; anchor?: string };
  /**
   * Set on a node given for one of a template's inputs: tagged by the agent,
   * or placed by the template on the canvas; with the id of the anchor of
   * its instance when the tag names one.
   */
  inputTag?: { template: string; input: string; anchor?: string };
  /** Whether the node keeps the template's mode and model; the caller decides. */
  keeps: boolean;
}

/** The graph a match reads: nodes by id, each node's incoming edges in order, and the slots each node's fills name. */
export interface TemplateGraph {
  nodes: ReadonlyMap<string, TemplateGraphNode>;
  incoming: ReadonlyMap<string, readonly { from: string; into?: string }[]>;
  /** Node id to slot param to the id of the node that fills it, with no edge between them. */
  fills?: ReadonlyMap<string, ReadonlyMap<string, string>>;
}

/** What one key matched. `unreached`: a node that left the template's settings stands in the way. */
export type TemplateKeyMatch =
  | { kind: "one"; node: string }
  | { kind: "missing" }
  | { kind: "many"; nodes: readonly string[] }
  | { kind: "unreached" };

/** What `matchTemplateInstance` found for one anchor. */
export interface TemplateInstanceMatch {
  /** Every non-anchor key. */
  keys: ReadonlyMap<TemplateNodeKey, TemplateKeyMatch>;
  /** The template edges the walk crossed. */
  walked: readonly { from: TemplateNodeKey; to: TemplateNodeKey; into?: string }[];
  /** Template edges whose two keys both matched a node, with no edge between those nodes. */
  unwired: readonly { from: TemplateNodeKey; to: TemplateNodeKey; into?: string }[];
  /** Input key to fed key to the node assigned there. */
  inputs: ReadonlyMap<string, ReadonlyMap<TemplateNodeKey, string>>;
  /** Inputs left without a node on a matched fed node. */
  unassigned: readonly { input: string; fed: TemplateNodeKey }[];
  /** For each missing key: nodes tagged with it, of its type, claimed by no instance. */
  candidates: ReadonlyMap<TemplateNodeKey, readonly string[]>;
}

/** What the panel hands `expandTemplate`. */
export interface TemplateExpansionInput {
  /** The anchor's index in the proposal. */
  anchorAt: number;
  /** The first index appended nodes take. */
  base: number;
  /** Input key to fed key to the index of the caller's node already given there. */
  inputs: ReadonlyMap<string, ReadonlyMap<TemplateNodeKey, number>>;
  /** Edges the caller already has, by index. */
  wired: readonly { fromIndex: number; toIndex: number }[];
  /** Template keys the caller reuses, to their index. */
  reuse: ReadonlyMap<TemplateNodeKey, number>;
  /** Whether to append the guide text node. */
  guide: boolean;
  /** The caller's indices that stand empty: an input given one of them still gets its note. */
  emptyNodes?: ReadonlySet<number>;
  /** The style picked from the template's style set (inner#1817). */
  style?: string;
}

/** The panel's expansion: nodes rewritten at the caller's indices, nodes appended from `base`, new edges. */
export interface TemplateExpansionResult {
  rewritten: ReadonlyMap<number, ProposalNode>;
  appended: readonly ProposalNode[];
  edges: CanvasProposal["edges"];
}

/**
 * A template's structure, by key.
 * @param template - The template.
 * @returns Its skeleton.
 * @throws {never} Never.
 */
export function templateSkeleton(template: GenerationTemplate): TemplateSkeleton {
  return {
    id: template.id,
    anchor: template.anchor,
    nodes: new Map(
      template.nodes.map((node) => [
        node.key,
        node.role === "source" ? { role: node.role, type: node.type, resource: node.resource } : { role: node.role, type: node.type },
      ]),
    ),
    edges: template.edges.map((edge) => ({ ...edge })),
    inputs: template.inputs.map((input) => ({
      key: input.key,
      type: input.type,
      feeds: input.feeds ?? [template.anchor],
      ...(input.into === undefined ? {} : { into: input.into }),
    })),
    steps: [...template.steps],
  };
}

/**
 * A generate node's params as the template sets them, its speakers named in
 * the creator's interface language from `canvas.template.<id>.speaker.<n>`:
 * a speaker's name is a default name, written in the language of whoever
 * applies the template (inner#2384).
 * @param template - The template.
 * @param node - One of its generate nodes.
 * @returns The params.
 */
export function templateNodeParams(template: GenerationTemplate, node: TemplateGenerateNode): Record<string, unknown> {
  const params = node.params ?? {};
  const speakers = params["speakers"];
  if (!Array.isArray(speakers)) return params;
  return {
    ...params,
    speakers: speakers.map((speaker: Record<string, unknown>, i) => ({ ...speaker, speaker: t(`canvas.template.${template.id}.speaker.${String(i + 1)}`) })),
  };
}

/**
 * One node with the template's defaults filled in. The template is a start,
 * not a lock: what was sent stays, and the template's params come along only
 * while the node keeps both the template's mode and model, the two they
 * belong to.
 * @param template - The template.
 * @param key - The node's key; undefined for the anchor.
 * @param sent - The node as sent.
 * @returns The node with mode, model, params and resource filled.
 * @throws {never} Never.
 */
export function templateNodeDefaults(template: GenerationTemplate, key: TemplateNodeKey | undefined, sent: ProposalNode): ProposalNode {
  const node = template.nodes.find((candidate) => candidate.key === (key ?? template.anchor));
  if (!node) return sent;
  if (node.role === "source") return { ...sent, resource: node.resource };
  // A text node holds words only (inner#1824, CAP-3).
  if (node.role === "written") return sent;
  const mode = sent.mode ?? node.mode;
  const model = sent.model ?? node.model;
  const keeps = mode === node.mode && model === node.model;
  const params = keeps ? { ...templateNodeParams(template, node), ...sent.params } : sent.params;
  return { ...sent, mode, model, ...(params === undefined ? {} : { params }) };
}

/**
 * Where a non-anchor key stands in its template (inner#1825): upstream,
 * reaching the anchor along template edges; downstream, reached from it; or
 * standalone, touched by no template edge. A template and its skeleton read
 * the same.
 * @param shape - The template or its skeleton.
 * @param shape.anchor - Its anchor key.
 * @param shape.edges - Its edges.
 * @param key - The key.
 * @returns Where it stands.
 * @throws {never} Never.
 */
export function keyStanding(
  shape: { readonly anchor: TemplateNodeKey; readonly edges: readonly { readonly from: TemplateNodeKey; readonly to: TemplateNodeKey }[] },
  key: TemplateNodeKey,
): "upstream" | "downstream" | "standalone" {
  if (!shape.edges.some((edge) => edge.from === key || edge.to === key)) return "standalone";
  const above = new Set<TemplateNodeKey>([shape.anchor]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const edge of shape.edges) {
      if (above.has(edge.to) && !above.has(edge.from)) {
        above.add(edge.from);
        grew = true;
      }
    }
  }
  return above.has(key) ? "upstream" : "downstream";
}

/**
 * Which nodes on a graph belong to the instance applied at one anchor.
 *
 * Every non-anchor key stands upstream of the anchor, downstream of it, or
 * beside it with no template edge (inner#1825). The walk starts at the
 * anchor and follows only the template's own edges, through nodes that keep
 * the template's settings: backwards for an upstream key, forwards for a
 * downstream one. A node is taken for a key only when it is wired where that
 * key is wired and carries its tag, and a standalone key takes the node whose
 * tag names this anchor, so a copy lying loose or a neighbouring instance is
 * never mistaken for this one.
 * @param skeleton - The template's structure.
 * @param graph - The graph.
 * @param anchor - The anchor's node id.
 * @returns The match.
 * @throws {never} Never.
 */
export function matchTemplateInstance(skeleton: TemplateSkeleton, graph: TemplateGraph, anchor: string): TemplateInstanceMatch {
  /**
   * A node's incoming edges, in order.
   * @param id - The node id.
   * @returns Its incoming edges.
   */
  const incoming = (id: string): readonly { from: string; into?: string }[] => graph.incoming.get(id) ?? [];
  const outgoingAt = new Map<string, string[]>();
  for (const [to, wires] of graph.incoming) {
    for (const wire of wires) outgoingAt.set(wire.from, [...(outgoingAt.get(wire.from) ?? []), to]);
  }
  /**
   * The nodes a node is wired into, in the graph's order.
   * @param id - The node id.
   * @returns Their ids.
   */
  const outgoing = (id: string): readonly string[] => outgoingAt.get(id) ?? [];
  /**
   * A key's node type in the template.
   * @param key - The key.
   * @returns Its type.
   */
  const typeOf = (key: TemplateNodeKey): ProposalNodeType | undefined => skeleton.nodes.get(key)?.type;
  /**
   * Whether a node carries this template's tag for a key, with the key's type.
   * @param id - The node id.
   * @param key - The key.
   * @returns Whether it does.
   */
  const isTagged = (id: string, key: TemplateNodeKey): boolean => {
    const node = graph.nodes.get(id);
    return node?.tag?.template === skeleton.id && node.tag.key === key && node.type === typeOf(key);
  };

  /**
   * Whether a key stands downstream of the anchor.
   * @param key - The key.
   * @returns Whether it does.
   */
  const isBelow = (key: TemplateNodeKey): boolean => key !== skeleton.anchor && keyStanding(skeleton, key) === "downstream";
  /**
   * Whether a key is touched by no template edge.
   * @param key - The key.
   * @returns Whether it is.
   */
  const isStandalone = (key: TemplateNodeKey): boolean => key !== skeleton.anchor && keyStanding(skeleton, key) === "standalone";
  /**
   * Whether a key is the anchor or reaches it along template edges.
   * @param key - The key.
   * @returns Whether it does.
   */
  const isAbove = (key: TemplateNodeKey): boolean => key === skeleton.anchor || keyStanding(skeleton, key) === "upstream";

  const keys = new Map<TemplateNodeKey, TemplateKeyMatch>();
  const at = new Map<TemplateNodeKey, string>([[skeleton.anchor, anchor]]);
  const walked: { from: TemplateNodeKey; to: TemplateNodeKey; into?: string }[] = [];
  const unwired: { from: TemplateNodeKey; to: TemplateNodeKey; into?: string }[] = [];
  /**
   * Whether the node settled for a key keeps the template's settings.
   * @param key - The key.
   * @returns Whether it does.
   */
  const keepsAt = (key: TemplateNodeKey): boolean => {
    const id = at.get(key);
    return id !== undefined && graph.nodes.get(id)?.keeps === true;
  };
  // Why a settled key's neighbours cannot be looked for at its node.
  const blocked = new Map<TemplateNodeKey, "missing" | "unreached">();
  if (!keepsAt(skeleton.anchor)) blocked.set(skeleton.anchor, "unreached");
  /**
   * A template edge as the match reports it.
   * @param edge - The edge.
   * @returns Its ends, and its into when it names one.
   */
  const crossing = (edge: TemplateSkeleton["edges"][number]): { from: TemplateNodeKey; to: TemplateNodeKey; into?: string } =>
    edge.into === undefined ? { from: edge.from, to: edge.to } : { from: edge.from, to: edge.to, into: edge.into };
  /**
   * Records what a key matched: the nodes found in rank order, else the given kind.
   * @param key - The key.
   * @param found - The nodes found for it, best first.
   * @param none - Its kind when none was found.
   */
  const record = (key: TemplateNodeKey, found: readonly string[], none: "missing" | "unreached"): void => {
    const first = found[0];
    if (first === undefined) {
      keys.set(key, { kind: none });
      blocked.set(key, none);
      return;
    }
    keys.set(key, found.length === 1 ? { kind: "one", node: first } : { kind: "many", nodes: found });
    at.set(key, first);
    if (!keepsAt(key)) blocked.set(key, "unreached");
  };
  /**
   * Settles a key once every key on the far end of its edges is settled: the
   * nodes tagged for it wired along any of those edges at an open node are
   * its match, each ranked by its earliest place among those nodes' incoming
   * (upstream) or outgoing (downstream) edges, then by the graph's node
   * order; open nodes without one make it missing; with every node blocked
   * it is unreached if any of them is, else missing.
   * @param key - The key.
   * @param edges - Its template edges: outgoing for an upstream key, incoming for a downstream one.
   * @param below - Whether the key is downstream.
   */
  const settle = (key: TemplateNodeKey, edges: readonly TemplateSkeleton["edges"][number][], below: boolean): void => {
    const near = new Map<string, number>();
    let open = false;
    let unreached = false;
    for (const edge of edges) {
      const through = below ? edge.from : edge.to;
      const status = blocked.get(through);
      if (status) {
        unreached ||= status === "unreached";
        continue;
      }
      open = true;
      walked.push(crossing(edge));
      // Whether it is wired along each of its edges is read after the walk.
      const id = at.get(through) as string;
      const ends = below ? outgoing(id) : incoming(id).map((wire) => wire.from);
      ends.forEach((end, place) => near.set(end, Math.min(near.get(end) ?? place, place)));
    }
    const found = [...graph.nodes.keys()]
      .filter((id) => near.has(id) && isTagged(id, key))
      .sort((one, other) => (near.get(one) as number) - (near.get(other) as number));
    record(key, found, !open && unreached ? "unreached" : "missing");
  };
  // The registry keeps a template's edges free of circles, so every key is
  // settled; a key on a circle is never ready and ends unreached below.
  const above = new Set([...skeleton.nodes.keys()].filter((key) => key !== skeleton.anchor && isAbove(key)));
  for (let progress = true; progress; ) {
    progress = false;
    for (const key of above) {
      const out = skeleton.edges.filter((edge) => edge.from === key && isAbove(edge.to));
      if (out.length === 0 || out.some((edge) => edge.to !== skeleton.anchor && !keys.has(edge.to))) continue;
      settle(key, out, false);
      above.delete(key);
      progress = true;
    }
  }
  const beneath = new Set([...skeleton.nodes.keys()].filter(isBelow));
  for (let progress = true; progress; ) {
    progress = false;
    for (const key of beneath) {
      const into = skeleton.edges.filter((edge) => edge.to === key);
      if (into.some((edge) => edge.from !== skeleton.anchor && !keys.has(edge.from))) continue;
      settle(key, into, true);
      beneath.delete(key);
      progress = true;
    }
  }
  for (const key of skeleton.nodes.keys()) {
    if (!isStandalone(key)) continue;
    record(key, [...graph.nodes.keys()].filter((id) => isTagged(id, key) && graph.nodes.get(id)?.tag?.anchor === anchor), "missing");
  }
  for (const key of skeleton.nodes.keys()) {
    if (key !== skeleton.anchor && !keys.has(key)) keys.set(key, { kind: "unreached" });
  }
  for (const edge of skeleton.edges) {
    const from = at.get(edge.from);
    const to = at.get(edge.to);
    // The end the walk looked from: the target of an upstream edge, the source of a downstream one.
    const through = isBelow(edge.to) ? edge.from : edge.to;
    if (from === undefined || to === undefined || blocked.has(through)) continue;
    if (!incoming(to).some((wire) => wire.from === from)) unwired.push(crossing(edge));
  }

  // Inputs go to nodes on each fed node that keeps the template: first a
  // node tagged for that input, wired in or filled into its slot here, one
  // tagged for this anchor before one tagged for another, so takes of one
  // template share it (design 8.6); a tagged node given to no fed node is
  // no fed node's input; then, in declaration order, the first wired node of the input's type
  // no other input has taken; then the node the fed node's fills name in the
  // input's slot.
  /**
   * The fed nodes of an input that the walk settled and that keep the template.
   * @param input - The input.
   * @returns Each fed key with its node id.
   */
  const fedNodes = (input: TemplateSkeleton["inputs"][number]): Array<[TemplateNodeKey, string]> =>
    input.feeds.flatMap((fed) => (keepsAt(fed) && !blocked.has(fed) ? [[fed, at.get(fed) as string] as [TemplateNodeKey, string]] : []));
  const inputs = new Map<string, Map<TemplateNodeKey, string>>();
  const taken = new Map<string, string>();
  /**
   * Assigns a node to an input on one fed node.
   * @param input - The input key.
   * @param fed - The fed key.
   * @param id - The node id.
   */
  const give = (input: string, fed: TemplateNodeKey, id: string): void => {
    inputs.set(input, (inputs.get(input) ?? new Map<TemplateNodeKey, string>()).set(fed, id));
    taken.set(id, input);
  };
  /**
   * Whether a node carries this template's tag for an input, with the input's type.
   * @param id - The node id.
   * @param input - The input.
   * @returns Whether it does.
   */
  const isInputTagged = (id: string, input: TemplateSkeleton["inputs"][number]): boolean => {
    const node = graph.nodes.get(id);
    return node?.inputTag?.template === skeleton.id && node.inputTag.input === input.key && node.type === input.type;
  };
  for (const input of skeleton.inputs) {
    for (const [fed, id] of fedNodes(input)) {
      const filled = input.into === undefined ? undefined : graph.fills?.get(id)?.get(input.into);
      const given = [...incoming(id).map((wire) => wire.from), ...(filled === undefined ? [] : [filled])].filter((from) => isInputTagged(from, input));
      const own = given.find((from) => graph.nodes.get(from)?.inputTag?.anchor === anchor) ?? given[0];
      if (own !== undefined) give(input.key, fed, own);
    }
  }
  /**
   * Whether a node may be given to an input: of its type, not one of this
   * template's own nodes, not tagged for another of its inputs, not taken.
   * @param from - The node id.
   * @param input - The input.
   * @returns Whether it may.
   */
  const free = (from: string, input: TemplateSkeleton["inputs"][number]): boolean => {
    const node = graph.nodes.get(from);
    if (!node || node.type !== input.type || node.tag?.template === skeleton.id || taken.has(from)) return false;
    return node.inputTag?.template !== skeleton.id;
  };
  // An input fed into several nodes is one piece of material: it is given
  // the node wired into all of them first, before inputs fed into one node
  // can take that node for themselves.
  for (const input of skeleton.inputs) {
    const fed = fedNodes(input).filter(([key]) => !inputs.get(input.key)?.has(key));
    if (fed.length < 2) continue;
    const [first, ...rest] = fed as [[TemplateNodeKey, string], ...Array<[TemplateNodeKey, string]>];
    const common = incoming(first[1])
      .map((wire) => wire.from)
      .find((from) => free(from, input) && rest.every(([, id]) => incoming(id).some((wire) => wire.from === from)));
    if (common !== undefined) for (const [key] of fed) give(input.key, key, common);
  }
  for (const input of skeleton.inputs) {
    for (const [fed, id] of fedNodes(input)) {
      if (inputs.get(input.key)?.has(fed)) continue;
      const wired = incoming(id).map((wire) => wire.from);
      const shared = [...(inputs.get(input.key)?.values() ?? [])].find((node) => wired.includes(node));
      const chosen = shared ?? wired.find((from) => free(from, input));
      if (chosen !== undefined) give(input.key, fed, chosen);
    }
  }
  // Material the agent put in a slot through fills has no edge to be found by.
  for (const input of skeleton.inputs) {
    if (input.into === undefined) continue;
    for (const [fed, id] of fedNodes(input)) {
      const named = graph.fills?.get(id)?.get(input.into);
      if (!inputs.get(input.key)?.has(fed) && named !== undefined && free(named, input)) give(input.key, fed, named);
    }
  }
  // An input fed only into nodes this apply places new has nowhere to be
  // wired yet but the anchor: it takes the first free node wired in there.
  for (const input of skeleton.inputs) {
    if (!input.feeds.every((fed) => keys.get(fed)?.kind === "missing")) continue;
    const chosen = incoming(anchor).map((wire) => wire.from).find((from) => free(from, input));
    if (chosen !== undefined) for (const fed of input.feeds) give(input.key, fed, chosen);
  }
  const unassigned = skeleton.inputs.flatMap((input) =>
    fedNodes(input).flatMap(([fed]) => (inputs.get(input.key)?.has(fed) ? [] : [{ input: input.key, fed }])),
  );

  /**
   * Whether a node stands where some instance's key would: for an upstream
   * key, wired into a node carrying the downstream key's tag, or into an
   * untagged node of the anchor's type where the anchor takes it; for a
   * downstream key, wired from such a node where it is wired from; for a
   * standalone key, tagged with an anchor on the graph.
   * @param id - The node id.
   * @param key - The key it is tagged with.
   * @returns Whether some instance claims it.
   */
  const claimed = (id: string, key: TemplateNodeKey): boolean => {
    /**
     * Whether a node stands for a key, or for the anchor as an untagged node of its type.
     * @param other - The node id.
     * @param as - The key.
     * @returns Whether it does.
     */
    const standsFor = (other: string, as: TemplateNodeKey): boolean => {
      const node = graph.nodes.get(other);
      if (!node) return false;
      if (as !== skeleton.anchor) return node.tag?.template === skeleton.id && node.tag.key === as;
      return node.tag === undefined && node.type === typeOf(skeleton.anchor);
    };
    if (isStandalone(key)) {
      const named = graph.nodes.get(id)?.tag?.anchor;
      return named !== undefined && graph.nodes.has(named);
    }
    if (isBelow(key)) return skeleton.edges.some((edge) => edge.to === key && incoming(id).some((wire) => standsFor(wire.from, edge.from)));
    return skeleton.edges.some((edge) => edge.from === key && outgoing(id).some((to) => standsFor(to, edge.to)));
  };
  const candidates = new Map<TemplateNodeKey, readonly string[]>();
  for (const [key, found] of keys) {
    if (found.kind !== "missing") continue;
    candidates.set(key, [...graph.nodes.keys()].filter((id) => isTagged(id, key) && !claimed(id, key)));
  }

  return { keys, walked, unwired, inputs, unassigned, candidates };
}

/** What a reference mark in a generate node's prompt can name: one of its inputs, or a template node wired into its pool. */
export type TemplateMarkTarget = { input: string } | { node: TemplateNodeKey };

/**
 * Every name a reference mark in one generate node's prompt binds to, in the
 * user's language: each input feeding the node's pool (one with `into`
 * goes into a slot instead), and each template node wired into its pool (an
 * edge naming no into goes into the pool, as a proposal edge without one
 * does), the anchor by the template's own name, which it is placed under.
 * @param template - The template.
 * @param key - The generate node's key.
 * @returns Name to the target it stands for.
 * @throws {never} Never.
 */
export function templateMarkTargets(template: GenerationTemplate, key: TemplateNodeKey): Map<string, TemplateMarkTarget> {
  /**
   * One of the template's strings in the user's language.
   * @param rest - The key under the template's locale entry.
   * @returns The string.
   */
  const text = (rest: string): string => t(`canvas.template.${template.id}.${rest}`);
  const targets = new Map<string, TemplateMarkTarget>();
  for (const input of template.inputs) {
    if (input.into === undefined && (input.feeds ?? [template.anchor]).includes(key)) targets.set(text(`input.${input.key}.name`), { input: input.key });
  }
  for (const edge of template.edges) {
    if (edge.to === key && (edge.into ?? "pool") === "pool") targets.set(text(edge.from === template.anchor ? "name" : `node.${edge.from}.name`), { node: edge.from });
  }
  return targets;
}

/**
 * The guide text node for a template with steps: the template's name, then
 * each step numbered, in the user's language.
 * @param template - The template.
 * @param anchorIndex - The anchor's index in the proposal.
 * @returns The node, or undefined for a template without steps.
 * @throws {never} Never.
 */
export function templateGuideNode(template: GenerationTemplate, anchorIndex: number): ProposalNode | undefined {
  if (template.steps.length === 0) return undefined;
  const name = t(`canvas.template.${template.id}.name`);
  const steps = template.steps.map((step, i) => `${String(i + 1)}. ${t(`canvas.template.${template.id}.step.${step}`)}`);
  return {
    role: "written",
    type: "text",
    name,
    prompt: [{ text: [name, ...steps].join("\n") }],
    templateNode: { template: template.id, key: TEMPLATE_GUIDE_KEY, anchor: anchorIndex },
  };
}

/**
 * The panel's expansion of a template around an anchor: every template node
 * and input the caller does not already have, wired as the template wires
 * them, with each generate node's prompt from the locale and every reference
 * mark bound by name to the node it stands for, a mark of an optional input
 * marked optional (inner#1811). An input that goes into a slot is wired there, or, when the caller's node for it holds material,
 * fills that slot instead with no edge and no note; a standalone node carries
 * the anchor's index in its tag.
 * @param template - The template.
 * @param input - What the caller already has.
 * @returns The expansion.
 * @throws {never} Never.
 */
export function expandTemplate(template: GenerationTemplate, input: TemplateExpansionInput): TemplateExpansionResult {
  const skeleton = templateSkeleton(template);
  /**
   * One of the template's strings in the user's language.
   * @param rest - The key under the template's locale entry.
   * @returns The string.
   */
  const text = (rest: string): string => t(`canvas.template.${template.id}.${rest}`);
  const appended: ProposalNode[] = [];
  /**
   * Appends a node.
   * @param node - The node.
   * @returns Its index in the proposal.
   */
  const append = (node: ProposalNode): number => appended.push(node) - 1 + input.base;

  const indexOf = new Map<TemplateNodeKey, number>([[template.anchor, input.anchorAt]]);
  const pending: Array<{ index: number; key: TemplateNodeKey }> = [];
  const reusedSources = new Map<number, ProposalNode>();
  for (const node of template.nodes) {
    if (node.key === template.anchor) continue;
    const reused = input.reuse.get(node.key);
    if (reused !== undefined) {
      indexOf.set(node.key, reused);
      if (node.role === "generate") pending.push({ index: reused, key: node.key });
      // Carries its path, so a reused one still empty is fetched again.
      else if (node.role === "source") reusedSources.set(reused, templateNodeDefaults(template, node.key, { role: "source", type: node.type, name: text(`node.${node.key}.name`) }));
      // A reused text node keeps what the user wrote in it (inner#1824, CAP-3).
      continue;
    }
    const base: ProposalNode = { role: node.role, type: node.type, name: text(`node.${node.key}.name`) };
    // A standalone node is tied to its instance by its anchor alone.
    const standalone = keyStanding(template, node.key) === "standalone";
    const templateNode = { template: template.id, key: node.key, ...(standalone ? { anchor: input.anchorAt } : {}) };
    const index = append({ ...templateNodeDefaults(template, node.key, base), templateNode });
    indexOf.set(node.key, index);
    // A new text node is given its words with the generate nodes' (inner#1824, CAP-3).
    if (node.role !== "source") pending.push({ index, key: node.key });
  }

  // Each input's node on each fed node: the caller's, else the one the caller
  // gave on another fed node, else one new empty node for all of them.
  const inputAt = new Map<string, Map<TemplateNodeKey, number>>();
  const fresh = new Set<string>();
  for (const one of skeleton.inputs) {
    const given = input.inputs.get(one.key);
    const fallback = one.feeds.map((fed) => given?.get(fed)).find((index) => index !== undefined);
    const index = fallback
      ?? append({ role: "source", type: one.type, name: text(`input.${one.key}.name`), templateNode: { template: template.id, key: one.key, input: true, anchor: input.anchorAt } });
    if (fallback === undefined) fresh.add(one.key);
    inputAt.set(one.key, new Map(one.feeds.map((fed) => [fed, given?.get(fed) ?? index])));
  }

  const edges: CanvasProposal["edges"] = [];
  const seen = new Set(input.wired.map((edge) => `${String(edge.fromIndex)}>${String(edge.toIndex)}`));
  /**
   * Adds an edge the caller does not have yet.
   * @param fromIndex - Where it starts.
   * @param toIndex - Where it ends.
   * @param into - Where on the target it goes.
   */
  const wire = (fromIndex: number, toIndex: number, into: string | undefined): void => {
    const pair = `${String(fromIndex)}>${String(toIndex)}`;
    if (fromIndex === toIndex || seen.has(pair)) return;
    seen.add(pair);
    edges.push(into === undefined ? { fromIndex, toIndex } : { fromIndex, toIndex, into });
  };
  /**
   * The caller's node holding material that an input is given on one fed
   * node: neither placed new nor standing empty.
   * @param one - The input.
   * @param key - The fed node's key.
   * @returns Its index, or undefined when the input still needs filling.
   */
  const heldAt = (one: TemplateSkeleton["inputs"][number], key: TemplateNodeKey): number | undefined => {
    const given = inputAt.get(one.key)?.get(key);
    return fresh.has(one.key) || given === undefined || input.emptyNodes?.has(given) === true ? undefined : given;
  };
  // Material given for an input into a slot fills that slot with no edge, as
  // a proposal's fills do; anything else is wired, into its slot or the pool.
  const filled = new Map<TemplateNodeKey, Record<string, number[]>>();
  for (const edge of skeleton.edges) wire(indexOf.get(edge.from) as number, indexOf.get(edge.to) as number, edge.into);
  for (const one of skeleton.inputs) {
    for (const fed of one.feeds) {
      const held = one.into === undefined ? undefined : heldAt(one, fed);
      if (one.into !== undefined && held !== undefined) filled.set(fed, { ...filled.get(fed), [one.into]: [held] });
      else wire(inputAt.get(one.key)?.get(fed) as number, indexOf.get(fed) as number, one.into ?? "pool");
    }
  }
  /**
   * The fills a node's slotted inputs give it.
   * @param key - The node's key.
   * @returns Its fills, or nothing when it has none.
   */
  const fillsOf = (key: TemplateNodeKey): Pick<ProposalNode, "fills"> => {
    const fills = filled.get(key);
    return fills === undefined ? {} : { fills };
  };

  // A mark of an optional input is marked optional (inner#1811).
  const optionalInputs = new Set(template.inputs.flatMap((one) => (one.optional === true ? [one.key] : [])));
  // A mark names its target in the user's language: an input feeding the
  // node, or a template node wired into its pool.
  /**
   * A generate node's words: its prompt, or its shots or dialogue lines when
   * it has them, each reference mark bound by name and the notes of its new
   * inputs on top of the prompt or of the first shot or line; a text node's
   * words as its prompt, with no note and no style.
   * @param key - The node's key.
   * @returns The prompt, the shots or the lines.
   */
  const wordsOf = (key: TemplateNodeKey): Pick<ProposalNode, "prompt" | "shots" | "lines"> => {
    const targets = templateMarkTargets(template, key);
    const notes = skeleton.inputs
      .filter((one) => one.feeds.includes(key) && heldAt(one, key) === undefined)
      .map((one): PromptSegment => ({ slot: { kind: "note", label: text(`input.${one.key}.note`) } }));
    /**
     * One locale string as segments, each reference mark bound by name.
     * @param rest - The key under the template's locale entry.
     * @returns The segments.
     */
    const bound = (rest: string): PromptSegment[] =>
      markedSegments(text(rest)).map((segment): PromptSegment => {
        const target = segment.slot?.kind === "asset" ? targets.get(segment.slot.label) : undefined;
        const index = target === undefined ? undefined : "input" in target ? inputAt.get(target.input)?.get(key) : indexOf.get(target.node);
        if (index === undefined) return segment;
        return target !== undefined && "input" in target && optionalInputs.has(target.input) ? { ref: index, optional: true } : { ref: index };
      });
    const words = templateNodeWords(template, key, input.style);
    if ("prompt" in words) {
      // The style's words are a paragraph of their own after the node's, carrying which style they are (inner#2196).
      const style: PromptSegment[] = words.style === undefined ? [] : [styleSegment(words.style, templateStyleWords(words.style))];
      return { prompt: [...notes, ...bound(words.prompt), ...style] };
    }
    if ("lines" in words) return { lines: words.lines.map((line, i) => ({ speaker: line.speaker, prompt: [...(i === 0 ? notes : []), ...bound(line.key)] })) };
    return { shots: words.shots.map((shot, i) => ({ duration: shot.seconds, prompt: [...(i === 0 ? notes : []), ...bound(shot.key)] })) };
  };

  const anchorNode = templateAnchor(template);
  const rewritten = new Map<number, ProposalNode>(reusedSources);
  const anchorBase: ProposalNode = { role: "generate", type: anchorNode.type, name: text("name") };
  rewritten.set(input.anchorAt, { ...templateNodeDefaults(template, undefined, anchorBase), ...wordsOf(template.anchor), ...fillsOf(template.anchor) });
  for (const { index, key } of pending) {
    const words = { ...wordsOf(key), ...fillsOf(key) };
    if (index >= input.base) {
      const at = index - input.base;
      appended[at] = { ...(appended[at] as ProposalNode), ...words };
    } else {
      const own = template.nodes.find((one) => one.key === key);
      const type = own?.role === "generate" ? own.type : anchorNode.type;
      const base: ProposalNode = { role: "generate", type, name: text(`node.${key}.name`) };
      rewritten.set(index, { ...templateNodeDefaults(template, key, base), ...words });
    }
  }

  if (input.guide) {
    const guide = templateGuideNode(template, input.anchorAt);
    if (guide) append(guide);
  }
  return { rewritten, appended, edges };
}
