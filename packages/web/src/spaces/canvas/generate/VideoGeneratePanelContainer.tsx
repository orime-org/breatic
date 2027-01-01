// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { useQuery } from '@tanstack/react-query';
import type { OutputCount } from '@breatic/shared';
import * as React from 'react';

import {
  getPromptFragment,
  isNodeLocked,
  readCanvasGraph,
  removeEdge,
  setNodeMode,
  setNodeModel,
  runCanvasUndoBatch,
  setNodeOutputCount,
  setNodeParams,
  setNodeShots,
  type CanvasEdge,
  type CanvasUndoStep,
} from '@web/data/yjs/canvas-space';
import { checkAdd, strongestKind } from '@web/data/yjs/space-write';
import { docName } from '@web/data/yjs/manager';
import { useTextBodies } from '@web/data/yjs/use-text-body';
import {
  addStoryboardShot,
  enterStoryboardShots,
  readShots,
  removeStoryboardShot,
  retotalStoryboard,
  stepStoryboardShot,
  storyboardEntryKind,
  type StoryboardShotView,
} from '@web/data/yjs/node-storyboard';
import { useShots, useShotWords } from '@web/data/yjs/use-storyboard';
import { useCanvasContext } from '@web/spaces/canvas/canvas-context';
import { useTranslation } from '@web/i18n/use-translation';
import { LONG_TOAST_MS, toast } from '@web/lib/toast';
import { useCanvasSession, useCanvasSessionStore } from '@web/spaces/canvas/canvas-context';
import {
  finalModelOf,
  evaluateExecute,
  extractPromptText,
  storyboardSpec,
  type ExecuteVerdict,
  type ModelEntry,
  type ReferencePool,
  type ShotsChoice,
  type StoryboardSpec,
} from '@breatic/shared';
import { useRunCheck } from '@web/spaces/canvas/generate/use-credit-estimate';
import { useKeyPlan } from '@web/features/byok/byok-query';
import { panelModels } from '@web/spaces/canvas/generate/gateway-params';
import {
  CatalogGatedFrame,
  useOpenPanelNode,
} from '@web/spaces/canvas/generate/generate-panel-frame';
import {
  deriveReferences,
  type ReferenceRailItem,
} from '@web/spaces/canvas/generate/derive-references';
import {
  resolveModelSwitch,
  resolveParamsEdit,
} from '@web/spaces/canvas/generate/model-params';
import {
  filterAvailableModes,
  resolveModeSwitch,
} from '@web/spaces/canvas/generate/mode-selection';
import {
  asContentView,
  type ContentNodeView,
  type NodeRef,
} from '@web/data/yjs/node-view';
import {
  PromptEditor,
  type PromptEditorHandle,
  useEndFullscreenEditor,
} from '@web/spaces/canvas/generate/PromptEditor';
import { promptFullscreenTitle } from '@web/spaces/canvas/generate/prompt-fullscreen-title';
import { AddShotRow, ShotList, addBlockedKey, nextOpenShot } from '@web/spaces/canvas/generate/storyboard-controls';
import { mentionedSourceIds } from '@web/spaces/canvas/generate/fragment-prompt';
import { shotsOn, storyboardRun, totalOf } from '@web/spaces/canvas/generate/storyboard-run';
import { VideoGeneratePanel } from '@web/spaces/canvas/generate/VideoGeneratePanel';
import {
  VIDEO_MODE_OPTIONS,
} from '@web/spaces/canvas/generate/video-mode-options';
import { allGenerationModels, modelsForModality } from '@web/spaces/canvas/generate/modality-buckets';
import { slotForPurpose, slotRefusalKey } from '@web/spaces/canvas/generate/slots';
import { useEndPickWhenSlotGone } from '@web/spaces/canvas/generate/use-end-pick-when-slot-gone';
import { useStyleSlot } from '@web/spaces/canvas/generate/use-style-slot';
import { styleSlotsFor } from '@web/spaces/canvas/generate/style-slot';
import { mentionedReferenceUrls, missingReferenceKind, poolCounts, poolKindOf } from '@web/spaces/canvas/generate/reference-urls';
import { useReferenceKinds } from '@web/spaces/canvas/generate/use-reference-kinds';
import {
  videoMissing,
  VIDEO_SLOTS,
} from '@web/spaces/canvas/generate/video-slots';
import type { VideoSlot } from '@web/spaces/canvas/generate/video-slots';
import { clearSlot } from '@web/spaces/canvas/generate/slot-write';
import { videoEstimateInput } from '@web/spaces/canvas/generate/video-task-payload';
import { videoPromptText, videoTaskRequest } from '@web/spaces/canvas/generate/node-task-request';
import {
  buildVideoPanelViewModel,
  nodeVideoMode,
  selectVideoModeModels,
  type VideoGenMode,
} from '@web/spaces/canvas/generate/video-panel-view-model';
import { evaluateNodeGate } from '@web/spaces/canvas/node-gate';
import { warnNodeGate } from '@web/spaces/canvas/node-gate-toast';
import { modelCatalogQuery } from '@web/data/model-catalog-query';
import { validDraft } from '@web/data/yjs/node-view';
import { DraftFinalStrip } from '@web/spaces/canvas/generate/DraftFinalStrip';
import { useContentStable } from '@web/lib/use-content-stable';
import { useGenerateSubmitState } from '@web/spaces/canvas/generate/use-generate-submit-state';
import {
  isGenerating,
  submitGeneration,
  useGenerating,
} from '@web/spaces/canvas/generate/submit-generation';
import { PromptNotUsedNotice } from '@web/spaces/canvas/generate/PromptNotUsedNotice';
import { useApplyTemplate, useTemplateStyleActions, type PlaceTemplate } from '@web/spaces/canvas/generate/use-apply-template';

/**
 * For the reference derivation that deliberately wants no body text. Shared so
 * it does not allocate a map per call. Not frozen — `ReadonlyMap` is a
 * compile-time view and `Object.freeze` would not stop `.set()` on a Map
 * anyway; nothing downstream writes to it, and the type says they may not.
 */
const EMPTY_TEXT: ReadonlyMap<string, string> = new Map();

/**
 * What a shot box reports its words and mentions to: nobody, since they are
 * read off its fragment at submit.
 */
function IGNORE(): void {
  // Nothing to do.
}

/**
 * How a model takes shots in a mode, whatever the node's Shots choice.
 * @param entry - The model.
 * @param mode - The mode.
 * @returns Its storyboard spec, undefined where it takes none.
 */
function specOf(entry: ModelEntry | undefined, mode: string): StoryboardSpec | undefined {
  return entry ? storyboardSpec(entry.params, mode) : undefined;
}

