// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The audio Generate panel's canvas integration: everything the presentational
 * panel needs, read off live Yjs and the model catalog.
 *
 * Its own container rather than a branch in the video one, for the same reason
 * that one is not a branch of the image one: what a panel READS differs. This
 * one reads a live voice list off an endpoint and resolves the voice param
 * under whichever name the active vendor gave it. What the three do share —
 * the task envelope, the execute gate, the prompt editor, the reference rail —
 * they share by calling the same code.
 */

import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';

import type { OutputCount, Voice } from '@breatic/shared';

import { voicesApi } from '@web/data/api/voices';
import { firstVoiceKey, firstVoiceQuery } from '@web/spaces/canvas/generate/first-voice-query';
import {
  getLyricsFragment,
  getPromptFragment,
  isNodeLocked,
  readCanvasGraph,
  removeEdge,
  setNodeMode,
  setNodeModel,
  setNodeOutputCount,
  setNodeParams,
} from '@web/data/yjs/canvas-space';
import { docName } from '@web/data/yjs/manager';
import { checkAdd } from '@web/data/yjs/space-write';
import type { CanvasEdge } from '@web/data/yjs/canvas-space';
import { useTextBodies } from '@web/data/yjs/use-text-body';
import { useTranslation } from '@web/i18n/use-translation';
import { LONG_TOAST_MS, toast } from '@web/lib/toast';
import {
  audioMissing,
  audioSlotsForModel,
  modelTakesLyrics,
  AUDIO_SLOTS,
} from '@web/spaces/canvas/generate/audio-slots';
import { slotForPurpose, slotRefusalKey } from '@web/spaces/canvas/generate/slots';
import { useEndPickWhenSlotGone } from '@web/spaces/canvas/generate/use-end-pick-when-slot-gone';
import {
  mentionDurations,
  mentionedReferenceUrls,
  missingReferenceKind,
  NO_REFERENCE_KINDS,
  poolCounts,
  poolKindOf,
  poolParams,
} from '@web/spaces/canvas/generate/reference-urls';
import { useReferenceKinds } from '@web/spaces/canvas/generate/use-reference-kinds';
import type { AudioSlot } from '@web/spaces/canvas/generate/audio-slots';
import {
  AUDIO_MODE_OPTIONS,
  audioModeOption,
  promptLabelKeyOf,
} from '@web/spaces/canvas/generate/audio-mode-options';
import {
  buildAudioPanelViewModel,
  withListDefaultVoice,
} from '@web/spaces/canvas/generate/audio-panel-view-model';
import { useRunCheck } from '@web/spaces/canvas/generate/use-credit-estimate';
import { audioEstimateInput } from '@web/spaces/canvas/generate/audio-task-payload';
import { audioTaskRequest } from '@web/spaces/canvas/generate/node-task-request';
import { AudioGeneratePanel } from '@web/spaces/canvas/generate/AudioGeneratePanel';
import { useCanvasContext } from '@web/spaces/canvas/canvas-context';
import { deriveReferences } from '@web/spaces/canvas/generate/derive-references';
import type { ReferenceRailItem } from '@web/spaces/canvas/generate/derive-references';
import {
  checkParamCombination,
  evaluateExecute,
  extractPromptText,
  getLocale,
  type ModelEntry,
} from '@breatic/shared';
import { wireParams } from '@web/spaces/canvas/generate/stand-in';
import {
  CatalogGatedFrame,
  useOpenPanelNode,
} from '@web/spaces/canvas/generate/generate-panel-frame';
import { modelCatalogQuery } from '@web/data/model-catalog-query';
import { resolveModelSwitch, resolveParamsEdit } from '@web/spaces/canvas/generate/model-params';
import {
  filterAvailableModes,
  filterModelsByMode,
  resolveAvailableMode,
  resolveModeSwitch,
} from '@web/spaces/canvas/generate/mode-selection';
import { allGenerationModels, modelsForModality } from '@web/spaces/canvas/generate/modality-buckets';
import { PromptEditor, useEndFullscreenEditor } from '@web/spaces/canvas/generate/PromptEditor';
import { PromptNotUsedNotice } from '@web/spaces/canvas/generate/PromptNotUsedNotice';
import { promptFullscreenTitle } from '@web/spaces/canvas/generate/prompt-fullscreen-title';
import { clearSlot } from '@web/spaces/canvas/generate/slot-write';
import { useContentStable } from '@web/lib/use-content-stable';
import { useGenerateSubmitState } from '@web/spaces/canvas/generate/use-generate-submit-state';
import {
  isGenerating,
  submitGeneration,
  useGenerating,
} from '@web/spaces/canvas/generate/submit-generation';
import { useVoiceList } from '@web/spaces/canvas/generate/use-voice-list';
import { voiceDisplayName } from '@web/spaces/canvas/generate/voice-list-state';
import { voiceParamName } from '@web/spaces/canvas/generate/voice-param';
import { useApplyTemplate, useTemplateStyleActions, type PlaceTemplate } from '@web/spaces/canvas/generate/use-apply-template';
import { evaluateNodeGate } from '@web/spaces/canvas/node-gate';
import { warnNodeGate } from '@web/spaces/canvas/node-gate-toast';
import { asContentView, type NodeRef } from '@web/data/yjs/node-view';
import { useCanvasSession, useCanvasSessionStore } from '@web/spaces/canvas/canvas-context';

