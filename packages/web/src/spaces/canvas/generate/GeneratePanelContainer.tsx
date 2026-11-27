// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { useQuery } from '@tanstack/react-query';
import * as React from 'react';
import { toast } from '@web/lib/toast';

import {
  getPromptFragment,
  isNodeLocked,
  readCanvasGraph,
  setNodeMode,
  setNodeModel,
  setNodeParams,
  type CanvasEdge,
} from '@web/data/yjs/canvas-space';
import { docName } from '@web/data/yjs/manager';
import { checkAdd } from '@web/data/yjs/space-write';
import { useCanvasContext } from '@web/spaces/canvas/canvas-context';
import { IMAGE_SLOTS } from '@web/spaces/canvas/generate/image-slots';
import { slotRefusalKey } from '@web/spaces/canvas/generate/slots';
import { useEndPickWhenSlotGone } from '@web/spaces/canvas/generate/use-end-pick-when-slot-gone';
import { useStyleSlot } from '@web/spaces/canvas/generate/use-style-slot';
import { useTextBodies } from '@web/data/yjs/use-text-body';
import { useTranslation } from '@web/i18n/use-translation';
import { GeneratePanel } from '@web/spaces/canvas/generate/GeneratePanel';
import { pickEndToastKey } from '@web/spaces/canvas/generate/pick-end-notice';
import { removeReferenceRow } from '@web/spaces/canvas/generate/remove-reference-row';
import {
  evaluateExecute,
  extractPromptText,
  refusalToastKey,
} from '@breatic/shared';
import {
  CatalogGatedFrame,
  useOpenPanelNode,
} from '@web/spaces/canvas/generate/generate-panel-frame';
import { evaluateNodeGate } from '@web/spaces/canvas/node-gate';
import { warnNodeGate } from '@web/spaces/canvas/node-gate-toast';
import type { ImageGenMode } from '@web/spaces/canvas/generate/image-mode-selection';
import { allGenerationModels, modelsForModality } from '@web/spaces/canvas/generate/modality-buckets';
import {
  imageModeTakesReferences,
  IMAGE_MODE_OPTIONS,
  resolveMode,
} from '@web/spaces/canvas/generate/image-mode-selection';
import {
  asContentView,
  type ContentNodeView,
  type NodeRef,
} from '@web/data/yjs/node-view';
import {
  resolveModelSwitch,
  resolveParamsEdit,
} from '@web/spaces/canvas/generate/model-params';
import {
  filterAvailableModes,
  resolveModeSwitch,
} from '@web/spaces/canvas/generate/mode-selection';
import {
  buildGeneratePanelViewModel,
  selectModeModels,
  type GeneratePanelViewModel,
} from '@web/spaces/canvas/generate/panel-view-model';
import { ownControlValues } from '@web/spaces/canvas/generate/model-controls';
import {
  deriveReferences,
  focusToRailItem,
  type ReferenceRailItem,
} from '@web/spaces/canvas/generate/derive-references';
import {
  PromptEditor,
  useEndFullscreenEditor,
} from '@web/spaces/canvas/generate/PromptEditor';
import { promptFullscreenTitle } from '@web/spaces/canvas/generate/prompt-fullscreen-title';
import { buildGenerateTaskPayload, imageEstimateInput } from '@web/spaces/canvas/generate/task-payload';
import { mentionedReferenceUrls, poolCounts, poolKindOf, poolParams } from '@web/spaces/canvas/generate/reference-urls';
import { useReferenceKinds } from '@web/spaces/canvas/generate/use-reference-kinds';
import { useCanvasSession, useCanvasSessionStore } from '@web/spaces/canvas/canvas-context';
import { modelCatalogQuery } from '@web/data/model-catalog-query';
import { useUploadingFocus } from '@web/spaces/canvas/focus/focus-uploading';
import { useContentStable } from '@web/lib/use-content-stable';
import { useGenerateSubmitState } from '@web/spaces/canvas/generate/use-generate-submit-state';
import {
  isGenerating,
  submitGeneration,
  useGenerating,
} from '@web/spaces/canvas/generate/submit-generation';
import { useRunCheck } from '@web/spaces/canvas/generate/use-credit-estimate';
import { PromptNotUsedNotice } from '@web/spaces/canvas/generate/PromptNotUsedNotice';
import { useApplyTemplate, useTemplateStyleActions, type PlaceTemplate } from '@web/spaces/canvas/generate/use-apply-template';