interface VideoGeneratePanelContainerProps {
  /** Live canvas node views (target + reference sources). */
  nodes: ReadonlyArray<NodeRef>;
  /** Live canvas edges (incoming = references). */
  edges: ReadonlyArray<CanvasEdge>;
  /** Project the canvas space belongs to. */
  projectId: string;
  /** Canvas space id. */
  spaceId: string;
  /**
   * Who made the newest document write, read at the moment it is needed.
   *
   * A function rather than a value: this panel reacts to a document change
   * inside an effect, and effects run child-first — a value mirrored by the
   * canvas above would still be the previous write's author on the very
   * commit that ends a pick.
   */
  getLastWriteWasLocal: () => boolean;
  /** Places a picked template around the node (inner#1345), as `CanvasSpace` places a proposal. */
  placeTemplate: PlaceTemplate;
}

/**
 * Inner panel body — mounted only while the panel is open, so its catalog query
 * and the collaborative prompt editor come and go with the node.
 * @param root0 - Component props.
 * @param root0.nodeId - The node whose video Generate panel is open.
 * @param root0.nodes - Live canvas node views.
 * @param root0.edges - Live canvas edges.
 * @param root0.projectId - Project id.
 * @param root0.spaceId - Canvas space id.
 * @param root0.getLastWriteWasLocal - Reads who made the newest document write.
 * @param root0.placeTemplate - Places a picked template around the node.
 * @returns The video Generate panel.
 */