/** Empty text map, for the pass that only needs to know WHICH rows exist. */
const EMPTY_TEXT: ReadonlyMap<string, string> = new Map();


interface AudioGeneratePanelContainerProps {
  /** Live canvas node views (target + reference sources). */
  nodes: ReadonlyArray<NodeRef>;
  /** Live canvas edges (incoming = references). */
  edges: ReadonlyArray<CanvasEdge>;
  /** Project the canvas space belongs to. */
  projectId: string;
  /** Canvas space id. */
  spaceId: string;
  /** Reads who made the newest document write, for the message a mode switch shows. */
  getLastWriteWasLocal: () => boolean;
  /** Places a picked template around the node (inner#1345), as `CanvasSpace` places a proposal. */
  placeTemplate: PlaceTemplate;
}

/**
 * The panel body, mounted once a catalog is in hand.
 * @param root0 - Container props plus the node the panel is open on.
 * @param root0.nodeId - The node the panel is open on.
 * @param root0.nodes - Live canvas node views.
 * @param root0.edges - Live canvas edges.
 * @param root0.projectId - Project the canvas space belongs to.
 * @param root0.spaceId - Canvas space id.
 * @param root0.getLastWriteWasLocal - Reads who made the newest document write.
 * @param root0.placeTemplate - Places a picked template around the node.
 * @returns The wired audio panel.
 */
