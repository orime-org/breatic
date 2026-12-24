// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, LocateFixed, Plus } from 'lucide-react';
import * as React from 'react';

import { formatCredits, generationModeKey, getLocale, MAX_SPACES_PER_PROJECT, promptPlainText, runsOnRun, type CanvasProposal, type ProposalNode, type ModelCatalog, type ProposalPrice } from '@breatic/shared';
import { sumEstimates } from '@breatic/shared/pricing';

import { Button } from '@web/components/ui/button';
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from '@web/components/ui/popover';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { canvasApi } from '@web/data/api';
import { voicesApi } from '@web/data/api/voices';
import { withNames } from '@web/lib/slotted-text';
import { canvasMenuRows } from '@web/pages/project/chat/proposal-canvas-menu';
import { ProposalSurroundingsContext } from '@web/pages/project/chat/proposal-surroundings';
import { executeFailureMessage } from '@web/spaces/canvas/generate/execute-error-message';
import { withFirstVoices } from '@web/spaces/canvas/generate/first-voice-query';
import { runsOnGoneModel, runStepsFor } from '@web/spaces/canvas/generate/node-task-request';
import { useSpaceOpenRequestStore, type SpaceOpenRequest, type SpaceOpenRequestState } from '@web/stores/space-open-request';

import { ProposalAction, ProposalActions } from '@web/pages/project/chat/ProposalActions';
import { CreditLine } from '@web/spaces/canvas/_shared/CreditLine';
import { useTranslation } from '@web/i18n/use-translation';
import { toast } from '@web/lib/toast';
import { runOnce, useRunning } from '@web/stores/task-actions-in-flight';
import { cn } from '@web/lib/utils';
import {
  editsOf,
  entryOf,
  guidesOf,
  modelOf,
  nameOf,
  NOTHING,
  shapeOf,
  todosOf,
  writtenOf,
  type ChangedSetting,
  type ChangedWords,
  type NodeEdit,
} from '@web/pages/project/chat/proposal-card';
import type { KeyPlan } from '@web/data/api/byok';
import { keyPlanKey } from '@web/features/byok/byok-query';
import { WordDiff } from '@web/pages/project/chat/WordDiff';
import { AUDIO_MODE_OPTIONS } from '@web/spaces/canvas/generate/audio-mode-options';
import { choiceLabel } from '@web/spaces/canvas/generate/audio-settings';
import { IMAGE_MODE_OPTIONS } from '@web/spaces/canvas/generate/image-mode-selection';
import { paramLabelKey } from '@web/spaces/canvas/generate/model-controls';
import { VIDEO_MODE_OPTIONS } from '@web/spaces/canvas/generate/video-mode-options';
import { useCanvasRevealStore } from '@web/stores/canvas-reveal';
import { modelCatalogQuery } from '@web/data/model-catalog-query';
import { useCanvasStore, type ProposalOutcome, type ProposalPlacement } from '@web/stores';
import { valuesLine } from '@web/lib/values-line';

interface ProposalCardProps {
  /** The group the agent proposed, as the tool answered with it, with each generation's estimate (inner#2193). */
  proposal: CanvasProposal & { prices?: ProposalPrice[] };
  /** The tool call that answered with this proposal: one card's presses are told apart by it. */
  toolCallId: string;
}

/** Which button a press came from. */
type PressKind = 'place' | 'run';

/** Where a press's group landed. */
interface Placed {
  spaceId: string;
  /** The placed nodes, in proposal order. */
  nodeIds: readonly string[];
}

/** A canvas picked from the menu: one of the Project's, or a fresh one. */
type PickedCanvas = { spaceId: string } | 'new';

/**
 * Whether the request is still in play: the one being asked for, made or opened, or the one queued behind a canvas
 * being made.
 * @param state - The requests' state.
 * @param request - The request a press asked for.
 * @returns Whether it is.
 */
function inPlay(state: SpaceOpenRequestState, request: SpaceOpenRequest): boolean {
  if (state.status === 'none') return false;
  return state.request === request || (state.status === 'creating' && state.next === request);
}

