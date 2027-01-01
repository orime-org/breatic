// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';

import { inputRefusalText, mediaRefusals, type InputRefusalShape, type MediaFacts, type MediaRefusal, type ModelEntry, type RefusalShown, type RunRoute } from '@breatic/shared';
import type { CreditEstimate, EstimateInput } from '@breatic/shared/pricing';

import { ownKeyCredit, useKeyPlan } from '@web/features/byok/byok-query';
import { asContentView, type NodeView } from '@web/data/yjs/node-view';
import { useTranslation } from '@web/i18n/use-translation';
import { creditEstimateText } from '@web/spaces/canvas/generate/credit-estimate-text';
import type { ReferenceRailItem } from '@web/spaces/canvas/generate/derive-references';

/** The route a run takes when the user names none: the cheapest upstream after its fee, equal prices by weight (inner#2160). */
const DEFAULT_ROUTE: RunRoute = { mode: 'default' };

/** What provider's rules say about one run as set up. */
export interface RunAnswer {
  /** What it would cost on the upstream its route would choose; undefined when no upstream here can price it. */
  estimate: CreditEstimate | undefined;
  /**
   * Why no upstream here that the route may use takes it (#1521); undefined while one does, when none is configured
   * (servability answers that), and until it resolves.
   */
  refusal: InputRefusalShape | undefined;
}

const NO_ANSWER: RunAnswer = { estimate: undefined, refusal: undefined };

/**
 * What one run as set up would cost on the upstream its route would choose, and why no upstream here takes it when
 * none does, asked of provider's rules for the model the way the server asks before it holds anything. One load of
 * the rules and one layout of the run answer both.
 *
 * The pricing entries carry the formula evaluator, so they load on first use
 * rather than with the page. The answer is dropped when the model or the run
 * changed while it was being worked out.
 * @param model - The selected model, or undefined when none is picked yet.
 * @param input - The run as it will be sent: params, prompt and known source lengths.
 * @param creditMultiplier - Credits per US cent, off the catalog.
 * @param route - How the run chooses its upstream, the same value its request carries.
 * @returns The estimate and the refusal; both undefined until they resolve, without a model, or when the rules do
 *   not parse.
 */
export function useRunAnswer(
  model: ModelEntry | undefined,
  input: EstimateInput,
  creditMultiplier: number,
  route: RunRoute = DEFAULT_ROUTE,
): RunAnswer {
  const [answer, setAnswer] = React.useState<RunAnswer>(NO_ANSWER);
  // The input and route are rebuilt on every render; their content is what the answer follows.
  const key = JSON.stringify({ input, route });

  React.useEffect(() => {
    if (!model) {
      setAnswer(NO_ANSWER);
      return undefined;
    }
    let current = true;
    const asked = JSON.parse(key) as { input: EstimateInput; route: RunRoute };
    void Promise.all([import('@breatic/provider/pricing'), import('@breatic/shared/pricing')])
      .then(async ([{ estimateCost, inputRefusal, parsePricingRules }, { creditEstimateOf, estimateForResults, prepareRunParams }]) => {
        const rules = parsePricingRules(model.pricing_rules);
        const prepared = prepareRunParams(model, asked.input);
        const [cost, refusal] = await Promise.all([
          estimateCost(rules, model.availability, prepared, asked.route),
          inputRefusal(rules, model.availability, prepared, asked.route),
        ]);
        // A run of several results is that many requests priced like one (inner#2037), a request making several on a
        // model that says so (inner#2370).
        const estimate = estimateForResults(creditEstimateOf(cost, creditMultiplier), asked.input.outputCount, model.outputs_per_run);
        return { estimate, refusal: refusal ?? undefined };
      })
      .then(
        (next) => {
          if (current) setAnswer(next);
        },
        () => {
          // Rules that do not parse leave the star with nothing and refuse
          // nothing; the server asks again before it holds anything. A formula
          // or condition the evaluator cannot run does not land here: provider
          // counts that upstream as refusing the run.
          if (current) setAnswer(NO_ANSWER);
        },
      );
    return () => {
      current = false;
    };
  }, [model, key, creditMultiplier]);

  return answer;
}

/** No node's file is known: an entry with no canvas beside it, whose files the server alone judges. */
const NO_NODES: readonly { data: NodeView }[] = [];

/**
 * What the canvas knows of the files its nodes show, for the limits a model sets on them (inner#2134).
 * @param nodes - The canvas's nodes.
 * @returns The facts by address.
 */
function factsOf(nodes: readonly { data: NodeView }[]): Record<string, MediaFacts> {
  return Object.fromEntries(nodes.flatMap((node) => {
    const view: { content?: string; width?: number; height?: number; duration?: number; sizeBytes?: number; mimeType?: string } | undefined = asContentView(node.data);
    return !view?.content
      ? []
      : [[view.content, { width: view.width, height: view.height, bytes: view.sizeBytes, mimeType: view.mimeType, duration: view.duration }]];
  }));
}