function AudioGeneratePanelBody({
  nodeId,
  nodes,
  edges,
  projectId,
  spaceId,
  getLastWriteWasLocal,
  placeTemplate,
}: AudioGeneratePanelContainerProps & { nodeId: string }): React.JSX.Element {
  const t = useTranslation();
  const closeActivePanel = useCanvasSession((s) => s.closeActivePanel);
  const endPick = useCanvasSession((s) => s.endPick);
  const startReferencePick = useCanvasSession((s) => s.startReferencePick);
  const startRefAudioPick = useCanvasSession((s) => s.startRefAudioPick);
  const startSourceRecordingPick = useCanvasSession((s) => s.startSourceRecordingPick);
  const startMusicSongPick = useCanvasSession((s) => s.startMusicSongPick);
  const startCoverSongPick = useCanvasSession((s) => s.startCoverSongPick);
  const startMusicMelodyPick = useCanvasSession((s) => s.startMusicMelodyPick);
  const startMusicVocalPick = useCanvasSession((s) => s.startMusicVocalPick);
  const startSoundVideoPick = useCanvasSession((s) => s.startSoundVideoPick);
  const startMoodImagePick = useCanvasSession((s) => s.startMoodImagePick);
  /** Which store action starts each slot's pick. */
  const startPick = React.useMemo(
    (): Record<AudioSlot, (id: string) => void> => ({
      sourceRecording: startSourceRecordingPick,
      refAudio: startRefAudioPick,
      soundVideo: startSoundVideoPick,
      moodImage: startMoodImagePick,
      musicSong: startMusicSongPick,
      coverSong: startCoverSongPick,
      musicMelody: startMusicMelodyPick,
      musicVocal: startMusicVocalPick,
    }),
    [
      startSourceRecordingPick,
      startRefAudioPick,
      startSoundVideoPick,
      startMoodImagePick,
      startMusicSongPick,
      startCoverSongPick,
      startMusicMelodyPick,
      startMusicVocalPick,
    ],
  );
  const referencePicking = useCanvasSession(
    (s) => s.pickSession?.nodeId === nodeId && s.pickSession.purpose === 'reference',
  );
  const { caretProvider } = useCanvasContext();

  const queryClient = useQueryClient();
  const { data: catalog } = useQuery(modelCatalogQuery());
  // A template's nodes can run in other node types than the panel's.
  const templateModels = React.useMemo(() => allGenerationModels(catalog), [catalog]);
  const models = React.useMemo(() => modelsForModality(catalog, 'audio'), [catalog]);
  const availableModes = React.useMemo(
    () => filterAvailableModes(AUDIO_MODE_OPTIONS, models),
    [models],
  );
  // The node's own mode, kept only while this deployment still offers it: a
  // mode whose models all went away falls back rather than opening a panel
  // with nothing to run, and putting the models back reads as that mode again.
  const storedMode = React.useMemo(
    () => asContentView(nodes.find((n) => n.id === nodeId)?.data)?.mode,
    [nodes, nodeId],
  );
  const mode = resolveAvailableMode(storedMode, availableModes) ?? '';
  // What the picker offers has to be what this mode can run. The union of both
  // buckets is the right input for the availability gate above and for the view
  // model's own narrowing; handing it to the picker lists sound-effect, music
  // and vocal-remover models under text to speech, where selecting one writes a
  // model the next render resolves straight back.
  const modeModels = React.useMemo(
    () => filterModelsByMode(models, mode),
    [models, mode],
  );

  const {
    lyricsText,
    lyricsTextRef,
    onLyricsChange,
    lyricsEditorRef,
    promptText,
    promptTextRef,
    onPromptChange,
    promptEditorRef,
  } = useGenerateSubmitState();
  // The press lives in the run-once registry, so a reopened panel still
  // shows it waiting (inner#1490).
  const isSubmitting = useGenerating(spaceId, nodeId);
  // The ids the prompt `@`-mentions right now, as the image panel keeps them
  // (inner#2082): the ref is read at click time so the submit sends exactly
  // what the prompt says then; the state copy prices what the run sends.
  const atMentionedRef = React.useRef<string[]>([]);
  const [atMentioned, setAtMentioned] = React.useState<readonly string[]>([]);
  const handleAtMentionsChange = React.useCallback((sourceIds: string[]) => {
    atMentionedRef.current = sourceIds;
    setAtMentioned((was) => (was.join('\n') === sourceIds.join('\n') ? was : sourceIds));
  }, []);

  // Read during render: `getPromptFragment` is a synchronous document read with
  // no side effect, and null means the node has no seeded prompt for this mode — the panel
  // then says so instead of offering an editor that stores nothing. Resolving
  // it after the first commit would make that sentence the first thing every
  // modern node's panel renders.
  // Each mode keeps its own prompt (#2218), so a mode switch binds the editor
  // to that mode's words.
  const fragment = React.useMemo(
    () => getPromptFragment(projectId, spaceId, nodeId, mode),
    [projectId, spaceId, nodeId, mode],
  );

  // The ids come off `deriveReferences` itself, so the followed set and the
  // rendered rows cannot drift. Following every text node on the board instead
  // would rebuild this on every keystroke anyone types anywhere.
  const textNodeIds = React.useMemo(
    () => [
      ...new Set(
        deriveReferences(nodeId, nodes, edges, EMPTY_TEXT)
          .filter((row) => row.sourceNodeType === 'text')
          .map((row) => row.sourceNodeId),
      ),
    ],
    [nodeId, nodes, edges],
  );
  const textById = useTextBodies(projectId, spaceId, textNodeIds);
  const derivedReferences = React.useMemo(
    () => deriveReferences(nodeId, nodes, edges, textById),
    [nodeId, nodes, edges, textById],
  );

  const nodeVm = React.useMemo(
    () => buildAudioPanelViewModel({ nodeId, nodes, edges, models, mode }),
    [nodeId, nodes, edges, models, mode],
  );
  // With no voice held, the first voice of the model's list is the voice
  // (user 2026-09-29). Asked for only while it would be used.
  const { data: firstVoice } = useQuery({
    ...firstVoiceQuery(queryClient, nodeVm.model),
    enabled: nodeVm.model !== '' && nodeVm.voiceRequired && !nodeVm.voiceChosen,
  });
  const vm = React.useMemo(
    () => withListDefaultVoice(nodeVm, firstVoice),
    [nodeVm, firstVoice],
  );

  // Read during render for the same reason the prompt fragment is: a
  // synchronous document read, seeded with the node, never created here.
  const lyricsFragment = React.useMemo(
    () => getLyricsFragment(projectId, spaceId, nodeId, mode),
    [projectId, spaceId, nodeId, mode],
  );
  // What this mode's boxes are called, which is this panel's to word.
  const modeOption = audioModeOption(mode);
  // Both off the model: which places it collects material in, and whether it
  // keeps the words to sing in a box of its own. A mode two models serve
  // differently is drawn differently for each.
  // Read off the content-stable params: the view model rebuilds on every
  // canvas mutation, and the slots flow into the memoised panel.
  const params = useContentStable(vm.params);
  const slots = React.useMemo(
    () => audioSlotsForModel(vm.modelEntry, mode, params),
    [vm.modelEntry, mode, params],
  );
  /** Whether this run shows a lyrics box, and so insists on what goes in it. */
  const lyrics = modelTakesLyrics(vm.modelEntry, mode, params);
  /** The lyrics box's words while the box is on the panel: asked for, and seeded on the node. */
  const shownLyricsFragment = lyrics ? lyricsFragment : null;
  /** The slot whose pick is running on this node, if any. */
  const activeSlot = useCanvasSession((s) => {
    const session = s.pickSession;
    if (session?.nodeId !== nodeId) return undefined;
    const name = slotForPurpose(session.purpose);
    return name !== undefined && name in AUDIO_SLOTS
      ? (name as AudioSlot)
      : undefined;
  });
  const sessionStore = useCanvasSessionStore();
  const onPickSlot = React.useCallback(
    (slot: AudioSlot) => {
      const session = sessionStore.getState().pickSession;
      const purpose = AUDIO_SLOTS[slot].purpose;
      // Clicking the slot whose pick is already running ends it; clicking
      // another one moves the pick to that slot.
      if (session?.nodeId === nodeId && session.purpose === purpose) {
        endPick();
        return;
      }
      startPick[slot](nodeId);
    },
    [sessionStore, startPick, endPick, nodeId],
  );
  // A slot's ✕: clears the node's pick-time copy, and deliberately leaves a
  // running pick running — the ✕ renders whenever the slot holds something,
  // pick or no pick, so that a stale copy is always removable
  // (`generate-tools.tsx`). Clearing mid-pick lands on empty with the canvas
  // still offering candidates, which is the state the user asked for.
  const onClearSlot = React.useCallback(
    (slot: AudioSlot) => clearSlot(projectId, spaceId, nodeId, AUDIO_SLOTS[slot]),
    [projectId, spaceId, nodeId],
  );
  useEndPickWhenSlotGone(nodeId, slots, getLastWriteWasLocal);

  // It rebuilds with the view model, which rebuilds on every canvas mutation
  // — every frame of any node drag — and flows into React.memo components
  // (the panel, and the rail under it).
  const references = useContentStable(derivedReferences);
  // The picked slot URLs and what to paint for them are two more fresh objects
  // per view-model build. One unstable prop is enough to make the panel's memo
  // — and every memoised child under it — re-render on every frame of a drag.
  const stableSlotUrls = useContentStable(vm.slotUrls);
  const stableSlotThumbnails = useContentStable(vm.slotThumbnails);

  // Every write re-derives from live Yjs at click time: the render closure goes
  // stale the moment a collaborator edits the node, and writing off it would
  // clobber their edit.
  const onPickTemplate = useApplyTemplate(projectId, spaceId, nodeId, templateModels, placeTemplate);
  const templateStyleActions = useTemplateStyleActions(projectId, spaceId, nodeId);
  const freshContent = React.useCallback(() => {
    const graph = readCanvasGraph(projectId, spaceId);
    return asContentView(graph.nodes.find((n) => n.id === nodeId)?.data);
  }, [projectId, spaceId, nodeId]);
  const freshVm = React.useCallback((atMentionedSourceIds?: ReadonlySet<string>) => {
    const graph = readCanvasGraph(projectId, spaceId);
    const built = buildAudioPanelViewModel({ nodeId, nodes: graph.nodes, edges: graph.edges, models, mode, atMentionedSourceIds });
    // The same default the render applied, read off the cache at click time.
    return withListDefaultVoice(
      built,
      queryClient.getQueryData<Voice | null>(firstVoiceKey(built.model)),
    );
  }, [projectId, spaceId, nodeId, models, mode, queryClient]);

  const voices = useVoiceList(vm.model);
  // The stored voice is an id; the trigger shows a name. One fetch per stored
  // id, cached by react-query — the list itself may not have been opened, and
  // when it has, the id may be on a page nobody scrolled to.
  const { data: selectedVoice } = useQuery({
    queryKey: ['voice', vm.model, vm.voiceSelectedId],
    queryFn: () => voicesApi.get(vm.model, vm.voiceSelectedId ?? ''),
    enabled: vm.model !== '' && vm.voiceSelectedId !== null,
  });

  const onToggleMode = React.useCallback(
    (next: string) => {
      // Read the node fresh — a collaborator may have changed its per-mode
      // model memory or its params since this render — and write the switch in
      // one transaction.
      const { model, paramsByModel } = resolveModeSwitch(freshContent(), next, models);
      // An empty model would clobber the node's stored model AND every model's
      // records. Unreachable while the picker offers only modes that resolve
      // one; kept as defence against a layer above breaking.
      if (!model) return;
      setNodeMode(projectId, spaceId, nodeId, next, model, paramsByModel);
    },
    [models, projectId, spaceId, nodeId, freshContent],
  );

  const onSelectModel = React.useCallback(
    (modelId: string) => {
      const picked = models.find((m) => m.name === modelId);
      if (!picked) {
        // The catalog refetched and dropped this model between render and
        // click — say so rather than silently ignore the selection.
        toast.error(t('canvas.generatePanel.modelUnavailable'));
        return;
      }
      const { paramsByModel } = resolveModelSwitch(freshContent(), picked);
      setNodeModel(projectId, spaceId, nodeId, mode, modelId, paramsByModel);
    },
    [models, projectId, spaceId, nodeId, mode, freshContent, t],
  );

  const onChangeParams = React.useCallback(
    (partial: object) => {
      // Keyed on the RESOLVED model — the one whose controls were just used.
      // The node's stored model can be absent or no longer offered, and keying
      // the record on that would write the edit where the panel never reads it.
      const paramsByModel = resolveParamsEdit(
        freshContent(),
        partial,
        freshVm().model,
      );
      setNodeParams(projectId, spaceId, nodeId, paramsByModel);
    },
    [projectId, spaceId, nodeId, freshVm, freshContent],
  );
  const onChangeOutputCount = React.useCallback(
    (count: OutputCount): void => setNodeOutputCount(projectId, spaceId, nodeId, count),
    [projectId, spaceId, nodeId],
  );

  const onVoicePick = React.useCallback(
    (voice: Voice) => {
      const fresh = freshVm();
      // The list belongs to the model the panel rendered with. A collaborator
      // switching the model between that render and this click leaves an id
      // from the outgoing vendor's domain in hand, and the incoming model's
      // record is no place for it.
      if (fresh.model !== vm.model) {
        toast.warning(t('canvas.generatePanel.voiceModelChanged'));
        return;
      }
      const name = voiceParamName(fresh.modelEntry);
      // A model with no voice param has no picker open, so this is unreachable
      // from the UI; writing under a made-up key would put a value where the
      // submit reads none.
      if (!name) return;
      // The row carries the name the trigger shows. Seeding it here is what
      // keeps that trigger off a round trip whose only job is to fetch back
      // what the user just clicked.
      queryClient.setQueryData(['voice', fresh.model, voice.id], voice);
      const paramsByModel = resolveParamsEdit(
        freshContent(),
        { [name]: voice.id },
        fresh.model,
      );
      setNodeParams(projectId, spaceId, nodeId, paramsByModel);
      // Closing the voice list is the settings pill's own doing (it closes on
      // pick), so this callback has no reason to reach for the list handle.
    },
    [projectId, spaceId, nodeId, freshVm, freshContent, vm.model, queryClient, t],
  );

  const onAddReference = React.useCallback(() => {
    const session = sessionStore.getState().pickSession;
    if (session?.nodeId === nodeId && session.purpose === 'reference') {
      endPick();
    } else {
      startReferencePick(nodeId);
    }
  }, [sessionStore, startReferencePick, endPick, nodeId]);

  const onRemoveReference = React.useCallback(
    (item: ReferenceRailItem) => {
      removeEdge(projectId, spaceId, item.refId);
    },
    [projectId, spaceId],
  );
  // Which of the two boxes is open while both are there (#1201): the style box
  // each time the panel shows another pair of boxes, that is, whenever the
  // lyrics box changes words (each mode keeps its own) or goes away.
  const [expanded, setExpanded] = React.useState<'prompt' | 'lyrics'>('prompt');
  const [seenLyrics, setSeenLyrics] = React.useState(shownLyricsFragment);
  if (seenLyrics !== shownLyricsFragment) {
    setSeenLyrics(shownLyricsFragment);
    setExpanded('prompt');
  }
  // A run whose style box is left out (Mureka V9.5 Song composing from a
  // melody) shows its lyrics box; a lone box stays as it is.
  const shownBox = vm.promptRequired || !lyrics ? expanded : 'lyrics';
  // Set by the user's own click on a row, and spent once that box is shown.
  const focusOnOpen = React.useRef(false);
  const onExpand = React.useCallback((box: 'prompt' | 'lyrics') => {
    focusOnOpen.current = true;
    setExpanded(box);
  }, []);
  React.useEffect(() => {
    if (!focusOnOpen.current) return;
    focusOnOpen.current = false;
    (shownBox === 'lyrics' ? lyricsEditorRef : promptEditorRef).current?.focus();
  }, [shownBox, lyricsEditorRef, promptEditorRef]);
  // The rail's insert lands in the box on show: a chip put into the hidden
  // one would arrive where the writer cannot see it.
  const onInsertReference = React.useCallback(
    (item: ReferenceRailItem) => {
      const target =
        shownBox === 'lyrics' && lyricsEditorRef.current
          ? lyricsEditorRef.current
          : promptEditorRef.current;
      target?.insertReference(item);
    },
    [shownBox, promptEditorRef, lyricsEditorRef],
  );

  // The run as the click sends it: a model taking no prompt with these settings sends none, whatever the box
  // last held, and the lyrics go while the lyrics box is on the panel. Priced, and asked why no upstream here takes it (#1521), for the button and the click.
  // The references the prompt `@`-mentions, as the submit sends them, so the
  // price and the reason no upstream takes the run (#1521) read the same run.
  const mentionedUrls = React.useMemo(
    () => mentionedReferenceUrls({ references, atMentioned: new Set(atMentioned), nodes }),
    [references, atMentioned, nodes],
  );
  // And how long those run, as the video panel prices them: a price by the
  // second reads each sent track, and picks its upstream by that price.
  const mentionedDurations = React.useMemo(
    () => mentionDurations(vm.pool, { references, atMentioned: new Set(atMentioned), nodes }),
    [vm.pool, references, atMentioned, nodes],
  );
  const estimateInput = audioEstimateInput({ ...vm, params, referenceUrls: mentionedUrls, mentionDurations: mentionedDurations }, slots, vm.promptRequired ? extractPromptText(promptText) : '', lyrics ? lyricsText : undefined);
  const { creditText, creditDetail, refusalText, latestRefusal } = useRunCheck(vm.modelEntry, estimateInput, catalog?.credit_multiplier ?? 1, projectId, nodes, {
    references: references.filter((row) => atMentioned.includes(row.sourceNodeId)),
    slots: slots.map((slot) => AUDIO_SLOTS[slot]),
  });
  const onExecute = React.useCallback((): void => {
    // Every execute-critical value is read synchronously here, never from a
    // render closure that batching and live collaboration make stale.
    if (isGenerating(spaceId, nodeId)) return;
    const gateBlock = evaluateNodeGate({
      locked: isNodeLocked(projectId, spaceId, nodeId),
    });
    if (gateBlock) {
      warnNodeGate(t(gateBlock.toastKey));
      return;
    }
    const fresh = freshVm(new Set(atMentionedRef.current));
    // Serialize at click time: a text chip substitutes its source node's
    // CURRENT words, and that node may have been edited since the last
    // keystroke here; a media chip is written as the reference it sends.
    const freshPrompt = fresh.promptRequired
      ? (promptEditorRef.current?.serializePrompt(fresh.mentionTokens) ?? promptTextRef.current)
      : '';
    const pooled = poolParams(fresh.pool, fresh.referenceUrls);
    const missing = audioMissing(fresh.modelEntry, mode, fresh.slotUrls, fresh.params, pooled);
    const freshLyrics = lyrics
      ? (lyricsEditorRef.current?.serializePrompt() ?? lyricsTextRef.current)
      : undefined;
    const maxInputChars = fresh.modelEntry?.max_input_chars;
    const verdict = evaluateExecute({
      promptText: freshPrompt,
      model: fresh.model,
      nodeExists: fresh.nodeExists,
      // The synchronous registry read above already answered this, and earlier
      // than a state flag can.
      isSubmitting: false,
      promptRequired: fresh.promptRequired,
      maxInputChars,
      voiceRequired: fresh.voiceRequired,
      voiceChosen: fresh.voiceChosen,
      speakersShort: fresh.speakersShort,
      linesEmpty: fresh.dialogueNames !== null && extractPromptText(freshPrompt).length === 0,
      ...tooShort(fresh.modelEntry, fresh.params),
      missing,
      pools: poolCounts(fresh.pool, fresh.referenceUrls),
      lyricsRequired: lyrics,
      lyricsText: freshLyrics,
      inputRefusal: latestRefusal.current,
    });
    if (verdict?.message !== undefined) {
      toast.warning(verdict.message, { duration: LONG_TOAST_MS });
      return;
    }
    if (verdict != null) {
      // Written out so the check that every id reaches a real message in
      // every catalog can see it.
      if (verdict.refusal === 'too-many-references') {
        toast.warning(t('canvas.generatePanel.errorTooManyReferences', verdict.over));
        return;
      }
      // An empty pool param is filled by `@`, not by a slot, as on the video panel.
      const key =
        poolKindOf(fresh.pool, verdict.slot) !== undefined
          ? 'canvas.generatePanel.errorNoReferenceMention'
          : slotRefusalKey(
            AUDIO_SLOTS,
            audioSlotsForModel(fresh.modelEntry, mode, fresh.params),
            verdict,
          );
      // `max` comes from the same value the gate judged by, so the sentence
      // can never name a limit other than the one that refused.
      const name = verdict.param === undefined ? '' : t(`canvas.generatePanel.param.${verdict.param}`);
      if (key) toast.warning(t(key, { max: maxInputChars ?? 0, name, kind: missingReferenceKind(fresh.pool, missing[0] ?? []) }));
      return;
    }
    // Unreachable past the gate above — `no-model` covers it — and stated so
    // the payload builder gets an entry rather than undefined.
    const modelEntry = fresh.modelEntry;
    if (!modelEntry) return;

    // The result is written into this node by the server, past the size
    // gate, so a Space that cannot take an add sends nothing (design 5.2).
    if (!checkAdd(docName.canvasSpace(projectId, spaceId)).ok) return;
    submitGeneration({
      spaceId,
      nodeId,
      panelKind: 'generateAudio',
      // No audio model has relaxed moderation.
      keyPlan: undefined,
      // The same build a proposal card's run makes for this node (inner#2193):
      // the mode the view model above was built for, its own slots so a pick
      // made for the other mode cannot ride along, and the lyrics only on a
      // mode that collects them.
      buildPayload: () =>
        audioTaskRequest({ projectId, spaceId, nodeId }, modelEntry, fresh, {
          mode,
          slots,
          promptText: freshPrompt,
          lyricsText: freshLyrics,
        }),
    });
  }, [
    nodeId,
    projectId,
    spaceId,
    freshVm,
    t,
    lyrics,
    mode,
    slots,
    // Stable for this mount's lifetime; listed because they come from a hook,
    // where the linter cannot see that for itself.
    lyricsEditorRef,
    lyricsTextRef,
    promptEditorRef,
    promptTextRef,
    latestRefusal,
  ]);

  // Depended on BY VALUE, not via `t`: `t` is a stable module-level function
  // whose identity never changes on an in-session locale switch, so depending
  // on it alone would freeze this copy in the old language.
  // What the box asks for rides on the mode (`audio-mode-options`): the two
  // speech modes ask for lines to speak, sound effects for a description of a
  // sound. The fallback is where the types land rather than a state to expect:
  // `mode` is only empty when no mode is available, and `CatalogGatedFrame`
  // holds the panel shut in that case (`generate-panel-frame.tsx`).
  const promptPlaceholder = t(modeOption.placeholderKey);
  const promptLabelKey = promptLabelKeyOf(modeOption, vm.modelEntry);
  const promptLabel = promptLabelKey === undefined ? undefined : t(promptLabelKey);
  // The prompt box open full screen (inner#2115): the box on show, the same
  // one the rail inserts into. Each box carries its name when there are two.
  const [promptFullscreen, setPromptFullscreen] = React.useState<'prompt' | 'lyrics' | null>(null);
  const closePromptFullscreen = React.useCallback(() => setPromptFullscreen(null), []);
  const openPromptFullscreen = React.useCallback(() => setPromptFullscreen(shownBox), [shownBox]);
  const nodeName = asContentView(nodes.find((n) => n.id === nodeId)?.data)?.name;
  const twoBoxes = shownLyricsFragment !== null;
  // A box the panel stops showing closes its full screen.
  if (
    (promptFullscreen === 'prompt' && !(vm.promptRequired && fragment)) ||
    (promptFullscreen === 'lyrics' && shownLyricsFragment === null)
  ) {
    setPromptFullscreen(null);
  }
  useEndFullscreenEditor(
    spaceId,
    promptFullscreen === 'prompt' ? fragment : promptFullscreen === 'lyrics' ? shownLyricsFragment : null,
  );
  const promptLayer = React.useMemo(
    () => ({
      open: promptFullscreen === 'prompt',
      title: promptFullscreenTitle(nodeName, 'audio', twoBoxes ? promptLabel : undefined),
      onClose: closePromptFullscreen,
    }),
    [promptFullscreen, nodeName, twoBoxes, promptLabel, closePromptFullscreen],
  );
  // `t` stays the same function across a language switch; the lyrics title reads the active locale.
  const locale = getLocale();
  const lyricsLayer = React.useMemo(
    () => ({
      open: promptFullscreen === 'lyrics',
      title: promptFullscreenTitle(nodeName, 'audio', t('canvas.generatePanel.musicLyricsLabel')),
      onClose: closePromptFullscreen,
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the title reads the active locale
    [promptFullscreen, nodeName, t, locale, closePromptFullscreen],
  );
  const mentionEmptyLabel = t('canvas.generatePanel.mentionEmpty');
  // The model's pool says which `@` chips it uses (inner#2082); a model
  // declaring none greys every media chip, as before.
  const referenceKinds = useReferenceKinds(vm.pool);
  // A media chip's words follow the pool, and a new record on every derive
  // would rebuild the prompt slot each time the canvas moves.
  const stableMentionTokens = useContentStable(vm.mentionTokens);
  // The speakers by name and voice, kept the same object while both are the same.
  const dialogueKey =
    vm.dialogueNames === null
      ? undefined
      : JSON.stringify({
        names: vm.dialogueNames,
        voices: (vm.dialogueVoices ?? []).map((id) => (id === '' ? '' : voiceDisplayName(voices.state.voices, id))),
      });
  const dialogue = React.useMemo(
    () => (dialogueKey === undefined ? undefined : (JSON.parse(dialogueKey) as { names: string[]; voices: string[] })),
    [dialogueKey],
  );
  // A run that reads neither a prompt nor lyrics says so where the box would be (inner#2478).
  const promptNotUsed = !vm.promptRequired && !lyrics;
  const promptSlot = React.useMemo(
    () =>
      promptNotUsed ? (
        <PromptNotUsedNotice />
      ) : fragment ? (
        <PromptEditor
          templateStyleActions={templateStyleActions}
          ref={promptEditorRef}
          // Half height on a music mode: a style brief is a line or two, and
          // the box grows with whatever is typed into it either way.
          startingHeight={lyrics ? 'half' : 'full'}
          fragment={fragment}
          placeholder={promptPlaceholder}
          onTextChange={onPromptChange}
          // A media chip becomes a model input under the model's pool param
          // (inner#2082); a text chip serializes into the prompt itself.
          onAtMentionsChange={handleAtMentionsChange}
          references={references}
          referenceKinds={referenceKinds}
          mentionEmptyLabel={mentionEmptyLabel}
          caretProvider={caretProvider}
          mentionTokens={stableMentionTokens}
          dialogue={dialogue}
          fullscreenLayer={promptLayer}
        />
      ) : null,
    [
      promptNotUsed,
      templateStyleActions,
      promptLayer,
      dialogue,
      fragment,
      promptPlaceholder,
      onPromptChange,
      handleAtMentionsChange,
      references,
      referenceKinds,
      stableMentionTokens,
      mentionEmptyLabel,
      caretProvider,
      lyrics,
      promptEditorRef,
    ],
  );

  const lyricsPlaceholder = t('canvas.generatePanel.musicLyricsPlaceholder');
  const lyricsSlot = React.useMemo(
    () =>
      shownLyricsFragment ? (
        <PromptEditor
          ref={lyricsEditorRef}
          testId='generate-lyrics-editor'
          // One newline per line the user made. The prompt default puts a
          // blank line between blocks, which reads as prose; here the line
          // structure is the content and the vendor is handed it as typed.
          blockSeparator={'\n'}
          fragment={shownLyricsFragment}
          placeholder={lyricsPlaceholder}
          onTextChange={onLyricsChange}
          // The `@` chip carries no id to the vendor here; it substitutes the
          // source node's words into the lyrics string, the way it does in the
          // box above.
          onAtMentionsChange={noop}
          // The same pool the style box reads: a song's words are often
          // already written in a text node on the canvas, and `@` is how they
          // get in (user 2026-09-06). Media chips stay inert here even under a
          // model with a pool: the lyrics are words to sing, and a picture or
          // a track named inside them would reach the vendor as lyrics.
          references={references}
          referenceKinds={NO_REFERENCE_KINDS}
          mentionEmptyLabel={mentionEmptyLabel}
          caretProvider={caretProvider}
          fullscreenLayer={lyricsLayer}
        />
      ) : null,
    [
      lyricsLayer,
      shownLyricsFragment,
      lyricsPlaceholder,
      onLyricsChange,
      references,
      mentionEmptyLabel,
      caretProvider,
      lyricsEditorRef,
    ],
  );


  return (
    <AudioGeneratePanel
      models={modeModels}
      catalogModels={templateModels}
      onPickTemplate={onPickTemplate}
      model={vm.model}
      currentModel={vm.modelEntry}
      creditText={creditText}
      creditDetail={creditDetail}
      modelTakesPrompt={vm.takesPrompt}
      promptShown={vm.promptRequired}
      mode={mode}
      modeOptions={availableModes}
      voiceList={voices.state}
      voiceSelectedId={vm.voiceSelectedId}
      voiceSelectedName={selectedVoice?.name ?? null}
      references={references}
      referenceKinds={referenceKinds}
      referencePicking={referencePicking}
      slots={slots}
      slotUrls={stableSlotUrls}
      slotThumbnails={stableSlotThumbnails}
      activeSlot={activeSlot}
      onPickSlot={onPickSlot}
      onClearSlot={onClearSlot}
      params={params}
      executeRefusal={evaluateExecute({
        promptText,
        model: vm.model,
        nodeExists: vm.nodeExists,
        isSubmitting,
        promptRequired: vm.promptRequired,
        maxInputChars: vm.modelEntry?.max_input_chars,
        voiceRequired: vm.voiceRequired,
        voiceChosen: vm.voiceChosen,
        speakersShort: vm.speakersShort,
        linesEmpty: vm.dialogueNames !== null && extractPromptText(promptText).length === 0,
        ...tooShort(vm.modelEntry, vm.params),
        missing: audioMissing(vm.modelEntry, mode, vm.slotUrls, vm.params, poolParams(vm.pool, vm.referenceUrls)),
        pools: poolCounts(vm.pool, vm.referenceUrls),
        lyricsRequired: lyrics,
        lyricsText,
        inputRefusal: refusalText,
      })?.refusal ?? null}
      promptSlot={promptSlot}
      lyricsSlot={lyricsSlot}
      promptLabel={promptLabel}
      promptPlaceholder={promptPlaceholder}
      expanded={shownBox}
      onExpand={onExpand}
      promptFragment={fragment}
      lyricsFragment={shownLyricsFragment}
      onToggleMode={onToggleMode}
      onSelectModel={onSelectModel}
      onVoiceOpenChange={voices.onOpenChange}
      onVoiceQueryChange={voices.onQueryChange}
      onVoicePick={onVoicePick}
      onVoiceLoadMore={voices.onLoadMore}
      onAddReference={onAddReference}
      onRemoveReference={onRemoveReference}
      onInsertReference={onInsertReference}
      onChangeParams={onChangeParams}
      onExit={closeActivePanel}
      onOpenPromptFullscreen={(shownBox === 'lyrics' ? shownLyricsFragment : vm.promptRequired && fragment) ? openPromptFullscreen : undefined}
      outputCount={vm.outputCount}
      outputsPerRun={vm.outputsPerRun}
      onChangeOutputCount={onChangeOutputCount}
      onExecute={onExecute}
    />
  );
}

/**
 * Does nothing, stably.
 */
function noop(): void {
  // Intentionally empty.
}

/**
 * The text setting a run would send shorter than its model takes (inner#1825),
 * for the gate to name.
 * @param model - The active model.
 * @param params - Its params as the run sends them.
 * @returns The gate's input: the setting, or nothing when every one is long enough.
 */
function tooShort(model: ModelEntry | undefined, params: Readonly<Record<string, unknown>>): { paramTooShort?: string } {
  if (model === undefined) return {};
  const short = checkParamCombination(model, wireParams(model, params)).find((violation) => violation.rule === 'min_length');
  return short === undefined ? {} : { paramTooShort: short.param };
}

/**
 * The audio Generate panel's canvas integration point. Rendered once inside the
 * ReactFlow subtree; shows nothing until an audio node's Generate panel is
 * opened, then floats {@link AudioGeneratePanel} below that node.
 * @param props - Live nodes and edges, and the project / space ids.
 * @returns The floating panel, or null when none is open.
 */
export function AudioGeneratePanelContainer(
  props: AudioGeneratePanelContainerProps,
): React.JSX.Element | null {
  const nodeId = useOpenPanelNode('generateAudio', props.nodes);
  if (nodeId == null) return null;
  return (
    <CatalogGatedFrame nodeId={nodeId} modality='audio'>
      {/* key={nodeId} makes switching the panel to another node a full REMOUNT,
          so a prompt typed for node A can never be submitted to node B. */}
      <AudioGeneratePanelBody {...props} nodeId={nodeId} key={nodeId} />
    </CatalogGatedFrame>
  );
}
