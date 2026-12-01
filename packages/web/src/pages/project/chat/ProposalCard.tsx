// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Plus } from 'lucide-react';
import * as React from 'react';

import { formatCredits, getLocale, MAX_SPACES_PER_PROJECT, newId, promptPlainText, type CanvasProposal, type ProposalNode, type ModelCatalog, type ProposalPrice } from '@breatic/shared';
import { sumEstimates } from '@breatic/shared/pricing';

import { Button } from '@web/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@web/components/ui/popover';
import { ScrollArea } from '@web/components/ui/scroll-area';
import { canvasApi } from '@web/data/api';
import type { ProjectSpace } from '@web/data/yjs/project-meta';
import { canvasMenuRows } from '@web/pages/project/chat/proposal-canvas-menu';
import { executeFailureMessage } from '@web/spaces/canvas/generate/execute-error-message';
import { firstVoiceKey } from '@web/spaces/canvas/generate/first-voice-query';
import { runStepsFor } from '@web/spaces/canvas/generate/node-task-request';
import { useSpaceOpenRequestStore, type SpaceOpenRequestState } from '@web/stores/space-open-request';

import { ProposalAction, ProposalActions } from '@web/pages/project/chat/ProposalActions';
import { useTranslation } from '@web/i18n/use-translation';
import { toast } from '@web/lib/toast';
import { runOnce } from '@web/stores/task-actions-in-flight';
import { cn } from '@web/lib/utils';
import {
  guidesOf,
  modelOf,
  nameOf,
  shapeOf,
  todosOf,
  writtenOf,
} from '@web/pages/project/chat/proposal-card';
import { modelCatalogQuery } from '@web/data/model-catalog-query';
import { useCanvasStore, type ProposalOutcome } from '@web/stores';

interface ProposalCardProps {
  /** The group the agent proposed, as the tool answered with it, with each generation's estimate (inner#2193). */
  proposal: CanvasProposal & { prices?: ProposalPrice[] };
  /** The Project the card's canvases belong to. */
  projectId: string;
  /** The tool call that answered with this proposal: one card's presses are told apart by it. */
  toolCallId: string;
  /** The Project's Spaces, for the canvas menu. */
  spaces: readonly ProjectSpace[];
  /** The Space in front, if any. */
  activeSpaceId: string | null;
}

/** Which button a press came from. */
type PressKind = 'place' | 'run';

/** A canvas picked from the menu: one of the Project's, or a fresh one. */
type PickedCanvas = { spaceId: string } | 'new';

/**
 * Whether a request to open a canvas ended without opening one: it was dropped while being asked for or made.
 * @param seen - The states the request went through, in order.
 * @returns Whether it ended unopened.
 */