/**
 * For the two derivations below that deliberately want no body text. Shared so
 * neither allocates a map per call, and so "no text here" reads as one decision
 * rather than two look-alike literals. Not frozen — `ReadonlyMap` is a
 * compile-time view, and `Object.freeze` would not stop `.set()` on a Map
 * anyway; nothing downstream writes to it, and the type says they may not.
 */
const EMPTY_TEXT: ReadonlyMap<string, string> = new Map();

interface GeneratePanelContainerProps {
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
 * Narrows an unknown param value to a string (the slice-1 picker value type).
 * @param value - The raw param value.
 * @returns The value when it is a string, else undefined.
 */
function asStr(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

/**
 * Narrows an unknown param value to a number — focal_length is numeric, and a
 * string would fail the worker's enum check and silently reset to the default.
 * @param value - The raw param value.
 * @returns The value when it is a number, else undefined.
 */
function asNum(value: unknown): number | undefined {
  return typeof value === 'number' ? value : undefined;
}

/**
 * Inner panel body — mounted only while a panel is open, so its data / catalog
 * hooks and the collaborative prompt editor come and go with the node. Wires
 * {@link GeneratePanel}'s render inputs + callbacks to the node's Yjs data, the
 * model catalog, and the task API.
 * @param root0 - Component props.
 * @param root0.nodeId - The node whose Generate panel is open.
 * @param root0.nodes - Live canvas node views.
 * @param root0.edges - Live canvas edges.
 * @param root0.projectId - Project id.
 * @param root0.spaceId - Canvas space id.
 * @param root0.getLastWriteWasLocal - Reads who made the newest document write.
 * @param root0.placeTemplate - Places a picked template around the node.
 * @returns The Generate panel.
 */
function GeneratePanelBody({
  nodeId,
  nodes,
  edges,
  projectId,
  spaceId,
  getLastWriteWasLocal,
  placeTemplate,
}: GeneratePanelContainerProps & { nodeId: string }): React.JSX.Element {
  const t = useTranslation();
  const closeActivePanel = useCanvasSession((s) => s.closeActivePanel);
  const startReferencePick = useCanvasSession((s) => s.startReferencePick);

  // Collaborator carets (batch-2 item 14): the prompt fragment lives in the
  // canvas-space doc, so its provider's AWARENESS is the caret channel. The
  // canvas resolves that provider once and hands it down, so every editor on
  // the board publishes through the same one — a second acquire here would
  // work (useSocket reference-counts the shared provider) but would leave two
  // answers in the codebase to "whose caret is this".
  const { caretProvider } = useCanvasContext();

  const { data: catalog } = useQuery(modelCatalogQuery());
  // A template's nodes can run in other node types than the panel's.
  const templateModels = React.useMemo(() => allGenerationModels(catalog), [catalog]);
  // `?? []` is pure defence now: since #1966 this body mounts only inside
  // `CatalogGatedFrame`, which withholds it until the query has data, so
  // `catalog` is defined every time this line runs. Kept because the type still
  // admits undefined and a gate is a runtime promise, not a compile-time one.
  // Once resolved, modelsApi.list() has run the response through
  // sanitizeModelCatalog, so catalog.image is a guaranteed ModelEntry[] — no
  // per-field guarding needed here.
  const models = React.useMemo(() => modelsForModality(catalog, 'image'), [catalog]);

  const {
    promptText,
    promptTextRef,
    onPromptChange,
    promptEditorRef,
  } = useGenerateSubmitState();
  // The press lives in the run-once registry, so a reopened panel still
  // shows it waiting (inner#1490).
  const isSubmitting = useGenerating(spaceId, nodeId);

  // The `@`-picked source ids, mirrored to a ref for the same reason as the
  // prompt text: onExecute reads them SYNCHRONOUSLY so the i2i source subset is
  // the prompt's state at click time (state would lag a frame). The state copy
  // is for the render tree: the camera-angle sphere puts the first picked image
  // on its card (inner#830). It changes only when the picks do, so typing
  // elsewhere in the prompt does not redraw the panel.
  const atMentionedRef = React.useRef<string[]>([]);
  const [atMentioned, setAtMentioned] = React.useState<readonly string[]>([]);
  const handleAtMentionsChange = React.useCallback((sourceIds: string[]) => {
    atMentionedRef.current = sourceIds;
    setAtMentioned((was) => (was.join('\n') === sourceIds.join('\n') ? was : sourceIds));
  }, []);
  // Click a reference-rail chip → insert its @-mention at the prompt cursor
  // (user 2026-07-10 item 8); the editor places it at the caret or the end.
  const handleInsertReference = React.useCallback((item: ReferenceRailItem) => {
    promptEditorRef.current?.insertReference(item);
  }, [promptEditorRef]);

  // The render-time view-model drives what the panel DISPLAYS (a frame of lag is
  // fine there). Every write-callback below instead re-derives from live Yjs via
  // freshVm() at click time — a render closure goes stale the moment a
  // collaborator edits the node, so building a task / param write off it would
  // submit deleted references or clobber a concurrent edit.
  // A referenced text node's body is a shared fragment the node view does not
  // carry (#1774), so the panel follows the ones it can reference. This
  // subscription is the only source of what a text reference says: the rail's
  // previews read it, and the editor's reference pool — which is what the
  // prompt serializer substitutes a text chip with at execute time — is built
  // from it. Without it every text chip would serialize to nothing.
  //
  // "The ones it can reference" is literal, BY CONSTRUCTION: the ids are read
  // off `deriveReferences` itself — the only consumer of the map this feeds —
  // so the two sets cannot drift (a first cut re-derived the set by hand and
  // promptly missed that function's focus-namespace guards, round-5).
  // Following every text node on the board instead would attach observers to
  // all of them and rebuild this view model on every keystroke anyone types
  // anywhere — the exact whole-board cost freshVm below refuses to pay.
  const textNodeIds = React.useMemo(
    () => [
      ...new Set(
        // Empty map on purpose: this call wants the ROWS (which sources, of
        // what type), and what they say is the very thing being subscribed to
        // below. Passing it is impossible here and unnecessary — but it has to
        // be said out loud, because the parameter is required precisely so
        // that omitting it can never be an accident.
        deriveReferences(nodeId, nodes, edges, EMPTY_TEXT)
          .filter((row) => row.sourceNodeType === 'text')
          .map((row) => row.sourceNodeId),
      ),
    ],
    [nodeId, nodes, edges],
  );
  const textById = useTextBodies(projectId, spaceId, textNodeIds);
  const vm: GeneratePanelViewModel = React.useMemo(
    () =>
      buildGeneratePanelViewModel({ nodeId, nodes, edges, models, textById }),
    [nodeId, nodes, edges, models, textById],
  );
  // Read during render: `getPromptFragment` is a synchronous document read with
  // no side effect. Each mode keeps its own prompt (#2218), so a mode switch
  // binds the editor to that mode's words. Null means the node has no seeded
  // prompt for this mode (see getPromptFragment) — the panel then renders without a prompt
  // editor rather than minting a fragment behind the user's back.
  const fragment = React.useMemo(
    () => getPromptFragment(projectId, spaceId, nodeId, vm.mode),
    [projectId, spaceId, nodeId, vm.mode],
  );
  // The run as the click sends it: a model taking no prompt sends none, whatever the box last held. Priced, and
  // asked why no upstream here takes it (#1521), for the button and the click.
  // The images the prompt `@`-mentions, as the submit sends them: the estimate prices them, and the camera-angle sphere
  // puts the first on its card.
  const mentionedUrls = React.useMemo(
    () => mentionedReferenceUrls({ references: vm.references, focusImages: vm.focusImages, atMentioned: new Set(atMentioned), nodes }),
    [vm.references, vm.focusImages, atMentioned, nodes],
  );
  const estimateInput = imageEstimateInput({ ...vm, referenceUrls: mentionedUrls }, vm.promptRequired ? extractPromptText(promptText) : '');
  const { creditText, creditDetail, creditAlso, refusalText, latestRefusal } = useRunCheck(vm.modelEntry, estimateInput, catalog?.credit_multiplier ?? 1, projectId);
  // Stable model-list identity for the memo'd pickers: the vm rebuilds on
  // EVERY canvas graph mutation (nodes/edges deps), and its freshly-filtered
  // models array would defeat ModelPicker's React.memo each frame of any node
  // drag (memo discipline: a memo'd component's props must all be stable).
  // Same selection as vm.models, memoized on [models, mode] alone.
  const stableModels = React.useMemo(
    () => selectModeModels(models, vm.mode),
    [models, vm.mode],
  );
  // The modes this deployment can serve (#1951). Memoized on [models] alone
  // for the same reason as the line above: it flows down three React.memo
  // components — GeneratePanel, ImageModeToggle, ModeToggle — and a
  // freshly-filtered array would defeat all three on every frame of a node
  // drag. This is also why it is not a view-model FIELD: the view model
  // rebuilds on every canvas mutation. (It calls `filterAvailableModes` too,
  // to resolve which mode is current, but that result never leaves it.)
  const availableModes = React.useMemo(
    () => filterAvailableModes(IMAGE_MODE_OPTIONS, models),
    [models],
  );
  // Same discipline for the sibling props (round-3 adversarial): params and
  // references are rebuilt with the vm every canvas mutation; without a
  // content-stable identity they defeat the React.memo on GeneratePanel /
  // ReferenceRail / RatioResolutionPicker each frame of any node drag.
  const aspectRatio = asStr(vm.params.aspect_ratio);
  const resolution = asStr(vm.params.resolution);
  // Camera cluster (#1788) rides the same stable-identity discipline: key the
  // memo on the primitives so a canvas mutation doesn't rebuild the params
  // object and defeat RatioResolutionPicker's React.memo each drag frame.
  const camera = asStr(vm.params.camera);
  const lens = asStr(vm.params.lens);
  const focalLength = asNum(vm.params.focal_length);
  const aperture = asStr(vm.params.aperture);
  const enableCamera = vm.params.enable_camera === true;
  // The model's own controls (#2156), keyed on their values like the rest.
  const ownKey = JSON.stringify(ownControlValues(vm.modelEntry, vm.mode, vm.params));
  const stableParams = React.useMemo(
    () => ({
      ...(JSON.parse(ownKey) as Record<string, unknown>),
      aspect_ratio: aspectRatio,
      resolution,
      camera,
      lens,
      focal_length: focalLength,
      aperture,
      enable_camera: enableCamera,
    }),
    [ownKey, aspectRatio, resolution, camera, lens, focalLength, aperture, enableCamera],
  );
  // References change identity on every derive; key the memo on their CONTENT
  // (small array — a stringify key is cheap and exact). The pool the rail /
  // mention plumbing consumes is node references + focus crops mapped into
  // the same row shape (#1782) — one list, one code path downstream.
  const stableReferences = useContentStable([
    ...vm.references,
    ...vm.focusImages.map(focusToRailItem),
  ]);
  const freshVm = React.useCallback(
    (atMentionedSourceIds?: ReadonlySet<string>): GeneratePanelViewModel => {
      const graph = readCanvasGraph(projectId, spaceId);
      return buildGeneratePanelViewModel({
        nodeId,
        nodes: graph.nodes,
        edges: graph.edges,
        models,
        atMentionedSourceIds,
        // Empty on purpose. What a text reference SAYS never travels through
        // here: the prompt string is serialized by the editor from its own
        // reference pool, and this call site reads only the model, the params,
        // the node status and the reference URLs. Filling it in would read
        // every text body on the board on every click for a field nobody
        // downstream looks at. Stated rather than omitted — the parameter is
        // required so that leaving it out can never be an oversight.
        textById: EMPTY_TEXT,
      });
    },
    [projectId, spaceId, nodeId, models],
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

  const executeRefusal =
    evaluateExecute({
      promptText,
      model: vm.model,
      nodeExists: vm.nodeExists,
      isSubmitting,
      // The model states it (#1966). This was a literal `true` until the field
      // existed, because the only derivation available then read a `prompt`
      // entry under `params` that no image model writes.
      promptRequired: vm.promptRequired,
      maxInputChars: vm.maxInputChars,
      missing: vm.missing,
      pools: poolCounts(vm.pool, vm.referenceUrls),
      inputRefusal: refusalText,
    })?.refusal ?? null;

  const onSelectModel = React.useCallback(
    (modelId: string) => {
      const picked = models.find((m) => m.name === modelId);
      if (!picked) {
        // The catalog refetched and dropped this model between render and click
        // — tell the user rather than silently ignore their selection.
        toast.error(t('canvas.generatePanel.modelUnavailable'));
        return;
      }
      // Record the pick under the ACTIVE mode so a later toggle back to this
      // mode restores it (modelByMode memory), and give the picked model its
      // OWN params rather than the outgoing model's (#1948). Both read the
      // node fresh from Yjs — a collaborator may have moved either since this
      // render.
      const content = freshContent();
      const { paramsByModel } = resolveModelSwitch(content, picked);
      setNodeModel(
        projectId,
        spaceId,
        nodeId,
        resolveMode(content?.mode, availableModes),
        modelId,
        paramsByModel,
      );
    },
    [models, availableModes, projectId, spaceId, nodeId, freshContent, t],
  );

  const onToggleMode = React.useCallback(
    (newMode: ImageGenMode) => {
      // Read the node fresh (a collaborator may have changed its modelByMode
      // or its records), resolve the model + records for the TARGET mode, and
      // write the switch in one Yjs transaction. resolveModeSwitch resolves
      // fresh for the target mode (the pick remembered for it, else the first
      // model it offers — the `recommended` tier is a badge, not a rule) — the
      // current model belongs to the old mode and is not carried over.
      const { model, paramsByModel } = resolveModeSwitch(
        freshContent(),
        newMode,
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
      setNodeMode(projectId, spaceId, nodeId, newMode, model, paramsByModel);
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
      const paramsByModel = resolveParamsEdit(
        freshContent(),
        partial,
        freshVm().model,
      );
      setNodeParams(projectId, spaceId, nodeId, paramsByModel);
    },
    [projectId, spaceId, nodeId, freshVm, freshContent],
  );

  // The Reference / Focus buttons are TOGGLES (G, user 2026-07-12): start the
  // pick when this node isn't already in that pick, else exit it. Both flags are
  // read reactively so the button highlights while active and un-highlights when
  // a collaborator / mode-switch / Exit ends the pick — not just on local click.
  // A pick is a single session, so starting one purpose replaces the other.
  const endPick = useCanvasSession((s) => s.endPick);
  const referencePicking = useCanvasSession(
    (s) => s.pickSession?.nodeId === nodeId && s.pickSession?.purpose === 'reference',
  );
  const focusPicking = useCanvasSession(
    (s) => s.pickSession?.nodeId === nodeId && s.pickSession?.purpose === 'focus',
  );
  // Focus crops uploading on THIS node → rail placeholders (#1782, #1580): this page's own until sent, then the node's.
  const pendingFocusAll = useCanvasSession((s) => s.pendingFocusUploads);
  const pendingFocus = useUploadingFocus(pendingFocusAll, nodeId, nodes.find((n) => n.id === nodeId)?.data);
  const sessionStore = useCanvasSessionStore();
  const onAddReference = React.useCallback(() => {
    const session = sessionStore.getState().pickSession;
    if (session?.nodeId === nodeId && session.purpose === 'reference') {
      endPick();
    } else {
      startReferencePick(nodeId);
    }
  }, [sessionStore, startReferencePick, endPick, nodeId]);
  const { stylePicking, onStylePick, onRemoveStyle } = useStyleSlot(
    projectId,
    spaceId,
    nodeId,
    vm.styleCap,
    vm.styleImages.length,
  );
  useEndPickWhenSlotGone(nodeId, vm.slots, getLastWriteWasLocal);
  const startFocusPick = useCanvasSession((s) => s.startFocusPick);
  const onFocus = React.useCallback(() => {
    const session = sessionStore.getState().pickSession;
    if (session?.nodeId === nodeId && session.purpose === 'focus') {
      endPick();
    } else {
      startFocusPick(nodeId);
    }
  }, [sessionStore, startFocusPick, endPick, nodeId]);

  // End a running FOCUS pick the moment the mode becomes t2i (adversarial
  // round-2, narrowed #1788 batch-3 #1): a focus crop IS an image source, so the
  // Focus button stays DISABLED in t2i — a focus pick left running after a t2i
  // switch is a zombie session whose banner lingers with a disabled trigger
  // (which strands keyboard focus). A REFERENCE pick is NOT ended here anymore:
  // t2i no longer disables references, it text-scopes them (image sources dim,
  // text stays pickable), so a reference pick started in i2i stays valid after a
  // t2i flip — killing it would strand the user mid-pick. The mode can flip
  // locally or via a collaborator writing setNodeMode, so react to vm.mode,
  // not just the toggle.
  //
  // Only to a change of it: effects run again when a hidden Space is shown
  // (inner#1235), and a mode that did not change ends nothing.
  const modeSeen = React.useRef(vm.mode);
  React.useEffect(() => {
    if (modeSeen.current === vm.mode) return;
    modeSeen.current = vm.mode;
    const session = sessionStore.getState().pickSession;
    if (
      !imageModeTakesReferences(vm.mode) &&
      session?.nodeId === nodeId &&
      session.purpose === 'focus'
    ) {
      endPick();
      // Say so: the canvas stops dimming candidates and the banner goes, and
      // the write behind it may well have been a collaborator's.
      toast.warning(
        t(
          pickEndToastKey(getLastWriteWasLocal()),
        ),
      );
    }
  }, [sessionStore, vm.mode, nodeId, endPick, t, getLastWriteWasLocal]);

  const onRemoveReference = React.useCallback(
    (item: ReferenceRailItem) => {
      removeReferenceRow({ item, projectId, spaceId, nodeId });
    },
    [projectId, spaceId, nodeId],
  );

  const onExecute = React.useCallback((): void => {
    // Every execute-critical value is read SYNCHRONOUSLY here — never trusting a
    // render-time closure, which React batching + live collab make stale:
    //   - isGenerating: the run-once registry, read synchronously (state lags
    //     a frame, so a rapid second click would slip past a state guard).
    //   - isNodeLocked: a fresh Yjs read, so a node a collaborator locked
    //     can't get a task submitted. Deletion is
    //     NOT one of theirs — it answers false for a node that is gone; the
    //     execute gate below is what refuses that, with `node-gone`.
    //   - promptTextRef: the prompt at click time (a collaborator's batched
    //     keystroke may not have flushed into promptText state yet).
    if (isGenerating(spaceId, nodeId)) return;
    // No separate existence check: the execute gate below derives from a fresh
    // graph read, so a node a collaborator deleted has no status and
    // `evaluateExecute` answers `node-gone`. A line that can never change the
    // outcome reads to the next person as if it can (#1949, the video
    // container has said so at its own gate since #1899).
    //
    // Node-state gate (bug 2): a locked node cannot submit. Fresh Yjs reads
    // (never a captured menu / render value). Toast the reason so a locked
    // node's clickable
    // Execute is an actionable message, not a dead control (the button is
    // not greyed out for either — see `isExecuteButtonDisabled`). Editing the
    // prompt stays allowed; the gate
    // blocks the submit alone.
    const gateBlock = evaluateNodeGate({
      locked: isNodeLocked(projectId, spaceId, nodeId),
    });
    if (gateBlock) {
      warnNodeGate(t(gateBlock.toastKey));
      return;
    }
    // Re-derive model / params / references from LIVE Yjs — never the render
    // closure — so a collaborator's just-deleted reference or changed model
    // can't ride into the payload. The `@`-picked source ids are read
    // synchronously from the ref (the prompt's state at click time) so i2i sends
    // exactly the images the prompt @-mentions right now (design B).
    const fresh = freshVm(new Set(atMentionedRef.current));
    // Serialize the backend prompt AT CLICK TIME (spec §9.1): a text chip
    // substitutes its source node's CURRENT words, and that node may have been
    // edited since the last prompt keystroke — the ref would carry the stale
    // substitution. Falls back to the ref when the editor is gone (unmounting).
    //
    // A model that declares no `prompt` sends none, and that takes this
    // explicit branch (#1950, #1966): not mounting the editor only stops
    // someone typing HERE. The mirror still holds whatever was typed under the
    // previous model — `onPromptChange` is the only writer and nothing
    // clears it, and the editor does not call back on unmount — so without this
    // line a task for a model that wants no prompt would carry the last one's
    // words. Same line, same reason, as `VideoGeneratePanelContainer.tsx`.
    const freshPrompt = fresh.promptRequired
      ? (promptEditorRef.current?.serializePrompt(fresh.mentionTokens) ?? promptTextRef.current)
      : '';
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
    const maxInputChars = fresh.maxInputChars;
    const verdict = evaluateExecute({
      promptText: freshPrompt,
      model: fresh.model,
      nodeExists: fresh.nodeExists,
      isSubmitting: false,
      promptRequired: fresh.promptRequired,
      maxInputChars,
      missing: fresh.missing,
      pools: poolCounts(fresh.pool, fresh.referenceUrls),
      inputRefusal: latestRefusal.current,
    });
    if (verdict?.message !== undefined) {
      toast.warning(verdict.message);
      return;
    }
    if (verdict != null) {
      // Both keys are written out here so the check that every id reaches a
      // real message in all five catalogs can see them.
      if (verdict.refusal === 'too-many-references') {
        toast.warning(t('canvas.generatePanel.errorTooManyReferences', verdict.over));
        return;
      }
      // A refusal the style slot answers for speaks in its words (inner#826).
      const key =
        verdict.slot === IMAGE_SLOTS.style.param
          ? slotRefusalKey(IMAGE_SLOTS, fresh.slots, verdict)
          : poolKindOf(fresh.pool, verdict.slot) !== undefined
            ? 'canvas.generatePanel.errorNoSourceImage'
            : refusalToastKey(verdict.refusal);
      // `max` comes from the same value the gate judged by, so the sentence
      // can never name a limit other than the one that refused.
      if (key) toast.warning(t(key, { max: maxInputChars ?? 0 }));
      return;
    }
    // The result is written into this node by the server, past the size
    // gate, so a Space that cannot take an add sends nothing (design 5.2).
    if (!checkAdd(docName.canvasSpace(projectId, spaceId)).ok) return;
    submitGeneration({
      spaceId,
      nodeId,
      panelKind: 'generate',
      buildPayload: () =>
        buildGenerateTaskPayload({
          nodeId,
          projectId,
          spaceId,
          model: fresh.model,
          params: fresh.params,
          generation: { mode: fresh.mode, declared: fresh.modelEntry?.params ?? {} },
          promptText: freshPrompt,
          poolParams: poolParams(fresh.pool, fresh.referenceUrls),
        }),
    });
  }, [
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
  ]);

  // Stabilize the prompt-editor element (#1783): `GeneratePanel` is `React.memo`,
  // so an inline element here would be a fresh object on every container render
  // and defeat the memo (the whole panel re-renders). Its inner props are all
  // already stable (useCallback / useMemo), so memoizing the element on those
  // deps lets the panel bail when nothing prompt-related changed.
  //
  // The localized strings MUST be depended on by VALUE, not via `t`: `t`
  // (useTranslation) is a stable module-level function whose identity never
  // changes on an in-session locale switch (locale updates re-render via
  // useSyncExternalStore), so depending on `t` alone would freeze this copy in
  // the old language until the panel is reopened. Compute them here (cheap) and
  // depend on the strings, so a locale switch re-creates this element and the
  // new copy reaches PromptEditor. The rule covers the whole group — a string
  // added here goes in the dependency array too. What differs between them is
  // only what the editor does on arrival: the mention labels are baked into its
  // extensions and force a rebuild, while the placeholder is read live through
  // a ref and republished in place.
  const promptPlaceholder = t('canvas.generatePanel.promptPlaceholder');
  const mentionEmptyLabel = t('canvas.generatePanel.mentionEmpty');
  // The model's pool says which `@` chips it uses; text-to-image models take
  // none, so there every media chip contributes nothing and greys (§2.4 C).
  const referenceKinds = useReferenceKinds(vm.pool);
  // A media chip's words follow the pool, and a new record on every derive
  // would rebuild the prompt slot each time the canvas moves.
  const stableMentionTokens = useContentStable(vm.mentionTokens);
  const stableStyleImages = useContentStable(vm.styleImages);
  // The prompt box open full screen (inner#2115).
  const [promptFullscreen, setPromptFullscreen] = React.useState(false);
  const openPromptFullscreen = React.useCallback(() => setPromptFullscreen(true), []);
  const nodeName = asContentView(nodes.find((n) => n.id === nodeId)?.data)?.name;
  // A box the panel stops showing closes its full screen.
  if (promptFullscreen && !(vm.promptRequired && fragment)) setPromptFullscreen(false);
  useEndFullscreenEditor(spaceId, promptFullscreen ? fragment : null);
  const promptLayer = React.useMemo(
    () => ({ open: promptFullscreen, title: promptFullscreenTitle(nodeName, 'image'), onClose: () => setPromptFullscreen(false) }),
    [promptFullscreen, nodeName],
  );
  const promptSlot = React.useMemo(
    () =>
      !vm.promptRequired ? (
        <PromptNotUsedNotice />
      ) : fragment ? (
        <PromptEditor
          templateStyleActions={templateStyleActions}
          ref={promptEditorRef}
          fragment={fragment}
          placeholder={promptPlaceholder}
          onTextChange={onPromptChange}
          onAtMentionsChange={handleAtMentionsChange}
          references={stableReferences}
          referenceKinds={referenceKinds}
          mentionEmptyLabel={mentionEmptyLabel}
          caretProvider={caretProvider}
          mentionTokens={stableMentionTokens}
          fullscreenLayer={promptLayer}
        />
      ) : null,
    [
      templateStyleActions,
      vm.promptRequired,
      fragment,
      promptPlaceholder,
      mentionEmptyLabel,
      onPromptChange,
      handleAtMentionsChange,
      stableReferences,
      referenceKinds,
      caretProvider,
      promptEditorRef,
      stableMentionTokens,
      promptLayer,
    ],
  );

  // The first image the model is sent: the picks in rail order, crops after node rows.
  const subjectImageUrl = mentionedUrls.image[0];

  return (
    <GeneratePanel
      models={stableModels}
      catalogModels={templateModels}
      onPickTemplate={onPickTemplate}
      model={vm.model}
      mode={vm.mode}
      modeOptions={availableModes}
      promptRequired={vm.promptRequired}
      params={stableParams}
      references={stableReferences}
      subjectImageUrl={subjectImageUrl}
      referenceKinds={referenceKinds}
      creditText={creditText}
      creditDetail={creditDetail}
      creditAlso={creditAlso}
      executeRefusal={executeRefusal}
      promptSlot={promptSlot}
      onExit={closeActivePanel}
      onOpenPromptFullscreen={vm.promptRequired && fragment ? openPromptFullscreen : undefined}
      onSelectModel={onSelectModel}
      onToggleMode={onToggleMode}
      onChangeParams={onChangeParams}
      onAddReference={onAddReference}
      referencePicking={referencePicking}
      onRemoveReference={onRemoveReference}
      onInsertReference={handleInsertReference}
      onFocus={onFocus}
      focusPicking={focusPicking}
      styleCap={vm.styleCap}
      styleImages={stableStyleImages}
      onStylePick={onStylePick}
      stylePicking={stylePicking}
      onRemoveStyle={onRemoveStyle}
      pendingFocus={pendingFocus}
      onExecute={onExecute}
    />
  );
}

/**
 * The Generate panel's canvas integration point. Rendered once inside the
 * ReactFlow subtree; shows nothing until an image node's Generate panel is
 * opened, then floats {@link GeneratePanel} below that node.
 * @param props - Live nodes / edges and the project / space ids.
 * @returns The floating Generate panel, or null when none is open.
 */
export function GeneratePanelContainer(
  props: GeneratePanelContainerProps,
): React.JSX.Element | null {
  const nodeId = useOpenPanelNode('generate', props.nodes);
  if (nodeId == null) return null;
  return (
    <CatalogGatedFrame nodeId={nodeId} modality='image'>
      {/* key={nodeId} makes switching the panel to another node a full REMOUNT:
          promptText / promptTextRef reset to the new node's fresh state, so a
          prompt typed for node A can never be submitted to node B (nor can the
          execute button show A's enabled state on B). */}
      <GeneratePanelBody {...props} nodeId={nodeId} key={nodeId} />
    </CatalogGatedFrame>
  );
}