function VideoGeneratePanelBody({
  nodeId,
  nodes,
  edges,
  projectId,
  spaceId,
  getLastWriteWasLocal,
  placeTemplate,
}: VideoGeneratePanelContainerProps & {
  nodeId: string;
}): React.JSX.Element {
  const t = useTranslation();
  const closeActivePanel = useCanvasSession((s) => s.closeActivePanel);
  const { caretProvider } = useCanvasContext();

  const { data: catalog } = useQuery(modelCatalogQuery());
  // A template's nodes can run in other node types than the panel's.
  const templateModels = React.useMemo(() => allGenerationModels(catalog), [catalog]);
  // `?? []` is pure defence now: since #1966 this body mounts only inside
  // `CatalogGatedFrame`, which withholds it until the query has data. Once
  // resolved, modelsApi.list() has run the response through
  // sanitizeModelCatalog, so catalog.video is a guaranteed ModelEntry[].
  const models = React.useMemo(() => modelsForModality(catalog, 'video'), [catalog]);
  const { data: keyPlan } = useKeyPlan(projectId);

  const {
    promptText,
    promptTextRef,
    onPromptChange,
    promptEditorRef,
  } = useGenerateSubmitState();
  // The press lives in the run-once registry, so a reopened panel still
  // shows it waiting (inner#1490).
  const isSubmitting = useGenerating(spaceId, nodeId);

  // The ids the prompt `@`-mentions right now. Kept in a ref rather than in
  // state because the only reader is the click handler: re-rendering the panel
  // on every keystroke that touches a chip would buy nothing, and reading the
  // ref at click time is what makes the submit send exactly what the prompt
  // says at that instant (#1927). A text chip substitutes its source's words
  // inside the serialized prompt and needs none of this; an image chip becomes
  // a model input, and that is what these ids are for.
  const atMentionedRef = React.useRef<string[]>([]);
  // The state copy is for the estimate, which prices the images the run sends; it changes only when the picks do.
  const [atMentioned, setAtMentioned] = React.useState<readonly string[]>([]);
  const handleAtMentionsChange = React.useCallback((sourceIds: string[]) => {
    atMentionedRef.current = sourceIds;
    setAtMentioned((was) => (was.join('\n') === sourceIds.join('\n') ? was : sourceIds));
  }, []);

  // The mode lives on the NODE, not in panel state: the switch is
  // collaborative, so a mode someone else picked has to show up here, and
  // reopening the panel has to land where it was left.
  // The modes this deployment can serve (#1951). Memoized on [models] alone:
  // it flows into two React.memo components, and a freshly-filtered array
  // would defeat both on every frame of a node drag — the same reason
  // `stableModels` below exists. Also why it is not a view-model field.
  const availableModes = React.useMemo(
    () => filterAvailableModes(VIDEO_MODE_OPTIONS, models),
    [models],
  );
  const mode = nodeVideoMode(nodes, nodeId, availableModes);

  // Read during render: `getPromptFragment` is a synchronous document read with
  // no side effect. Each mode keeps its own prompt (#2218), so a mode switch
  // binds the editor to that mode's words. Null means the node has no seeded
  // prompt for this mode (see getPromptFragment) — the panel then renders without a prompt
  // editor rather than minting a fragment behind the user's back.
  const fragment = React.useMemo(
    () => getPromptFragment(projectId, spaceId, nodeId, mode),
    [projectId, spaceId, nodeId, mode],
  );

  // A referenced text node's body is a shared fragment the node view does not
  // carry (#1774), so the panel follows the ones it can reference. This is the
  // only source of what a text reference SAYS: the rail's previews read it,
  // and the editor's reference pool — which is what the prompt serializer
  // substitutes a text chip with at execute time — is built from it. Without
  // it every text chip would serialize to nothing.
  //
  // "The ones it can reference" is literal, BY CONSTRUCTION: the ids come off
  // `deriveReferences` itself, the only consumer of the map this feeds, so the
  // two sets cannot drift. Following every text node on the board instead
  // would attach observers to all of them and rebuild this on every keystroke
  // anyone types anywhere.
  const textNodeIds = React.useMemo(
    () => [
      ...new Set(
        // Empty map on purpose: this call wants the ROWS (which sources, of
        // what type), and what they say is the very thing being subscribed to
        // below. It has to be said out loud — the parameter is required
        // precisely so that omitting it can never be an accident.
        deriveReferences(nodeId, nodes, edges, EMPTY_TEXT)
          .filter((row) => row.sourceNodeType === 'text')
          .map((row) => row.sourceNodeId),
      ),
    ],
    [nodeId, nodes, edges],
  );
  const textById = useTextBodies(projectId, spaceId, textNodeIds);
  const vm = React.useMemo(
    () =>
      buildVideoPanelViewModel({ nodeId, nodes, edges, models, mode, textById, keyPlan }),
    [nodeId, nodes, edges, models, mode, textById, keyPlan],
  );
  // The node's shots, shown and sent only on Multi-shot: `spec` is defined
  // there alone, for a model that takes shots in this mode. Keyed on the
  // catalog entry and two strings, so a canvas change leaves it as it is and
  // the memoized panel below bails.
  const spec = React.useMemo(
    () => (vm.shots === 'multi' ? specOf(vm.modelEntry, mode) : undefined),
    [vm.shots, vm.modelEntry, mode],
  );
  const total = totalOf(spec, vm.params);
  // A fresh list only when a shot is added, removed, brought back or given
  // other seconds; words typed in a shot leave it as it is (`useShots`).
  const shots = useShots(projectId, spaceId, nodeId);

  // The shot whose box is open (#1201): the first when Multi-shot shows, then
  // the one the user opens or adds, kept by `nextOpenShot` across every
  // change to the list. Leaving Multi-shot forgets it, so coming back opens
  // the first shot again.
  const [openedShot, setOpenedShot] = React.useState<string | null>(null);
  const [seenShots, setSeenShots] = React.useState(shots);
  if (shots !== seenShots) setSeenShots(shots);
  const nextShot = spec && shots ? nextOpenShot(seenShots ?? [], shots, openedShot) : null;
  if (nextShot !== openedShot) setOpenedShot(nextShot);
  const expandedShot = nextShot ?? '';
  const expandedShotRef = React.useRef(expandedShot);
  expandedShotRef.current = expandedShot;
  const shotEditors = React.useRef(new Map<string, PromptEditorHandle>());
  // Set by the user's own open, add or remove, and spent once that shot's
  // box is shown; a collaborator's change never moves the caret.
  const focusOnOpen = React.useRef(false);
  React.useEffect(() => {
    if (!focusOnOpen.current) return;
    focusOnOpen.current = false;
    shotEditors.current.get(expandedShot)?.focus();
  }, [expandedShot]);
  const onExpandShot = React.useCallback((shotId: string) => {
    focusOnOpen.current = true;
    setOpenedShot(shotId);
  }, []);
  // The rail refuses a row the prompt cannot take itself (#1966), so this
  // only routes the insert: the open shot's box, else the main prompt. A chip
  // put into a closed shot would arrive where the user cannot see it. Shot
  // boxes are mounted only on Multi-shot and leave the map when
  // they unmount.
  const insertTarget = React.useCallback(
    (): PromptEditorHandle | null =>
      shotEditors.current.get(expandedShotRef.current) ?? promptEditorRef.current,
    [promptEditorRef],
  );
  const handleInsertReference = React.useCallback(
    (item: ReferenceRailItem) => insertTarget()?.insertReference(item),
    [insertTarget],
  );
  // The camera picker writes where the rail would, by the same order.
  const handleInsertCameraCommands = React.useCallback(
    (text: string) => insertTarget()?.insertText(text),
    [insertTarget],
  );
  const references = vm.references;

  // Every write-callback re-derives from live Yjs at click time instead of
  // reading the render closure: that closure goes stale the moment a
  // collaborator edits the node, and building a task or a param write off it
  // would clobber their edit. The MODE is re-read too — a collaborator can
  // switch it between this render and the click, and it decides both the model
  // and whether the submission needs a source.
  const freshVm = React.useCallback(
    (atMentionedSourceIds?: ReadonlySet<string>) => {
      const graph = readCanvasGraph(projectId, spaceId);
      return buildVideoPanelViewModel({
        nodeId,
        nodes: graph.nodes,
        edges: graph.edges,
        models,
        mode: nodeVideoMode(graph.nodes, nodeId, availableModes),
        atMentionedSourceIds,
        // Empty on purpose. What a text reference SAYS never travels through
        // here: the prompt string is serialized by the editor from its own
        // reference pool, and nothing this call site's readers touch is
        // derived from a text body. Filling it in would read every text body
        // on the board on every click for a field nobody downstream looks at.
        // Stated rather than omitted — the parameter is required so that
        // leaving it out cannot be an oversight.
        textById: EMPTY_TEXT,
        keyPlan,
      });
    },
    [projectId, spaceId, nodeId, models, availableModes, keyPlan],
  );

  const onPickTemplate = useApplyTemplate(projectId, spaceId, nodeId, templateModels, placeTemplate);
  const templateStyleActions = useTemplateStyleActions(projectId, spaceId, nodeId);

  /**
   * The node's live content view, or undefined when the node is gone or is not
   * a content node. Read fresh at click time for the same reason freshVm is: a
   * collaborator may have changed the model or the per-model records since
   * this render.
   * @returns The node's content view, or undefined.
   */
  const freshContent = React.useCallback((): ContentNodeView | undefined => {
    const graph = readCanvasGraph(projectId, spaceId);
    return asContentView(graph.nodes.find((n) => n.id === nodeId)?.data);
  }, [projectId, spaceId, nodeId]);

  // Stable identities for the memoized children: the view model rebuilds on
  // every canvas mutation, so a freshly-filtered array or a rebuilt params
  // object would defeat their React.memo on each frame of any node drag.
  const stableModels = React.useMemo(
    () => panelModels(selectVideoModeModels(models, mode), keyPlan),
    [models, mode, keyPlan],
  );
  // Content-stable because the panel below is memoized and the view model
  // rebuilds on every canvas mutation.
  const stableParams = useContentStable(vm.params);
  // References change identity on every derive; key the memo on their CONTENT
  // (a small array — a stringify key is cheap and exact), or the rail's memo
  // would be defeated on every frame of any node drag.
  const stableReferences = useContentStable(references);
  // The submit serializes shots itself and needs what each text chip says:
  // the latest rows the editors were handed.
  const referencesRef = React.useRef(stableReferences);
  referencesRef.current = stableReferences;
  // A media chip's words follow the pool, and a new record on every derive
  // would rebuild the prompt slot each time the canvas moves.
  const stableMentionTokens = useContentStable(vm.mentionTokens);
  // What Multi-shot sends, read as the click reads it: the shots written into the prompt. Words typed in a shot
  // change it (`useShotWords`).
  const shotWords = useShotWords(projectId, spaceId, nodeId);
  const shotRun = React.useMemo(
    () => (spec && shots ? storyboardRun(spec, shots, total, stableReferences, stableMentionTokens) : undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `shotWords` is the signal that the shots' words changed.
    [spec, shots, total, stableReferences, stableMentionTokens, shotWords],
  );
  // The run as the click sends it: no prompt for a model taking none, the shots on Multi-shot, else the main
  // prompt. Priced, and asked why no upstream here takes it (#1521), for the button and the click.
  const sentPrompt = !vm.promptRequired ? '' : (shotRun?.writtenPrompt ?? promptText);
  // Priced with the images the run sends, read as the submit reads them: the main prompt's `@` off Multi-shot, every
  // shot's on it.
  const estimateMentioned = spec ? (shots ?? []).flatMap((shot) => mentionedSourceIds(shot.prompt, vm.references)) : atMentioned;
  const estimateUrls = mentionedReferenceUrls({ references: vm.references, atMentioned: new Set(estimateMentioned), nodes });
  const estimateInput = videoEstimateInput({ ...vm, referenceUrls: estimateUrls }, extractPromptText(sentPrompt));
  const { creditText, creditDetail, refusalText, latestRefusal } = useRunCheck(vm.modelEntry, estimateInput, catalog?.credit_multiplier ?? 1, projectId, nodes, {
    references: vm.references.filter((row) => estimateMentioned.includes(row.sourceNodeId)),
    slots: vm.slots.map((slot) => VIDEO_SLOTS[slot]),
  });
  // The picked slot URLs are a fresh object per view-model build, on the same
  // terms as the references above — at most one short string per slot, so a
  // stringify key is cheap and exact. Before the slots were collected into one
  // object the panel got a plain string and bailed on its own; keying on the
  // content keeps that.
  const stableSlotUrls = useContentStable(vm.slotUrls);
  // The display URLs are a second object rebuilt just as often, so they need
  // the same treatment: one unstable prop is enough to make both memos below
  // re-render on every frame of a drag.
  const stableSlotThumbnails = useContentStable(vm.slotThumbnails);
  const stableStyleImages = useContentStable(vm.styleImages);
  // What a press on a param a forced value holds says (a draft holds 480p, inner#2410). Its sentences are read by
  // value here, so a locale switch rebuilds them.
  const lockedSentences = Object.fromEntries(Object.entries(vm.lockedBy).map(([param, force]) => [param, t(`canvas.generatePanel.force.${force.id}`)]));
  const stableLocked = useContentStable(lockedSentences);
  // The draft the node shows, which the strip at the top makes a final of (inner#2410).
  const nodeDraft = useContentStable(validDraft((nodes.find((n) => n.id === nodeId)?.data as { draft?: unknown } | undefined)?.draft));
  // The final model the draft names, a draft written before drafts named theirs being a Seedance 2.5 one (inner#2425).
  const finalModel = nodeDraft === undefined ? undefined : catalog?.video.find((m) => m.name === finalModelOf(nodeDraft));
  const validDays = catalog?.draft_valid_days;
  const creditMultiplier = catalog?.credit_multiplier ?? 1;

  const onSelectModel = React.useCallback(
    (modelId: string) => {
      const picked = models.find((m) => m.name === modelId);
      if (!picked) {
        // The catalog refetched and dropped this model between render and
        // click — say so rather than silently ignore the selection.
        toast.error(t('canvas.generatePanel.modelUnavailable'));
        return;
      }
      const graph = readCanvasGraph(projectId, spaceId);
      // Record the pick under the mode that is ACTIVE right now, so a later
      // switch back to it restores this model rather than the default, and
      // give the picked model its OWN params rather than the outgoing
      // model's (#1948).
      const { params, paramsByModel } = resolveModelSwitch(freshContent(), picked);
      const liveMode = nodeVideoMode(graph.nodes, nodeId, availableModes);
      // On Multi-shot the shots follow the new model's total, in the same undo
      // step as the switch.
      const pickedSpec = freshContent()?.multiShot === true ? specOf(picked, liveMode) : undefined;
      // One write for the size cap: the switch and the re-split shots both
      // edit fields of the node.
      runCanvasUndoBatch(projectId, spaceId, { kind: 'edit' }, () => {
        setNodeModel(projectId, spaceId, nodeId, liveMode, modelId, paramsByModel);
        if (pickedSpec) retotalStoryboard(projectId, spaceId, nodeId, totalOf(pickedSpec, params));
      });
    },
    [models, availableModes, projectId, spaceId, nodeId, freshContent, t],
  );

  const onToggleMode = React.useCallback(
    (next: string) => {
      // The picker only ever offers modes from VIDEO_MODE_OPTIONS, so the cast
      // narrows a string the component types loosely (one picker serves both
      // panels) back to what this one offers.
      const target = next as VideoGenMode;
      // Read the node fresh — a collaborator may have changed its per-mode
      // model memory or its params since this render — and write the switch in
      // one transaction.
      const { model, paramsByModel } = resolveModeSwitch(
        freshContent(),
        target,
        models,
      );
      // Never persist an empty model: the resolver pairs one with an empty
      // record set, and writing that clobbers the node's stored model AND
      // every model's records, not just the incoming one's.
      //
      // Unreachable since #1951 — the picker only offers modes this
      // deployment serves, so the target always resolves a model, and a
      // modality that serves none does not open a panel at all. Kept as
      // defence against a layer above breaking.
      if (!model) return;
      // On Multi-shot the shots follow the target model's total, laid out as two
      // when there are none, in the same step as the switch.
      const targetSpec = freshContent()?.multiShot === true ? specOf(models.find((m) => m.name === model), target) : undefined;
      const kind = targetSpec ? strongestKind('edit', storyboardEntryKind(projectId, spaceId, nodeId)) : 'edit';
      runCanvasUndoBatch(projectId, spaceId, { kind }, () => {
        setNodeMode(projectId, spaceId, nodeId, target, model, paramsByModel);
        if (targetSpec) {
          enterStoryboardShots(projectId, spaceId, nodeId, totalOf(targetSpec, paramsByModel[model] ?? {}));
        }
      });
    },
    [models, projectId, spaceId, nodeId, freshContent],
  );

  const onChangeParams = React.useCallback(
    (partial: object) => {
      // The edit lands on the record of the model it was made on, so coming
      // back to that model finds it (#1948).
      // freshVm().model is the RESOLVED model — the one whose controls the
      // user just used. The node's stored model can be absent (a node created
      // moments ago) or no longer offered under this mode, and keying the
      // record on that would write the edit where the panel never reads it.
      const live = freshVm();
      const paramsByModel = resolveParamsEdit(
        freshContent(),
        partial,
        live.model,
      );
      // A new total re-splits the shots on Multi-shot; otherwise they are not
      // showing and stay as they are. One gesture, so one undo takes back both.
      const liveSpec = shotsOn(live);
      const next = liveSpec?.totalParam === undefined
        ? undefined
        : (partial as Record<string, unknown>)[liveSpec.totalParam];
      // Re-splitting the shots only rewrites their seconds, an edit.
      runCanvasUndoBatch(projectId, spaceId, { kind: 'edit' }, () => {
        setNodeParams(projectId, spaceId, nodeId, paramsByModel);
        if (typeof next === 'number') retotalStoryboard(projectId, spaceId, nodeId, next);
      });
    },
    [projectId, spaceId, nodeId, freshVm, freshContent],
  );

  const onChangeOutputCount = React.useCallback(
    (count: OutputCount): void => setNodeOutputCount(projectId, spaceId, nodeId, count),
    [projectId, spaceId, nodeId],
  );

  // Shot writes. Each reads the model and the total off live Yjs at click
  // time, for the reason the other writes do: a collaborator may have
  // switched either since this render.
  const liveShots = React.useCallback(() => {
    const live = freshVm();
    const liveSpec = shotsOn(live);
    return { spec: liveSpec, total: totalOf(liveSpec, live.params) };
  }, [freshVm]);
  const onAddShot = React.useCallback(() => {
    const { spec: liveSpec, total: liveTotal } = liveShots();
    const added = liveSpec ? addStoryboardShot(projectId, spaceId, nodeId, liveTotal, liveSpec.maxShots) : null;
    // A shot the user adds is one they are about to write.
    if (added !== null) onExpandShot(added);
  }, [projectId, spaceId, nodeId, liveShots, onExpandShot]);
  // The undo step a held minus or plus is writing into, so one undo takes the
  // whole hold back.
  const holdStep = React.useRef<CanvasUndoStep | undefined>(undefined);
  const onStepShot = React.useCallback(
    (shotId: string, delta: 1 | -1, held: boolean): void => {
      runCanvasUndoBatch(
        projectId,
        spaceId,
        {
          kind: 'edit',
          joinStep: held ? holdStep.current : undefined,
          onStep: (step) => {
            holdStep.current = step;
          },
        },
        () => stepStoryboardShot(projectId, spaceId, nodeId, shotId, delta),
      );
    },
    [projectId, spaceId, nodeId],
  );
  const onRemoveShot = React.useCallback(
    (shotId: string) => {
      // Removing the open shot opens its neighbour, where the caret follows.
      if (shotId === expandedShotRef.current) focusOnOpen.current = true;
      removeStoryboardShot(projectId, spaceId, nodeId, shotId, liveShots().total);
    },
    [projectId, spaceId, nodeId, liveShots],
  );

  // The Shots control (inner#2192): Multi-shot writes the shots out, laying out
  // two when there are none; Single shot turns it off. One undo takes back the
  // pick and the shots it laid out.
  const onSelectShots = React.useCallback(
    (choice: ShotsChoice) => {
      const live = freshVm();
      const board = live.storyboard;
      if (!board) return;
      const multi = choice === 'multi';
      const kind = multi ? strongestKind('edit', storyboardEntryKind(projectId, spaceId, nodeId)) : 'edit';
      runCanvasUndoBatch(projectId, spaceId, { kind }, () => {
        setNodeShots(projectId, spaceId, nodeId, multi);
        if (multi) enterStoryboardShots(projectId, spaceId, nodeId, totalOf(board, live.params));
      });
    },
    [projectId, spaceId, nodeId, freshVm],
  );

  // Reference and first frame are TOGGLES: start the pick when this node is not
  // already in it, else leave. Both flags are read reactively so a button
  // un-highlights when a collaborator, a mode switch or Exit ends the pick —
  // not only on a local click. A pick is a single session, so starting one
  // purpose replaces the other.
  const endPick = useCanvasSession((s) => s.endPick);
  const startReferencePick = useCanvasSession((s) => s.startReferencePick);
  const startFirstFramePick = useCanvasSession((s) => s.startFirstFramePick);
  const startEndFramePick = useCanvasSession((s) => s.startEndFramePick);
  const startCharacterImagePick = useCanvasSession(
    (s) => s.startCharacterImagePick,
  );
  const startDrivingVideoPick = useCanvasSession((s) => s.startDrivingVideoPick);
  const startDrivingAudioPick = useCanvasSession((s) => s.startDrivingAudioPick);
  const startSourceVideoPick = useCanvasSession((s) => s.startSourceVideoPick);
  const startLeftAudioPick = useCanvasSession((s) => s.startLeftAudioPick);
  const startRightAudioPick = useCanvasSession((s) => s.startRightAudioPick);
  const referencePicking = useCanvasSession(
    (s) =>
      s.pickSession?.nodeId === nodeId && s.pickSession?.purpose === 'reference',
  );
  const sessionStore = useCanvasSessionStore();

  // One starter per slot. `Record<VideoSlot, …>` is what makes a new slot
  // impossible to half-wire: leaving it out here does not compile.
  const startSlotPick: Record<VideoSlot, (id: string) => void> = React.useMemo(
    () => ({
      firstFrame: startFirstFramePick,
      endFrame: startEndFramePick,
      characterImage: startCharacterImagePick,
      drivingVideo: startDrivingVideoPick,
      drivingAudio: startDrivingAudioPick,
      sourceVideo: startSourceVideoPick,
      leftAudio: startLeftAudioPick,
      rightAudio: startRightAudioPick,
    }),
    [
      startSourceVideoPick,
      startLeftAudioPick,
      startRightAudioPick,
      startFirstFramePick,
      startEndFramePick,
      startCharacterImagePick,
      startDrivingVideoPick,
      startDrivingAudioPick,
    ],
  );
  /** The slot whose pick is running on this node, if any. */
  const activeSlot = useCanvasSession((s) => {
    if (s.pickSession?.nodeId === nodeId) {
      const name = slotForPurpose(s.pickSession.purpose);
      // The lookup spans every registry, and this panel draws only its own
      // slots — a pick that fills an audio slot leaves nothing highlighted here.
      if (name !== undefined && name in VIDEO_SLOTS) return name as VideoSlot;
    }
    return undefined;
  });
  const onAddReference = React.useCallback(() => {
    const session = sessionStore.getState().pickSession;
    if (session?.nodeId === nodeId && session.purpose === 'reference') {
      endPick();
    } else {
      startReferencePick(nodeId);
    }
  }, [sessionStore, startReferencePick, endPick, nodeId]);
  const onPickSlot = React.useCallback(
    (slot: VideoSlot) => {
      const session = sessionStore.getState().pickSession;
      if (
        session?.nodeId === nodeId &&
        session.purpose === VIDEO_SLOTS[slot].purpose
      ) {
        endPick();
        return;
      }
      startSlotPick[slot](nodeId);
    },
    [sessionStore, startSlotPick, endPick, nodeId],
  );
  const { stylePicking, onStylePick, onRemoveStyle } = useStyleSlot(
    projectId,
    spaceId,
    nodeId,
    vm.styleCap,
    vm.styleImages.length,
  );
  // The style area is drawn beside the mode's slots for a model that takes
  // style images (inner#828), so a model or mode switch can take it away
  // under a running style pick too.
  useEndPickWhenSlotGone(
    nodeId,
    [...vm.slots, ...styleSlotsFor(vm.styleCap)],
    getLastWriteWasLocal,
  );

  const onRemoveReference = React.useCallback(
    (item: ReferenceRailItem) => {
      removeEdge(projectId, spaceId, item.refId);
    },
    [projectId, spaceId],
  );
  // A slot's ✕: clears the node's pick-time copy. Available whenever the slot
  // is — which is only in a mode that collects it. A copy left behind by a
  // mode switch is out of reach until the user switches back; it does not ride
  // the wire meanwhile (the payload is built from the mode's own field set),
  // so what it costs is the asset staying alive, not a wrong generation.
  // Deliberately NOT cleared on the switch: that would throw away a pick the
  // user may be coming back to.
  const onClearSlot = React.useCallback(
    (slot: VideoSlot) =>
      clearSlot(projectId, spaceId, nodeId, VIDEO_SLOTS[slot]),
    [projectId, spaceId, nodeId],
  );

  /**
   * Whether the node's lock lets a run go: a locked node cannot submit, and the reason is toasted so a clickable press
   * is an actionable message rather than a dead control; editing the prompt stays allowed.
   * @returns True when the node is not locked.
   */
  const lockAllowsRun = React.useCallback((): boolean => {
    const gateBlock = evaluateNodeGate({ locked: isNodeLocked(projectId, spaceId, nodeId) });
    if (gateBlock) warnNodeGate(t(gateBlock.toastKey));
    return gateBlock === null;
  }, [projectId, spaceId, nodeId, t]);
  /**
   * Whether the Space can take the run's result: the server writes it into this node past the size gate, so a Space
   * that cannot take an add sends nothing (design 5.2).
   * @returns True when the Space takes an add.
   */
  const spaceTakesResult = React.useCallback((): boolean => checkAdd(docName.canvasSpace(projectId, spaceId)).ok, [projectId, spaceId]);
  // A draft's final passes the same two gates as Execute (inner#2410).
  const finalMayRun = React.useCallback((): boolean => lockAllowsRun() && spaceTakesResult(), [lockAllowsRun, spaceTakesResult]);
  const draftFinal = React.useMemo(
    () => (nodeDraft !== undefined && finalModel !== undefined && validDays !== undefined ? (
      <DraftFinalStrip
        // A draft of another family offers another final: its strip starts over from that final's own resolution.
        key={finalModel.name}
        projectId={projectId}
        spaceId={spaceId}
        nodeId={nodeId}
        draft={nodeDraft}
        finalModel={finalModel}
        validDays={validDays}
        creditMultiplier={creditMultiplier}
        mayRun={finalMayRun}
      />
    ) : null),
    [projectId, spaceId, nodeId, nodeDraft, finalModel, validDays, creditMultiplier, finalMayRun],
  );

  const onExecute = React.useCallback((): void => {
    // Every execute-critical value is read SYNCHRONOUSLY here, never from a
    // render closure that React batching and live collaboration make stale.
    if (isGenerating(spaceId, nodeId)) return;
    // A node a collaborator deleted since the panel opened is refused by the
    // execute gate below: it derives from a fresh graph read, so a vanished
    // node has no status and `evaluateExecute` answers `node-gone`. There is no
    // separate existence check here — one would sit in front of a guard that
    // already covers it, and a line that can never change the outcome reads
    // to the next person as if it can.
    //
    if (!lockAllowsRun()) return;
    // Which sources the run sends depends on the Shots choice: the main prompt's `@`
    // off Multi-shot, the union of every shot's in it, read off
    // the shots the node holds right now. Whether the run is multi-shot needs
    // the node, its mode and its model, so they are read first.
    const probe = freshVm();
    const liveSpec = shotsOn(probe);
    const shotsNow = liveSpec ? (readShots(projectId, spaceId, nodeId) ?? []) : [];
    const mentioned = liveSpec
      ? shotsNow.flatMap((shot) => mentionedSourceIds(shot.prompt, referencesRef.current))
      : atMentionedRef.current;
    const fresh = freshVm(new Set(mentioned));
    const run = storyboardRun(
      liveSpec,
      shotsNow,
      totalOf(liveSpec, fresh.params),
      referencesRef.current,
      fresh.mentionTokens,
    );
    // Serialize the backend prompt AT CLICK TIME: a text chip substitutes its
    // source node's CURRENT words, and that node may have been edited since
    // the last prompt keystroke — the ref would carry the stale substitution.
    // Falls back to the ref when the editor is gone (unmounting).
    //
    // A model that declares no `prompt` sends none, and that takes this
    // explicit branch (#1950): not mounting the editor only stops someone
    // typing HERE. The mirror still holds whatever was typed under the
    // previous mode — `onPromptChange` is the only writer and nothing
    // clears it, and the editor does not call back on unmount — so without
    // this line a talking-head task would carry the last mode's words.
    //
    // On Multi-shot the prompt is the shots written out.
    const freshPrompt = videoPromptText(
      fresh,
      run,
      () => promptEditorRef.current?.serializePrompt(fresh.mentionTokens) ?? promptTextRef.current,
    );
    // One evaluation, its own inputs: the button asked the same question of
    // the RENDER-time view model, this asks it of live Yjs. Never reuse the
    // button's answer — React batching and live collaboration make a render
    // closure stale, and `prompt-missing` in particular is judged against a
    // different value here (the editor re-serializes so a text chip carries
    // its source node's CURRENT words).
    //
    // `isSubmitting: false` because the synchronous registry read above already
    // answered that question, and it answers it earlier than a state flag can
    // (a rapid second click would slip past a re-render). So `'submitting'`
    // never reaches the check below — it exists for the button.
    // Reject BEFORE the submitting latch — the button stays clickable (not
    // disabled), so every one of these is an actionable message rather than a
    // dead control. The server re-checks before billing (defence in depth).
    // What the model says it takes in one request, so the panel refuses the
    // same text the proposal tool already refuses (#1960).
    const maxInputChars = fresh.modelEntry?.max_input_chars;
    const missing = videoMissing(
      fresh.modelEntry,
      fresh.mode,
      fresh.slots,
      fresh.slotUrls,
      fresh.referenceUrls,
      fresh.params,
    );
    const verdict = evaluateExecute({
      promptText: freshPrompt,
      model: fresh.model,
      nodeExists: fresh.nodeExists,
      isSubmitting: false,
      promptRequired: fresh.promptRequired,
      maxInputChars,
      missing,
      pools: poolCounts(fresh.pool, fresh.referenceUrls),
      storyboard: run.gate,
      inputRefusal: latestRefusal.current,
    });
    if (verdict?.message !== undefined) {
      toast.warning(verdict.message, { duration: LONG_TOAST_MS });
      return;
    }
    if (verdict != null) {
      // The limit is written out here so the check that every id reaches a
      // real message in every catalog can see it.
      if (verdict.refusal === 'too-many-references') {
        toast.warning(t('canvas.generatePanel.errorTooManyReferences', verdict.over));
        return;
      }
      const key = videoRefusalKey(verdict, fresh.slots, fresh.pool);
      // `max` comes from the same value the gate judged by, so the sentence
      // can never name a limit other than the one that refused; `kind` names
      // the reference the first unmet requirement draws from the pool.
      if (key) {
        toast.warning(t(key, {
          max: maxInputChars ?? 0,
          kind: missingReferenceKind(fresh.pool, missing[0] ?? []),
          // The storyboard refusals name the shot, the cap or the seconds.
          shot: verdict.shot ?? 0,
          limit: verdict.limit ?? 0,
          shots: verdict.seconds?.shots ?? 0,
          total: verdict.seconds?.total ?? 0,
        }));
      }
      return;
    }
    if (!spaceTakesResult()) return;
    submitGeneration({
      spaceId,
      nodeId,
      panelKind: 'generateVideo',
      // The same build a proposal card's run makes for this node (inner#2193).
      buildPayload: () => videoTaskRequest({ projectId, spaceId, nodeId }, fresh, freshPrompt),
      keyPlan,
    });
  }, [
    keyPlan,
    nodeId,
    projectId,
    spaceId,
    freshVm,
    t,
    // Stable for this mount's lifetime; listed because they come from a hook,
    // where the linter cannot see that for itself.
    promptEditorRef,
    promptTextRef,
    latestRefusal,
    lockAllowsRun,
    spaceTakesResult,
  ]);

  // EVERY localized string below is depended on BY VALUE, not via `t`: `t` is a
  // stable module-level function whose identity never changes on an in-session
  // locale switch, so depending on it alone would freeze this copy in the old
  // language until the panel is reopened. The rule covers the whole group — a
  // string added here goes in the dependency array too. What differs between
  // them is only what the editor does on arrival: the mention labels are baked
  // into its extensions and force a rebuild, while the placeholder is read live
  // through a ref and republished in place.
  // One statement of which references this model's pool takes here, read by
  // the prompt editor's chips and its `@` popup and by the rail.
  const referenceKinds = useReferenceKinds(vm.pool);
  // One string for every mode, deliberately. The gap a per-mode sentence was
  // written to close is real but lives elsewhere, and #1952 closed it there:
  // with only IMAGE references connected, typing `@` in a mode that cannot use
  // them used to open nothing at all — the popup hid itself at zero matches
  // rather than showing the empty-state label it was handed (#1901). It now
  // opens and says so. That was the silence to fix, not this sentence.
  const promptPlaceholder = t('canvas.generatePanel.videoPromptPlaceholder');
  const mentionEmptyLabel = t('canvas.generatePanel.mentionEmpty');
  // A node made before video generation existed carries no prompt container,
  // and #1880 ratified that those are NOT repaired — creating one when the
  // panel opens is the exact race that decision removed (two people opening
  // at once each mint one under the same key, and last-write-wins drops a
  // container with everything typed into it). Whenever the model takes a
  // prompt, such a node renders nothing here — the no-prompt branch below is
  // checked first — the same as the image panel (`promptSlot` in `GeneratePanelContainer.tsx`):
  // pre-launch we ship no compatibility branch for old data (#1950).
  //
  // The model decides, not the mode (#1935, #1950, #1966): a model that
  // declares `takes_prompt: false` has nothing to do with one, so the editor
  // does not mount and a line says this model does not need a prompt. That line
  // names no modality on purpose (user 2026-08-17) — the trigger is a per-model
  // boolean, so copy tied to audio would appear under a mode with nothing to do
  // with audio the moment a second model declared it. Unmounting rather than hiding —
  // there is nothing to type into it here, and a mounted collaborative editor
  // costs a TipTap instance plus its bindings. The cost is the prompt's undo
  // history, which lives on the editor instance and dies with it (#1961).
  const shotPlaceholder = t('canvas.generatePanel.storyboard.shotPlaceholder');
  // The prompt box open full screen (inner#2115): `main`, or a shot's id. It
  // opens the box the rail inserts into (`insertTarget`): the open shot's,
  // else the main prompt.
  const [promptFullscreen, setPromptFullscreen] = React.useState<string | null>(null);
  const closePromptFullscreen = React.useCallback(() => setPromptFullscreen(null), []);
  const nodeName = asContentView(nodes.find((n) => n.id === nodeId)?.data)?.name;
  const openPromptFullscreen = React.useCallback(() => {
    const shotId = expandedShotRef.current;
    setPromptFullscreen(shotEditors.current.has(shotId) ? shotId : 'main');
  }, []);
  // A box the panel stops showing closes its full screen: the main prompt
  // while the shots take its place, a shot once it is removed.
  const multiShot = Boolean(spec && shots);
  const fullscreenBoxShown =
    promptFullscreen === 'main' ? !multiShot && Boolean(fragment) : multiShot && shots?.some((shot) => shot.id === promptFullscreen) === true;
  if (promptFullscreen !== null && (!vm.promptRequired || !fullscreenBoxShown)) setPromptFullscreen(null);
  useEndFullscreenEditor(
    spaceId,
    promptFullscreen === 'main' ? fragment : (shots?.find((shot) => shot.id === promptFullscreen)?.prompt ?? null),
  );
  const mainLayer = React.useMemo(
    () => ({ open: promptFullscreen === 'main', title: promptFullscreenTitle(nodeName, 'video'), onClose: closePromptFullscreen }),
    [promptFullscreen, nodeName, closePromptFullscreen],
  );
  const mainEditor = React.useMemo(
    () =>
      fragment ? (
        <PromptEditor
          templateStyleActions={templateStyleActions}
          ref={promptEditorRef}
          fragment={fragment}
          placeholder={promptPlaceholder}
          onTextChange={onPromptChange}
          onAtMentionsChange={handleAtMentionsChange}
          references={stableReferences}
          // Same signal as the rail's: a media `@` chip is a model input only
          // where the model's pool takes its kind. Both outlets have to agree,
          // or the rail would say "this model cannot use that" while typing
          // `@` still offered it at full strength.
          referenceKinds={referenceKinds}
          mentionEmptyLabel={mentionEmptyLabel}
          caretProvider={caretProvider}
          mentionTokens={stableMentionTokens}
          fullscreenLayer={mainLayer}
        />
      ) : null,
    [
      templateStyleActions,
      mainLayer,
      fragment,
      promptPlaceholder,
      mentionEmptyLabel,
      stableReferences,
      onPromptChange,
      handleAtMentionsChange,
      // A mode switch changes this, and the editor is what shows it: without
      // the dependency the chips already in the prompt would stay at full
      // strength and the `@` popup would keep offering images the new mode
      // cannot use.
      referenceKinds,
      caretProvider,
      promptEditorRef,
      stableMentionTokens,
    ],
  );
  // One shot's box: the same editor as the main prompt, bound to that shot's
  // own fragment. Its words and mentions are read off the fragment at submit,
  // so it reports them to nobody.
  const renderShotEditor = React.useCallback(
    (shot: StoryboardShotView, index: number) => (
      <PromptEditor
        ref={(handle) => {
          if (handle) shotEditors.current.set(shot.id, handle);
          else shotEditors.current.delete(shot.id);
        }}
        testId={`generate-storyboard-shot-${index + 1}-editor`}
        startingHeight='half'
        fragment={shot.prompt}
        placeholder={shotPlaceholder}
        onTextChange={IGNORE}
        onAtMentionsChange={IGNORE}
        references={stableReferences}
        referenceKinds={referenceKinds}
        mentionEmptyLabel={mentionEmptyLabel}
        caretProvider={caretProvider}
        mentionTokens={stableMentionTokens}
        fullscreenLayer={{
          open: promptFullscreen === shot.id,
          title: promptFullscreenTitle(nodeName, 'video', t('canvas.generatePanel.storyboard.shot', { n: index + 1 })),
          onClose: closePromptFullscreen,
        }}
      />
    ),
    [
      promptFullscreen,
      nodeName,
      t,
      closePromptFullscreen,
      shotPlaceholder,
      stableReferences,
      referenceKinds,
      mentionEmptyLabel,
      caretProvider,
      stableMentionTokens,
    ],
  );
  const addBlocked = React.useMemo(
    () => (spec && shots ? addBlockedKey(shots.map((shot) => shot.duration), total, spec.maxShots) : undefined),
    [spec, shots, total],
  );
  const promptSlot = React.useMemo(() => {
    if (!vm.promptRequired) return <PromptNotUsedNotice />;
    // The shots take the prompt box's place on Multi-shot.
    if (!spec || !shots) return mainEditor;
    return (
      <>
        <ShotList
          shots={shots}
          expanded={expandedShot}
          onExpand={onExpandShot}
          placeholder={shotPlaceholder}
          onStep={onStepShot}
          onRemove={onRemoveShot}
          renderEditor={renderShotEditor}
        />
        <AddShotRow maxShots={spec.maxShots} addBlocked={addBlocked} onAdd={onAddShot} />
      </>
    );
  }, [
    vm.promptRequired,
    shots,
    spec,
    addBlocked,
    mainEditor,
    expandedShot,
    onExpandShot,
    shotPlaceholder,
    renderShotEditor,
    onStepShot,
    onRemoveShot,
    onAddShot,
  ]);

  return (
    <VideoGeneratePanel
      models={stableModels}
      catalogModels={templateModels}
      onPickTemplate={onPickTemplate}
      model={vm.model}
      params={stableParams}
      creditText={creditText}
      creditDetail={creditDetail}
      mode={mode}
      referenceKinds={referenceKinds}
      onToggleMode={onToggleMode}
      modeOptions={availableModes}
      promptRequired={vm.promptRequired}
      references={stableReferences}
      onAddReference={onAddReference}
      referencePicking={referencePicking}
      onRemoveReference={onRemoveReference}
      onInsertReference={handleInsertReference}
      onInsertCameraCommands={handleInsertCameraCommands}
      // The mode states which slots it collects, so a mode that takes no
      // source shows none rather than offering a pick the submit ignores.
      slots={vm.slots}
      slotUrls={stableSlotUrls}
      slotThumbnails={stableSlotThumbnails}
      activeSlot={activeSlot}
      onPickSlot={onPickSlot}
      onClearSlot={onClearSlot}
      styleCap={vm.styleCap}
      styleImages={stableStyleImages}
      onStylePick={onStylePick}
      stylePicking={stylePicking}
      onRemoveStyle={onRemoveStyle}
      executeRefusal={
        evaluateExecute({
          promptText,
          model: vm.model,
          nodeExists: vm.nodeExists,
          isSubmitting,
          promptRequired: vm.promptRequired,
          maxInputChars: vm.modelEntry?.max_input_chars,
          missing: videoMissing(
            vm.modelEntry,
            vm.mode,
            vm.slots,
            vm.slotUrls,
            vm.referenceUrls,
            vm.params,
          ),
          pools: poolCounts(vm.pool, vm.referenceUrls),
          inputRefusal: refusalText,
        })?.refusal ?? null
      }
      promptSlot={promptSlot}
      draftFinal={draftFinal}
      lockedParams={stableLocked}
      durationFloor={spec ? shots?.length : undefined}
      shots={vm.storyboard ? vm.shots : undefined}
      onSelectShots={onSelectShots}
      onExit={closeActivePanel}
      onOpenPromptFullscreen={vm.promptRequired && (fragment || (spec && shots)) ? openPromptFullscreen : undefined}
      onSelectModel={onSelectModel}
      onChangeParams={onChangeParams}
      outputCount={vm.outputCount}
      outputsPerRun={vm.outputsPerRun}
      onChangeOutputCount={onChangeOutputCount}
      onExecute={onExecute}
    />
  );
}

/**
 * The i18n key a refusal speaks with, in this panel's words.
 *
 * A refusal naming one of the toolbar's own places is worded by that place --
 * the panel calls it a first frame or a driving video, where the gate knows
 * only that it is empty.
 * @param verdict - What the gate answered.
 * @param slots - The slots the toolbar draws for this mode.
 * @param pool - The model's reference pool in this mode.
 * @returns The key, or null when the refusal says nothing.
 */
function videoRefusalKey(
  verdict: ExecuteVerdict,
  slots: readonly VideoSlot[],
  pool: ReferencePool,
): string | null {
  // An empty pool param, or a group any member of which would do; the toast
  // names the kinds the unmet group draws from the pool.
  if (poolKindOf(pool, verdict.slot) !== undefined || verdict.refusal === 'sources-missing') {
    return 'canvas.generatePanel.errorNoReferenceMention';
  }
  return slotRefusalKey(VIDEO_SLOTS, slots, verdict);
}

/**
 * The video Generate panel's canvas integration point. Rendered once inside
 * the ReactFlow subtree; shows nothing until a video node's Generate panel is
 * opened, then floats {@link VideoGeneratePanel} below that node.
 * @param props - Live nodes and edges, and the project / space ids.
 * @returns The floating panel, or null when none is open.
 */
export function VideoGeneratePanelContainer(
  props: VideoGeneratePanelContainerProps,
): React.JSX.Element | null {
  const nodeId = useOpenPanelNode('generateVideo', props.nodes);
  if (nodeId == null) return null;
  return (
    <CatalogGatedFrame nodeId={nodeId} modality='video'>
      {/* key={nodeId} makes switching the panel to another node a full REMOUNT,
          so a prompt typed for node A can never be submitted to node B. */}
      <VideoGeneratePanelBody {...props} nodeId={nodeId} key={nodeId} />
    </CatalogGatedFrame>
  );
}