/** What an entry shows a run's files under, and speaks of as what runs it. */
export interface ShownFiles {
  /** The rows of its rail. */
  readonly references?: readonly Pick<ReferenceRailItem, 'mediaUrl' | 'sourceNodeName'>[];
  /** The slots it draws, each with its label. */
  readonly slots?: readonly { param: string; labelKey: string }[];
  /** The tool, or the way picked in it, where the entry shows no model. */
  readonly by?: RefusalShown['by'];
}

/** An entry that shows no file by a name of its own. */
const NOTHING_SHOWN: ShownFiles = {};

/**
 * What the user knows a file of the run as: the label of the slot it fills, or the name of its row in the rail.
 * @param file - The file refused.
 * @param shown - What the entry shows.
 * @param t - The translator.
 * @returns The name, or undefined when the entry shows none for it.
 */
function shownName(file: MediaRefusal, shown: ShownFiles, t: (key: string) => string): string | undefined {
  const { field, item } = file.media;
  const slot = shown.slots?.find((one) => one.param === field);
  if (slot !== undefined) return `${t(slot.labelKey)}${item === undefined ? '' : ` ${String(item)}`}`;
  return shown.references?.find((row) => row.mediaUrl === file.url)?.sourceNodeName;
}

/** What a generation entry shows and says about one run as set up. */
export interface RunCheck {
  /** What prints beside the star, or the short name of the payer's key; undefined until the estimate resolves. */
  creditText: string | undefined;
  /** On the payer's key (inner#1953), the full sentence its short name stands for; undefined on credits. */
  creditDetail: string | undefined;
  /** What a press says when no upstream here takes the run (#1521), in the user's language. */
  refusalText: string | undefined;
  /** The last refusal sentence rendered, for a click handler that reads it outside render. */
  latestRefusal: React.RefObject<string | undefined>;
}

/**
 * The estimate and the refusal of one run as set up, as a generation entry shows and says them.
 *
 * A model the project's payer runs on their own key (inner#1953) costs no credits, so the entry says whose key it
 * uses instead of a figure, and the refusal is asked of that one upstream with the availability counted on the
 * payer's keys: an upstream the deployment has no key for still answers it.
 * @param model - The selected model, or undefined when none is picked yet.
 * @param input - The run as it will be sent.
 * @param creditMultiplier - Credits per US cent, off the catalog.
 * @param projectId - The project the entry is in, whose key plan decides whose key runs it; empty or undefined reads
 *   none and prices on the default route.
 * @param nodes - The canvas's nodes, whose files are held to the model's limits before the press sends them; one not
 *   on a node is held to them by the server.
 * @param shown - What the entry shows the run's files under and speaks of as what runs it, which a refusal names them by.
 * @returns The estimate's text, the refusal sentence and a ref to the latest one.
 */
export function useRunCheck(
  model: ModelEntry | undefined,
  input: EstimateInput,
  creditMultiplier: number,
  projectId?: string,
  nodes: readonly { data: NodeView }[] = NO_NODES,
  shown: ShownFiles = NOTHING_SHOWN,
): RunCheck {
  // Read so both sentences follow an in-session language switch.
  const t = useTranslation();
  const project = projectId === '' ? undefined : projectId;
  const plan = useKeyPlan(project);
  const onKey = model === undefined ? undefined : plan.data?.models[model.name];
  const asked = React.useMemo(
    () => (model === undefined || onKey === undefined ? model : { ...model, availability: onKey.availability }),
    [model, onKey],
  );
  const upstream = onKey?.upstream;
  const route = React.useMemo<RunRoute>(
    () => (upstream === undefined ? DEFAULT_ROUTE : { mode: 'upstream', upstream }),
    [upstream],
  );
  const { estimate, refusal: refused } = useRunAnswer(asked, input, creditMultiplier, route);
  const facts = React.useMemo(() => factsOf(nodes), [nodes]);
  const file = refused || model === undefined ? undefined : mediaRefusals(model.params, input.params, facts)[0];
  const refusal = refused ?? file;
  const named = file === undefined ? undefined : shownName(file, shown, t);
  const refusalText = refusal === undefined || model === undefined ? undefined : inputRefusalText(refusal, model.display_name, { file: named || undefined, by: shown.by });
  const latestRefusal = React.useRef<string | undefined>(undefined);
  React.useEffect(() => {
    latestRefusal.current = refusalText;
  }, [refusalText]);
  let creditText: string | undefined;
  let creditDetail: string | undefined;
  if (onKey !== undefined) {
    ({ text: creditText, detail: creditDetail } = ownKeyCredit(plan.data?.payer ?? 'self', t));
  } else if (project === undefined || !plan.isPending) {
    // Nothing prints until the plan says whose key runs it, so a figure never flashes before "no credits". A plan
    // that failed to load prices on the platform key; the server still runs the call on the keys it resolves.
    creditText = estimate ? creditEstimateText(estimate, t) : undefined;
  }
  return { creditText, creditDetail, refusalText, latestRefusal };
}