/**
 * A whole wired group put on a canvas the user picks (#229), with a Place and a Run button (inner#2193).
 *
 * The card exists for the user who has said what they want in the chat and
 * does not know the canvas: it says what would be built, which model it runs
 * on, and what is left for them afterwards -- all before they press. Either
 * button asks which canvas first, then posts the proposal to that canvas, which
 * owns the viewport and decides where the group lands; Run then hands every
 * generation on it to the server, which runs them in upstream-to-downstream order.
 *
 * It remembers nothing between presses: pressing again builds another group,
 * and Run again runs another, the way picking twice from the library builds two
 * nodes.
 * @param root0 - The component props.
 * @param root0.proposal - The group the agent proposed.
 * @param root0.toolCallId - The tool call that answered with it.
 * @returns The card.
 */
export const ProposalCard = React.memo(function ProposalCard({
  proposal,
  toolCallId,
}: ProposalCardProps): React.JSX.Element | null {
  const t = useTranslation();
  // Read here, not handed down: the Spaces change whenever anyone in the Project comes or goes, and only the cards
  // need them.
  const { projectId, spaces, activeSpaceId } = React.useContext(ProposalSurroundingsContext);
  const requestProposalPlacement = useCanvasStore((s) => s.requestProposalPlacement);
  const [busy, setBusy] = React.useState<PressKind | null>(null);
  const [menu, setMenu] = React.useState<PressKind | null>(null);
  // The row the menus are placed against, held in state so a remounted row moves them with it.
  const [actions, setActions] = React.useState<HTMLDivElement | null>(null);
  const actionsRef = React.useMemo(() => ({ current: actions }), [actions]);
  const queryClient = useQueryClient();
  const { data: catalog } = useQuery(modelCatalogQuery());

  const shape = React.useMemo(() => shapeOf(proposal), [proposal]);
  // The card's words read the active locale, so the memos below that hold them name it (inner#2384).
  const locale = getLocale();
  // Where each generation's setup is found (the node's generation panel),
  // in the user's language.
  const panelLines = React.useMemo(
    () => ({ prompt: t('chat.proposal.promptReady'), settings: t('chat.proposal.settingsReady') }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the lines read the active locale
    [locale],
  );
  const todos = React.useMemo(() => todosOf(proposal, panelLines), [proposal, panelLines]);
  const words = React.useMemo(() => writtenOf(proposal), [proposal]);
  const guides = React.useMemo(() => guidesOf(proposal), [proposal]);
  // One note describes one model, so it is drawn only when the whole flow
  // runs on one. Three angles on three models leave it saying nothing anyone
  // can place.
  const model = React.useMemo(() => modelOf(proposal), [proposal]);
  // Named as the picker of the mode it runs in names it; its variant reads the active locale.
  const modelName = React.useMemo(
    () => nameOf(catalog, model, proposal.nodes.find((n) => n.role === 'generate' && n.model === model)?.mode),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the variant name reads the active locale
    [catalog, model, proposal, locale],
  );

  const rows = React.useMemo(() => canvasMenuRows(spaces, activeSpaceId), [spaces, activeSpaceId]);
  const full = spaces.length >= MAX_SPACES_PER_PROJECT;
  const total = React.useMemo(() => {
    const sum = sumEstimates((proposal.prices ?? []).map((price) => price.estimate));
    if (sum === undefined) return null;
    const credits = formatCredits(sum.credits, locale);
    // A sum holding a run that may cost more and one that may cost less bounds nothing either way, as the Agent's
    // total line says too; runs it leaves out are then named, since "about" alone would read as the whole cost.
    if (sum.ceiling && sum.left > 0) return t('chat.proposal.totalLeftOut', { credits, count: sum.left });
    if (sum.floor && !sum.ceiling) return t('chat.proposal.totalAtLeast', { credits });
    if (sum.ceiling && !sum.floor) return t('chat.proposal.totalAtMost', { credits });
    return t('chat.proposal.total', { credits });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the total line reads the active locale
  }, [proposal.prices, locale]);

  // Run waits in runOnce under one intent per card, so a press still on its way keeps the button waiting after the
  // card is drawn again (the Agent column folded and opened, the conversation switched back) and a second press joins
  // it. Place sends nothing: a later press of it takes over the placement still waiting (the canvas store's mailbox).
  const runIntent = `proposal-run:${toolCallId}`;
  const running = useRunning(runIntent) !== undefined;
  const waiting: PressKind | null = running ? 'run' : busy;

  // The canvas answers each press on the reply it carries, once the group is
  // placed or could not be. A failure is told in a toast as it is answered
  // (inner#1530), whether or not the card is still on screen; the button is
  // free to press again. A Space without room for it is told the same way, as
  // a warning (inner#1790), except while a refused document is rebuilt, which
  // said its own sentence once.
  const place = React.useCallback((kind: PressKind, canvas: PickedCanvas): Promise<Placed | null> => new Promise((resolve) => {
    const target = canvas === 'new' ? null : canvas.spaceId;
    let placedOn: string | null = target;
    // A canvas this press asked the page to make and the page could not: the page's own toast says why.
    let toldByPage = false;
    /**
     * The canvas's answer to this press: the nodes it placed, or why it placed nothing.
     * @param outcome - What became of the group.
     */
    const settle = (outcome: ProposalOutcome): void => {
      if (typeof outcome === 'object' && 'placed' in outcome) {
        resolve(placedOn === null ? null : { spaceId: placedOn, nodeIds: outcome.placed });
        return;
      }
      resolve(null);
      if (outcome === 'failed') {
        if (!toldByPage) toast.error(t('chat.proposal.failed'));
      } else if (outcome === 'conflict') {
        // The canvas has said why it stopped the press (inner#2039, inner#2429).
      } else if (outcome.reason !== 'resyncing') toast.warning(t('spaces.sizeCap.proposal'));
    };
    const placement: ProposalPlacement = { spaceId: target, proposal, card: toolCallId, kind, settle };
    requestProposalPlacement(placement);
    // The canvas this press's request opens, or makes, is the one the group goes to. A request that ends, or is
    // overtaken by another, before it opened a canvas leaves the group with nowhere to land.
    const request: SpaceOpenRequest = canvas === 'new' ? { type: 'canvas', fresh: true } : { type: 'canvas', spaceId: canvas.spaceId };
    let opened = false;
    let making = false;
    const stop = useSpaceOpenRequestStore.subscribe(({ state }) => {
      if (state.status === 'creating' && state.request === request) making = true;
      if (state.status === 'opened' && state.request === request && !opened) {
        opened = true;
        placedOn = state.spaceId;
        useCanvasStore.getState().bindProposalPlacement(placement, state.spaceId);
      }
      if (inPlay(state, request)) return;
      stop();
      if (opened) return;
      toldByPage = making;
      useCanvasStore.getState().dropProposalPlacement(placement);
    });
    useSpaceOpenRequestStore.getState().dispatch({ type: 'request', request });
  }), [proposal, toolCallId, requestProposalPlacement, t]);

  const press = React.useCallback((kind: PressKind, canvas: PickedCanvas): void => {
    if (kind === 'place') {
      setBusy('place');
      void place('place', canvas).finally(() => setBusy(null));
      return;
    }
    // The whole press is one run: the group is placed, then every generation on it is handed to the server, and its
    // key is sent again, and nothing more, while the answer is unknown.
    void runOnce(runIntent, {
      scope: 'generate',
      prepare: async () => {
        // The catalog the card drew with may still be loading; the panels read the same query. It is read before the
        // group goes out, so the canvas judges the landing with it (inner#2429).
        const models: ModelCatalog = catalog ?? (await queryClient.ensureQueryData(modelCatalogQuery()));
        const placed = await place('run', canvas);
        if (placed === null) return null;
        if (runsOnGoneModel({ projectId, spaceId: placed.spaceId, proposal, nodeIds: placed.nodeIds, catalog: models })) {
          toast.error(t('canvas.generatePanel.modelUnavailable'));
          return null;
        }
        // No panel opens on Run to read a model's voices, so they are read here.
        const steps = await withFirstVoices(queryClient, (firstVoiceOf) =>
          runStepsFor({ projectId, spaceId: placed.spaceId, proposal, nodeIds: placed.nodeIds, catalog: models, firstVoiceOf, keyPlan: queryClient.getQueryData<KeyPlan>(keyPlanKey(projectId)) }));
        return { project_id: projectId, space_id: placed.spaceId, steps };
      },
      send: (key, body: Parameters<typeof canvasApi.createRun>[0]) => canvasApi.createRun(body, key),
      onFailure: async (err) => {
        toast.error(await executeFailureMessage(err, t));
      },
    });
  }, [place, runIntent, catalog, queryClient, projectId, proposal, t]);

  const pick = React.useCallback((kind: PressKind, canvas: PickedCanvas): void => {
    // A picked menu stays clickable while it fades out; only a pick from the open menu is a press, so a double click
    // on a row is one.
    if (menu !== kind) return;
    setMenu(null);
    press(kind, canvas);
  }, [menu, press]);

  // A proposal on nodes already on a canvas goes to that canvas, with no menu (inner#2039).
  const boundTo = proposal.spaceId;
  const edits = React.useMemo(() => editsOf(proposal, catalog), [proposal, catalog]);
  // Apply and run is offered only when the card has something to generate, as Run sends what runsOnRun picks.
  const generates = React.useMemo(() => proposal.nodes.some(runsOnRun), [proposal]);
  const applyPress = React.useCallback((kind: PressKind): void => {
    if (boundTo !== undefined) press(kind, { spaceId: boundTo });
  }, [boundTo, press]);
  const locate = React.useCallback((nodeId: string): void => {
    if (boundTo === undefined) return;
    // The canvas opens, and shows and selects the node once it holds it.
    useSpaceOpenRequestStore.getState().dispatch({ type: 'request', request: { type: 'canvas', spaceId: boundTo } });
    useCanvasRevealStore.getState().reveal(boundTo, nodeId);
  }, [boundTo]);

  /**
   * The canvas menu one button opens.
   * @param kind - The button.
   * @param label - Its words.
   * @returns The button with its menu.
   */
  const withMenu = (kind: PressKind, label: string): React.JSX.Element => (
    <Popover open={menu === kind} onOpenChange={(open) => setMenu(open ? kind : null)}>
      {/* Placed against the whole row, so the menu lines up with the card whichever button opened it. */}
      <PopoverAnchor virtualRef={actionsRef} />
      <PopoverTrigger asChild>
        <ProposalAction data-testid={`proposal-${kind}`} runs={kind === 'run'} loading={waiting === kind} disabled={waiting !== null && waiting !== kind}>{label}</ProposalAction>
      </PopoverTrigger>
      <PopoverContent side='top' align='end' className='w-max min-w-48 max-w-72 p-1'>
        <p className='px-2 py-1.5 text-xs font-medium text-muted-foreground'>{t('chat.proposal.pickCanvas')}</p>
        <ScrollArea viewportClassName='max-h-56'>
          {rows.map((row) => (
            <Button key={row.id} data-testid={`proposal-canvas-${row.id}`} variant='ghost' size='menu-item' className='w-full justify-start gap-2' onClick={() => pick(kind, { spaceId: row.id })}>
              <span dir='auto' className='truncate'>{row.name}</span>
              {row.current ? <span className='ms-auto shrink-0 rounded-chrome-sm bg-muted px-1.5 text-xs text-muted-foreground'>{t('chat.proposal.currentCanvas')}</span> : null}
            </Button>
          ))}
        </ScrollArea>
        {rows.length > 0 ? <div className='my-1 h-px bg-border' /> : null}
        <Button
          data-testid='proposal-canvas-new'
          variant='ghost'
          size='menu-item'
          aria-disabled={full || undefined}
          className={cn('w-full justify-start gap-2', full && 'opacity-50')}
          onClick={() => (full ? toast.warning(t('project.space.error.limit', { max: MAX_SPACES_PER_PROJECT })) : pick(kind, 'new'))}
        >
          <Plus className='size-4' aria-hidden='true' />
          {t('chat.proposal.newCanvas')}
        </Button>
      </PopoverContent>
    </Popover>
  );

  // Words on their own are a flow too, so the card is drawn for anything
  // carrying nodes rather than only for something that generates.
  if (proposal.nodes.length === 0) return null;

  return (
    <div
      data-testid='proposal-card'
      className='mt-2 flex flex-col gap-3 rounded-overlay border border-border bg-popover px-3 py-2.5'
    >
      {proposal.rationale ? (
        <div className='text-sm font-semibold text-foreground'><bdi>{proposal.rationale}</bdi></div>
      ) : null}
      {boundTo !== undefined ? (
        <div data-testid='proposal-where' className='text-xs text-muted-foreground'>
          {withNames(t, 'chat.proposal.where', { name: proposal.spaceName ?? '' })}
        </div>
      ) : null}
      <div className='flex flex-wrap items-center gap-1.5 text-xs'>
        {shape.map((group, g) => (
          <React.Fragment key={`run-${String(g)}`}>
            {group.map((layer, l) => (
              // A divider or an arrow wraps with the layer after it, so a line never ends on one.
              <span key={`layer-${String(l)}`} className='flex items-center gap-1.5'>
                {g > 0 && l === 0 ? (
                  // Two runs side by side with nothing between them read as one.
                  // A divider rather than an arrow: an arrow would say the run on
                  // its left feeds the one on its right, which is what these two
                  // deliberately do not do.
                  <span
                    data-testid='proposal-divider'
                    aria-hidden='true'
                    className='text-muted-foreground'
                  >
                    |
                  </span>
                ) : null}
                {l > 0 ? (
                  <ArrowRight
                    data-testid='proposal-arrow'
                    className='h-3 w-3 flex-none text-muted-foreground rtl:-scale-x-100'
                    aria-hidden='true'
                  />
                ) : null}
                {/* Stacked, the way the confirmed demo draws a layer: three
                    takes of one thing read as three of a kind rather than as
                    a chain running left to right. */}
                <span className='flex flex-col gap-1'>
                  {layer.map((chip, c) => (
                    <span
                      key={`${chip.label}-${String(c)}`}
                      data-testid='proposal-chip'
                      data-existing={chip.existing || undefined}
                      data-removed={chip.removed || undefined}
                      className={cn(
                        'rounded-chrome border px-1.5 py-0.5',
                        chip.empty
                          ? 'border-dashed border-border text-muted-foreground'
                          : 'border-border text-foreground',
                        chip.removed && 'text-muted-foreground line-through',
                      )}
                    >
                      <bdi>{chip.label}</bdi>
                      {chip.existing && !chip.removed ? (
                        <span className='ms-1 rounded-chrome-sm bg-muted px-1.5 text-muted-foreground'>{t('chat.proposal.existing')}</span>
                      ) : null}
                    </span>
                  ))}
                </span>
              </span>
            ))}
          </React.Fragment>
        ))}
      </div>
      {edits.changes.map((edit) => (
        <NodeChanges key={edit.nodeId} edit={edit} catalog={catalog} onLocate={locate} />
      ))}
      {edits.reruns.length > 0 ? (
        <div data-testid='proposal-rerun' className='flex flex-col gap-1 text-xs'>
          <div className='font-medium text-foreground'>{t('chat.proposal.rerun')}</div>
          {edits.reruns.map((one) => (
            <div key={one.nodeId} className='flex items-center justify-between gap-2 text-muted-foreground'>
              <span dir='auto' data-testid='proposal-rerun-node' className='truncate'>{one.name}</span>
              <LocateButton nodeId={one.nodeId} onLocate={locate} />
            </div>
          ))}
        </div>
      ) : null}
      {edits.removedNodes.length > 0 || edits.removedEdges.length > 0 ? (
        <div data-testid='proposal-delete' className='flex flex-col gap-1 text-xs'>
          <div className='font-medium text-foreground'>{t('chat.proposal.delete')}</div>
          <ul className='list-disc ps-4 text-muted-foreground'>
            {edits.removedNodes.map((name, i) => (
              <li key={`node-${String(i)}`} data-testid='proposal-delete-node'>{withNames(t, 'chat.proposal.deleteNode', { name })}</li>
            ))}
            {edits.removedEdges.map((edge, i) => (
              <li key={`edge-${String(i)}`} data-testid='proposal-delete-edge'>{withNames(t, 'chat.proposal.deleteEdge', { from: edge.from, to: edge.to })}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {words.map((node, i) => (
        <WrittenWords key={`words-${String(i)}`} node={node} />
      ))}
      {model && proposal.modelNote ? (
        <div className='text-xs text-muted-foreground'>
          <span className='font-medium text-foreground'>{modelName}</span>
          {' · '}
          <bdi>{proposal.modelNote}</bdi>
        </div>
      ) : null}
      {todos.length > 0 ? (
        <div className='flex flex-col gap-1 text-xs text-muted-foreground'>
          {todos.map((group, g) => (
            <div key={`todo-${String(g)}`} data-testid='proposal-todo-group'>
              {/* Named wherever the proposal places more than one node: with
                  two on screen and one line under them, an unheaded line
                  leaves the user unable to tell which it is about. A
                  proposal of one node has nothing to tell it apart from. */}
              {proposal.nodes.length > 1 ? (
                <div className='font-medium text-foreground'>
                  {valuesLine(group.nodes)}
                </div>
              ) : null}
              <ul className='list-disc ps-4'>
                {group.notes.map((note, n) => (
                  <li key={`${String(g)}-${String(n)}`}>{note}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      ) : null}
      {guides.map((node, i) => (
        <WrittenWords key={`guide-${String(i)}`} node={node} />
      ))}
      {/* A total that names the runs it leaves out is longer than the narrowest card, so it wraps behind its star. */}
      <ProposalActions
        ref={setActions}
        lead={total === null ? null : <CreditLine text={total} testId='proposal-total' className='items-start whitespace-normal [&>svg]:mt-px [&>svg]:shrink-0' />}
      >
        {/* Run follows the total it spends, so the line reads as one sentence. */}
        {boundTo === undefined ? withMenu('run', t('chat.proposal.run')) : generates && (
          <ProposalAction data-testid='proposal-apply-run' runs loading={waiting === 'run'} disabled={waiting !== null && waiting !== 'run'} onClick={() => applyPress('run')}>
            {t('chat.proposal.applyAndRun')}
          </ProposalAction>
        )}
        {boundTo === undefined ? withMenu('place', t('chat.proposal.place')) : (
          <ProposalAction data-testid='proposal-apply' loading={waiting === 'place'} disabled={waiting !== null && waiting !== 'place'} onClick={() => applyPress('place')}>
            {t('chat.proposal.apply')}
          </ProposalAction>
        )}
      </ProposalActions>
    </div>
  );
});

/**
 * One node's words, already written, drawn in full under its name.
 *
 * Read here rather than after placing: a user who wants another version
 * asks for one in the chat, with nothing of theirs on the canvas to undo. Not
 * truncated -- a note they cannot finish reading is one they cannot judge,
 * and the chat column scrolls.
 * @param root0 - The component props.
 * @param root0.node - The written node.
 * @returns The block.
 */
const WrittenWords = React.memo(function WrittenWords({ node }: { node: ProposalNode }): React.JSX.Element {
  return (
    <div className='flex flex-col gap-1'>
      {/* Always named, unlike the to-do heading: a proposal with words in it
          carries a generation too -- the check turns away one that generates
          nothing -- so there is always a second node to tell this one apart
          from. */}
      <div
        data-testid='proposal-words-name'
        className='text-xs font-medium text-foreground'
      >
        <bdi>{node.name}</bdi>
      </div>
      <div
        data-testid='proposal-words'
        dir='auto'
        className='[unicode-bidi:plaintext] whitespace-pre-wrap rounded-chrome border border-border px-2 py-1.5 text-xs text-foreground'
      >
        {promptPlainText(node.prompt ?? [])}
      </div>
    </div>
  );
});

/**
 * The button that shows a node on its canvas.
 * @param root0 - The component props.
 * @param root0.nodeId - The node.
 * @param root0.onLocate - Shows it.
 * @returns The button.
 */
const LocateButton = React.memo(function LocateButton({ nodeId, onLocate }: { nodeId: string; onLocate: (nodeId: string) => void }): React.JSX.Element {
  const t = useTranslation();
  return (
    <Button data-testid='proposal-locate' variant='outline' size='compact' className='shrink-0 text-xs' icon={<LocateFixed className='size-3.5' aria-hidden='true' />} onClick={() => onLocate(nodeId)}>
      {t('chat.proposal.locate')}
    </Button>
  );
});

/** Every mode a generation panel offers, whichever kind of node it is for. */
const MODE_CODES: ReadonlySet<string> = new Set([...IMAGE_MODE_OPTIONS, ...VIDEO_MODE_OPTIONS, ...AUDIO_MODE_OPTIONS].map((option) => option.value));

/**
 * One value of a changed setting, named as the generation panel names it: a
 * mode, a model, a choice, or a voice.
 * @param root0 - The component props.
 * @param root0.field - The setting.
 * @param root0.value - The value.
 * @param root0.model - The model the node runs with it.
 * @param root0.catalog - The model catalog.
 * @returns The value's name.
 */
function SettingValue({ field, value, model, catalog }: { field: ChangedSetting['field']; value: string; model: string | undefined; catalog: ModelCatalog | undefined }): React.JSX.Element {
  const t = useTranslation();
  const spec = typeof field === 'string' || field.labelKey !== undefined ? undefined : entryOf(catalog, model)?.params[field.param];
  const { data: voice } = useQuery({
    queryKey: ['voice', model, value],
    queryFn: () => voicesApi.get(model ?? '', value),
    enabled: spec?.remote_source === 'voices' && value !== NOTHING,
  });
  if (field === 'mode') return <>{MODE_CODES.has(value) ? t(generationModeKey(value)) : value}</>;
  if (field === 'model') return <>{nameOf(catalog, value, undefined) ?? value}</>;
  if (field === 'multiShot') return <>{t(`canvas.generatePanel.storyboard.${value}`)}</>;
  if (spec?.remote_source === 'voices') return <bdi>{voice?.name ?? value}</bdi>;
  return <>{spec?.values === undefined && spec?.value_labels === undefined ? value : choiceLabel(spec, value, getLocale())}</>;
}

/**
 * What a proposal changes on one node already on the canvas (inner#2039): each
 * setting as its old value then its new one, and words rewritten word by word.
 * @param root0 - The component props.
 * @param root0.edit - The node's changes.
 * @param root0.catalog - The model catalog, for a model's name.
 * @param root0.onLocate - Shows the node on its canvas.
 * @returns The block.
 */
const NodeChanges = React.memo(function NodeChanges({
  edit,
  catalog,
  onLocate,
}: {
  edit: NodeEdit;
  catalog: ModelCatalog | undefined;
  onLocate: (nodeId: string) => void;
}): React.JSX.Element {
  const t = useTranslation();
  /**
   * What a setting is called on the card.
   * @param field - The setting.
   * @returns Its label.
   */
  const settingLabel = (field: ChangedSetting['field']): string => {
    if (typeof field !== 'string') {
      if (field.labelKey !== undefined) return t(field.labelKey);
      const key = paramLabelKey(field.param);
      const label = t(key);
      return label === key ? field.param : label;
    }
    return t(`chat.proposal.field.${field}`);
  };
  /**
   * What rewritten words are called on the card: a shot whose seconds change says so.
   * @param root0 - The words.
   * @param root0.field - Which words they are.
   * @param root0.seconds - A shot's seconds before and after.
   * @returns Their label.
   */
  const wordsLabel = ({ field, seconds }: ChangedWords): string => {
    if (typeof field === 'string') return t(`chat.proposal.field.${field}`);
    return seconds !== undefined
      ? t('chat.proposal.field.shotSeconds', { n: field.shot, before: seconds.before, after: seconds.after })
      : t('chat.proposal.field.shot', { n: field.shot });
  };
  return (
    <div data-testid='proposal-change' className='flex flex-col gap-1.5 text-xs'>
      <div className='flex items-center justify-between gap-2'>
        <span dir='auto' className='truncate font-medium text-foreground'>{edit.name}</span>
        <LocateButton nodeId={edit.nodeId} onLocate={onLocate} />
      </div>
      {edit.settings.map((setting, i) => (
        <div key={`setting-${String(i)}`} data-testid='proposal-change-row' className='flex flex-wrap items-baseline gap-x-1.5 text-muted-foreground'>
          <span>{settingLabel(setting.field)}</span>
          <span dir='auto' data-testid='proposal-change-old' className='line-through'><SettingValue field={setting.field} value={setting.before} model={edit.models.before} catalog={catalog} /></span>
          <ArrowRight className='size-3 self-center rtl:-scale-x-100' aria-hidden='true' />
          <span dir='auto' data-testid='proposal-change-new' className='text-foreground'><SettingValue field={setting.field} value={setting.after} model={edit.models.after} catalog={catalog} /></span>
        </div>
      ))}
      {edit.words.map((words, i) => (
        <div key={`words-${String(i)}`} className='flex flex-col gap-1'>
          {/* A lone prompt or body needs no name; anything else, or several, are named. */}
          {edit.words.length > 1 || (words.field !== 'prompt' && words.field !== 'text') ? <span className='text-muted-foreground'>{wordsLabel(words)}</span> : null}
          <WordDiff before={words.before} after={words.after} testIdPrefix='proposal' />
        </div>
      ))}
    </div>
  );
});