function endedUnopened(seen: readonly SpaceOpenRequestState['status'][]): boolean {
  return seen.at(-1) === 'none' && !seen.includes('opened');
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
 * @param root0.projectId - The Project.
 * @param root0.toolCallId - The tool call that answered with it.
 * @param root0.spaces - The Project's Spaces.
 * @param root0.activeSpaceId - The Space in front.
 * @returns The card.
 */
export const ProposalCard = React.memo(function ProposalCard({
  proposal,
  projectId,
  toolCallId,
  spaces,
  activeSpaceId,
}: ProposalCardProps): React.JSX.Element | null {
  const t = useTranslation();
  const requestProposalPlacement = useCanvasStore((s) => s.requestProposalPlacement);
  const [busy, setBusy] = React.useState<PressKind | null>(null);
  const [menu, setMenu] = React.useState<PressKind | null>(null);
  const queryClient = useQueryClient();
  const { data: catalog } = useQuery(modelCatalogQuery());

  const shape = React.useMemo(() => shapeOf(proposal), [proposal]);
  // Where each generation's setup is found, in the user's language. The
  // name in it is the one the canvas's right-click menu shows.
  const panelLines = React.useMemo(
    () => ({ prompt: t('chat.proposal.promptReady'), settings: t('chat.proposal.settingsReady') }),
    [t],
  );
  const todos = React.useMemo(() => todosOf(proposal, panelLines), [proposal, panelLines]);
  const words = React.useMemo(() => writtenOf(proposal), [proposal]);
  const guides = React.useMemo(() => guidesOf(proposal), [proposal]);
  // One note describes one model, so it is drawn only when the whole flow
  // runs on one. Three angles on three models leave it saying nothing anyone
  // can place.
  const model = React.useMemo(() => modelOf(proposal), [proposal]);
  // Named as the picker of the mode it runs in names it.
  const modelName = React.useMemo(
    () => nameOf(catalog, model, proposal.nodes.find((n) => n.role === 'generate' && n.model === model)?.mode),
    [catalog, model, proposal],
  );

  const rows = React.useMemo(() => canvasMenuRows(spaces, activeSpaceId), [spaces, activeSpaceId]);
  const full = spaces.length >= MAX_SPACES_PER_PROJECT;
  const total = React.useMemo(() => {
    const sum = sumEstimates((proposal.prices ?? []).map((price) => price.estimate));
    if (sum === undefined) return null;
    const credits = formatCredits(sum.credits, getLocale());
    if (sum.floor) return t('chat.proposal.totalAtLeast', { credits });
    if (sum.ceiling) return t('chat.proposal.totalAtMost', { credits });
    return t('chat.proposal.total', { credits });
  }, [proposal.prices, t]);

  /**
   * Hand every generation of a placed group to the server, once per press: the run's own key is sent again, and
   * nothing more, while its answer is unknown.
   * @param spaceId - The canvas it was placed on.
   * @param nodeIds - The placed nodes, in proposal order.
   */
  const run = React.useCallback((spaceId: string, nodeIds: readonly string[]): void => {
    void runOnce(`proposal-run:${toolCallId}:${newId()}`, {
      scope: 'generate',
      // The catalog the card drew with may still be loading; the panels read the same query.
      prepare: async () => {
        const models: ModelCatalog = catalog ?? (await queryClient.ensureQueryData(modelCatalogQuery()));
        /**
         * The voice an audio node with none picked runs, as its panel reads it.
         * @param model - The node's model.
         * @returns The first listed voice, when cached.
         */
        const firstVoiceOf = (model: string): { id: string } | null | undefined => queryClient.getQueryData<{ id: string } | null>(firstVoiceKey(model));
        return { project_id: projectId, space_id: spaceId, steps: runStepsFor({ projectId, spaceId, proposal, nodeIds, catalog: models, firstVoiceOf }) };
      },
      send: (key, body: Parameters<typeof canvasApi.createRun>[0]) => canvasApi.createRun(body, key),
      onDone: () => {
        setBusy(null);
        return undefined;
      },
      onFailure: async (err) => {
        setBusy(null);
        toast.error(await executeFailureMessage(err, t));
      },
    });
  }, [toolCallId, projectId, proposal, catalog, queryClient, t]);

  // The canvas answers each press on the reply it carries, once the group is
  // placed or could not be. A failure is told in a toast as it is answered
  // (inner#1530), whether or not the card is still on screen; the button is
  // free to press again. A Space without room for it is told the same way, as
  // a warning (inner#1790), except while a refused document is rebuilt, which
  // said its own sentence once.
  const pick = React.useCallback((kind: PressKind, canvas: PickedCanvas): void => {
    setMenu(null);
    setBusy(kind);
    const target = canvas === 'new' ? null : canvas.spaceId;
    let placedOn: string | null = target;
    /**
     * The canvas's answer to this press: run what it placed, or say why it placed nothing.
     * @param outcome - What became of the group.
     */
    const settle = (outcome: ProposalOutcome): void => {
      if (typeof outcome === 'object' && 'placed' in outcome) {
        if (kind === 'run' && placedOn !== null) run(placedOn, outcome.placed);
        else setBusy(null);
        return;
      }
      setBusy(null);
      if (outcome === 'failed') toast.error(t('chat.proposal.failed'));
      else if (outcome.reason !== 'resyncing') toast.warning(t('spaces.sizeCap.proposal'));
    };
    requestProposalPlacement({ spaceId: target, proposal, settle });
    // The canvas the request opens, or the canvas it made, is the one the group goes to; a request dropped before
    // any canvas opened leaves the group with nowhere to land.
    const seen: SpaceOpenRequestState['status'][] = [];
    const stop = useSpaceOpenRequestStore.subscribe(({ state }) => {
      seen.push(state.status);
      if (state.status === 'opened') {
        placedOn = state.spaceId;
        useCanvasStore.getState().bindProposalPlacement(state.spaceId);
      }
      if (state.status === 'none') {
        stop();
        if (endedUnopened(seen)) useCanvasStore.getState().dropProposalPlacement();
      }
    });
    useSpaceOpenRequestStore.getState().dispatch({ type: 'request', request: canvas === 'new' ? { type: 'canvas', fresh: true } : { type: 'canvas', spaceId: canvas.spaceId } });
  }, [proposal, requestProposalPlacement, run, t]);

  /**
   * The canvas menu one button opens.
   * @param kind - The button.
   * @param label - Its words.
   * @returns The button with its menu.
   */
  const withMenu = (kind: PressKind, label: string): React.JSX.Element => (
    <Popover open={menu === kind} onOpenChange={(open) => setMenu(open ? kind : null)}>
      <PopoverTrigger asChild>
        <ProposalAction data-testid={`proposal-${kind}`} disabled={busy !== null}>{label}</ProposalAction>
      </PopoverTrigger>
      <PopoverContent side='top' align='end' className='w-max min-w-48 max-w-72 p-1'>
        <p className='px-2 py-1.5 text-xs font-medium text-muted-foreground'>{t('chat.proposal.pickCanvas')}</p>
        <ScrollArea viewportClassName='max-h-56'>
          {rows.map((row) => (
            <Button key={row.id} data-testid={`proposal-canvas-${row.id}`} variant='ghost' size='menu-item' className='w-full justify-start gap-2' onClick={() => pick(kind, { spaceId: row.id })}>
              <span className='truncate'>{row.name}</span>
              {row.current ? <span className='ml-auto shrink-0 rounded-chrome-sm bg-muted px-1.5 text-xs text-muted-foreground'>{t('chat.proposal.currentCanvas')}</span> : null}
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
      className='mt-2 flex flex-col gap-2 rounded-overlay border border-border bg-popover px-3 py-2.5'
    >
      {proposal.rationale ? (
        <div className='text-sm font-semibold text-foreground'>{proposal.rationale}</div>
      ) : null}
      <div className='flex flex-wrap items-center gap-1.5 text-xs'>
        {shape.map((group, g) => (
          <React.Fragment key={`run-${String(g)}`}>
            {g > 0 ? (
              // Two runs side by side with nothing between them read as one.
              // A divider rather than an arrow: an arrow would say the run on
              // its left feeds the one on its right, which is what these two
              // deliberately do not do.
              <span
                data-testid='proposal-divider'
                aria-hidden='true'
                className='text-border'
              >
                |
              </span>
            ) : null}
            {group.map((layer, l) => (
              <React.Fragment key={`layer-${String(l)}`}>
                {l > 0 ? (
                  <ArrowRight
                    data-testid='proposal-arrow'
                    className='h-3 w-3 flex-none text-muted-foreground'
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
                      className={cn(
                        'rounded-chrome border px-1.5 py-0.5',
                        chip.empty
                          ? 'border-dashed border-border text-muted-foreground'
                          : 'border-border text-foreground',
                      )}
                    >
                      {chip.label}
                    </span>
                  ))}
                </span>
              </React.Fragment>
            ))}
          </React.Fragment>
        ))}
      </div>
      {words.map((node, i) => (
        <WrittenWords key={`words-${String(i)}`} node={node} />
      ))}
      {model && proposal.modelNote ? (
        <div className='text-xs text-muted-foreground'>
          <span className='font-medium text-foreground'>{modelName}</span>
          {' · '}
          {proposal.modelNote}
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
                  {group.nodes.join(' · ')}
                </div>
              ) : null}
              <ul className='list-disc pl-4'>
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
      <ProposalActions>
        {total !== null ? <span data-testid='proposal-total' className='self-center whitespace-nowrap text-xs text-muted-foreground'>{total}</span> : null}
        {withMenu('place', t('chat.proposal.place'))}
        {withMenu('run', t('chat.proposal.run'))}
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
        {node.name}
      </div>
      <div
        data-testid='proposal-words'
        className='whitespace-pre-wrap rounded-chrome border border-border px-2 py-1.5 text-xs text-foreground'
      >
        {promptPlainText(node.prompt ?? [])}
      </div>
    </div>
  );
});
