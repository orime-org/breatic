// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ProjectRole, SceneGenerationProposal } from '@breatic/shared';

import { TooltipProvider } from '@web/components/ui/tooltip';
import { toast } from '@web/lib/toast';
import { SceneCreationMenu } from '@web/spaces/three-d/SceneCreationMenu';
import { fillFromProposal } from '@web/spaces/three-d/scene-generation';
import { MODE_LABEL, PROJECT, RAW_CATALOG, SPACE, valueLabel } from '@web/spaces/three-d/__tests__/scene-generate-fixtures';
import { EditRightProvider } from '@web/lib/edit-right';

const api = vi.hoisted(() => ({ get: vi.fn(async (url: string) => {
  if (url === '/models') return RAW_CATALOG;
  throw new Error(`unexpected GET ${url}`);
}), post: vi.fn() }));
vi.mock('@web/data/api/request', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@web/data/api/request')>()),
  apiGet: api.get,
  apiPost: api.post,
}));
vi.mock('@web/lib/toast', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/lib/toast')>();
  return { ...actual, toast: { ...actual.toast, error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() } };
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

/**
 * Render the 3D left rail.
 * @returns The render result.
 */
function renderMenu(canEdit = true, onImport = vi.fn()): ReturnType<typeof render> {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TooltipProvider>
        <SceneCreationMenu projectId={PROJECT} spaceId={SPACE} archived={false} canEdit={canEdit} onAdd={vi.fn()} onImport={onImport} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

/**
 * Render the 3D left rail for a member of the given project role.
 * @param root0 - The role and the scene's readiness.
 * @param root0.myRole - The member's project role.
 * @param root0.canEdit - Whether the scene is ready for shared edits.
 * @param root0.archived - Whether the project is archived.
 * @returns The add and import handlers.
 */
function renderRail({ myRole, canEdit, archived = false }: { myRole: ProjectRole; canEdit: boolean; archived?: boolean }): { onAdd: ReturnType<typeof vi.fn>; onImport: ReturnType<typeof vi.fn> } {
  const onAdd = vi.fn();
  const onImport = vi.fn();
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TooltipProvider>
        <SceneCreationMenu projectId={PROJECT} spaceId={SPACE} myRole={myRole} archived={archived} canEdit={canEdit} onAdd={onAdd} onImport={onImport} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  return { onAdd, onImport };
}

describe('SceneCreationMenu controls entry', () => {
  it('names the bottom rail button Controls and draws a keyboard, leaving the question mark to the top bar', () => {
    renderMenu();
    const rail = screen.getByTestId('scene-left-menu');
    const controls = within(rail).getByRole('button', { name: 'Controls' });
    expect(controls.querySelector('svg.lucide-keyboard')).not.toBeNull();
    expect(rail.querySelector('svg.lucide-circle-question-mark, svg.lucide-help-circle')).toBeNull();
    expect(within(rail).queryByRole('button', { name: 'Help' })).toBeNull();
  });

  it('opens the 3D controls description under the same name', async () => {
    const user = userEvent.setup();
    renderMenu();
    await user.click(screen.getByRole('button', { name: 'Controls' }));
    const dialog = await screen.findByRole('dialog', { name: 'Controls' });
    expect(dialog).toHaveTextContent('Drag empty space to orbit');
  });

  it('puts Import model second on the rail, between Add and AI generation, and opens the import from it', async () => {
    const user = userEvent.setup();
    const onImport = vi.fn();
    renderMenu(true, onImport);
    const rail = screen.getByTestId('scene-left-menu');
    const names = within(rail).getAllByRole('button').map((button) => button.getAttribute('aria-label') ?? button.textContent);
    expect(names.slice(0, 3)).toEqual(['Add', 'Import model', 'AI generation']);
    await user.click(within(rail).getByRole('button', { name: 'Import model' }));
    expect(onImport).toHaveBeenCalledTimes(1);
  });

  it('makes Import model unavailable while the Space is read-only', () => {
    renderMenu(false);
    expect(within(screen.getByTestId('scene-left-menu')).getByRole('button', { name: 'Import model' })).toBeDisabled();
  });

  it('keeps only the built-in objects in the Add menu', async () => {
    const user = userEvent.setup();
    renderMenu();
    await user.click(screen.getByRole('button', { name: 'Add' }));
    const items = await screen.findAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual(['Add block', 'Add figure']);
  });
});

describe('SceneCreationMenu entries by project role and scene readiness (inner#1691 design 7.1)', () => {
  it('shows a read-only member Add, Import model and AI generation as present but unmet, a click saying why', async () => {
    const user = userEvent.setup();
    const { onAdd, onImport } = renderRail({ myRole: 'viewer', canEdit: false });
    const rail = screen.getByTestId('scene-left-menu');
    const entries = ['Add', 'Import model', 'AI generation'].map((name) => within(rail).getByRole('button', { name }));
    for (const entry of entries) {
      expect(entry).toHaveAttribute('aria-disabled', 'true');
      expect(entry).not.toBeDisabled();
    }
    for (const entry of entries) await user.click(entry);

    const said = (toast.warning as ReturnType<typeof vi.fn>).mock.calls.map((call) => call[0]);
    expect(said).toHaveLength(3);
    for (const message of said) expect(message).toMatch(/^(?!spaces\.)\S/);
    expect(screen.queryAllByRole('menuitem')).toEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onAdd).not.toHaveBeenCalled();
    expect(onImport).not.toHaveBeenCalled();
  });

  it('treats a commenter like a viewer: AI generation present but unmet, a click saying why and opening nothing', async () => {
    const user = userEvent.setup();
    renderRail({ myRole: 'commenter', canEdit: false });
    const generate = within(screen.getByTestId('scene-left-menu')).getByRole('button', { name: 'AI generation' });
    expect(generate).toHaveAttribute('aria-disabled', 'true');
    await user.click(generate);
    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps Add and Import model unavailable for an editor while the scene is not ready, with AI generation opening the generation dialog', async () => {
    const user = userEvent.setup();
    renderRail({ myRole: 'editor', canEdit: false });
    const rail = screen.getByTestId('scene-left-menu');
    for (const name of ['Add', 'Import model']) {
      const entry = within(rail).getByRole('button', { name });
      expect(entry).toBeDisabled();
      expect(entry).not.toHaveAttribute('aria-disabled', 'true');
    }
    const generate = within(rail).getByRole('button', { name: 'AI generation' });
    expect(generate).toBeEnabled();
    expect(generate).not.toHaveAttribute('aria-disabled', 'true');
    await user.click(generate);
    const dialog = await screen.findByRole('dialog', { name: 'AI generation' });
    expect(await within(dialog).findByTestId('scene-generate-mode')).toHaveTextContent(MODE_LABEL.t23d);
    expect(toast.warning).not.toHaveBeenCalled();
  });
});

// An archived project reaches the rail as a viewer whatever the member's real role (ProjectPage), so the warning a
// press gives must name the archive, not the role; a live project's Viewer or Commenter still hears about their role
// (inner#2291).
describe('SceneCreationMenu read-only warning names the archive in an archived project (inner#2291)', () => {
  const ARCHIVED = 'This project is archived and can only be viewed';
  const ROLE = 'Viewers and Commenters can’t add, import or generate models.';

  /**
   * Press Add, Import model and AI generation and read what each press said.
   * @returns The warning of every press.
   */
  async function pressAll(): Promise<unknown[]> {
    const user = userEvent.setup();
    const rail = screen.getByTestId('scene-left-menu');
    for (const name of ['Add', 'Import model', 'AI generation']) await user.click(within(rail).getByRole('button', { name }));
    return vi.mocked(toast.warning).mock.calls.map((call) => call[0]);
  }

  // An Owner or Editor of an archived project arrives here as a viewer.
  it.each<ProjectRole>(['viewer', 'commenter'])('says the project is archived to a %s of an archived project', async (myRole) => {
    const { onAdd, onImport } = renderRail({ myRole, canEdit: false, archived: true });
    expect(await pressAll()).toEqual([ARCHIVED, ARCHIVED, ARCHIVED]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onAdd).not.toHaveBeenCalled();
    expect(onImport).not.toHaveBeenCalled();
  });

  it.each<ProjectRole>(['viewer', 'commenter'])('still names the role to a %s of a live project', async (myRole) => {
    renderRail({ myRole, canEdit: false, archived: false });
    expect(await pressAll()).toEqual([ROLE, ROLE, ROLE]);
  });
});

describe('SceneCreationMenu once the user may no longer edit (inner#2291)', () => {
  // An archived project reaches the rail as a viewer whatever the member's real role (ProjectPage).
  it.each<[string, ProjectRole, boolean]>([
    ['a role lowered to Commenter', 'commenter', false],
    ['the project archived', 'viewer', true],
  ])('closes the generation dialog on %s, and does not bring it back with the right', async (_why, lowered, archived) => {
    const user = userEvent.setup();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const as = (myRole: ProjectRole, isArchived = false): React.JSX.Element => (
      <QueryClientProvider client={client}>
        <TooltipProvider>
          <EditRightProvider value={myRole === 'editor'}>
            <SceneCreationMenu projectId={PROJECT} spaceId={SPACE} myRole={myRole} archived={isArchived} canEdit={myRole === 'editor'} onAdd={vi.fn()} onImport={vi.fn()} />
          </EditRightProvider>
        </TooltipProvider>
      </QueryClientProvider>
    );
    const { rerender } = render(as('editor'));
    await user.click(screen.getByRole('button', { name: 'AI generation' }));
    const dialog = await screen.findByRole('dialog', { name: 'AI generation' });
    await user.type(await within(dialog).findByTestId('scene-generate-prompt'), 'A stone lion');

    rerender(as(lowered, archived));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'AI generation' })).toBeNull());
    rerender(as('editor'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'AI generation' })).not.toHaveAttribute('aria-disabled', 'true'));
    expect(screen.queryByRole('dialog', { name: 'AI generation' })).toBeNull();
    expect(api.post).not.toHaveBeenCalled();
  });
});

describe('SceneCreationMenu receiving Agent proposals (inner#1691 design 6.2, 8.5)', () => {
  /**
   * The proposal mailbox, imported by a runtime path so the store's absence
   * fails these cases alone, leaving the cases above running.
   * @returns The store.
   */
  async function proposals(): Promise<typeof import('@web/stores/scene-proposals').useSceneProposals> {
    const storePath = '@web/stores/scene-proposals';
    const { useSceneProposals } = (await import(/* @vite-ignore */ storePath)) as typeof import('@web/stores/scene-proposals');
    useSceneProposals.getState().reset();
    return useSceneProposals;
  }

  const PROPOSAL: SceneGenerationProposal = {
    proposalId: 'p1',
    mode: 't23d',
    model: 'tripo-h3.1-t23d',
    prompt: 'A stone lion',
    params: { texture: true, pbr: true, texture_quality: 'detailed', negative_prompt: 'base' },
    images: [],
    credits: 36,
    rationale: 'A lion for the gate',
    placed: true,
  };

  it('receives proposals while it is drawn, and stops once it is gone', async () => {
    const store = await proposals();
    expect(store.getState().listening).toBe(false);

    renderRail({ myRole: 'editor', canEdit: true });
    expect(store.getState().listening).toBe(true);

    cleanup();
    expect(store.getState().listening).toBe(false);
  });

  it('opens the generation dialog filled with a handed-in proposal, which submits as coming from the Agent', async () => {
    const user = userEvent.setup();
    const store = await proposals();
    api.post.mockResolvedValue({ task_id: 'task-1', row_id: 'row-1', status: 'pending' });
    renderRail({ myRole: 'editor', canEdit: true });

    act(() => {
      store.getState().request(fillFromProposal(PROPOSAL));
    });

    const dialog = await screen.findByRole('dialog', { name: 'AI generation' });
    await within(dialog).findByTestId('generate-param-texture-toggle');
    await waitFor(() => expect(within(dialog).getByTestId('scene-generate-prompt')).toHaveValue('A stone lion'));
    expect(within(dialog).getByTestId('generate-param-negative_prompt-input')).toHaveValue('base');
    expect(within(dialog).getByTestId('generate-param-texture_quality-menu')).toHaveTextContent(valueLabel('texture_quality', 'detailed'));
    expect(store.getState().incoming).toBeNull();

    await user.click(within(dialog).getByTestId('scene-generate-run'));
    await waitFor(() => expect(api.post).toHaveBeenCalledTimes(1));
    expect(api.post.mock.calls[0]![0]).toBe(`/projects/${PROJECT}/three-d/${SPACE}/generations`);
    expect(api.post.mock.calls[0]![1]).toEqual(expect.objectContaining({ mode: 't23d', model: 'tripo-h3.1-t23d', prompt: 'A stone lion', origin: 'agent' }));
    expect(toast.warning).not.toHaveBeenCalled();
  });
});

describe('SceneCreationMenu focus after the generation dialog closes (inner#1691 design 7.1)', () => {
  /**
   * Render the rail beside a stand-in for the new task row, which the editor
   * focuses when it is told a generation opened.
   * @returns The stand-in row.
   */
  function renderWithRow(): HTMLElement {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TooltipProvider>
          <button type='button' data-testid='new-row'>row</button>
          <SceneCreationMenu
            projectId={PROJECT}
            spaceId={SPACE}
            myRole='editor'
            archived={false}
            canEdit
            onAdd={vi.fn()}
            onImport={vi.fn()}
            onGenerated={() => screen.getByTestId('new-row').focus()}
          />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    return screen.getByTestId('new-row');
  }

  it('leaves focus on the new task row once a submit closes the dialog', async () => {
    const user = userEvent.setup();
    api.post.mockResolvedValue({ task_id: 'task-1', row_id: 'row-1', status: 'pending' });
    const row = renderWithRow();

    await user.click(screen.getByRole('button', { name: 'AI generation' }));
    const dialog = await screen.findByRole('dialog', { name: 'AI generation' });
    await within(dialog).findByTestId('generate-param-texture-toggle');
    await user.type(within(dialog).getByTestId('scene-generate-prompt'), 'A stone lion');
    await user.click(within(dialog).getByTestId('scene-generate-run'));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'AI generation' })).toBeNull());
    expect(document.activeElement).toBe(row);
  });

  it('hands the row on when the answer arrives after the dialog was closed during the submit', async () => {
    const user = userEvent.setup();
    const answer = Promise.withResolvers<unknown>();
    api.post.mockReturnValue(answer.promise);
    const row = renderWithRow();

    await user.click(screen.getByRole('button', { name: 'AI generation' }));
    const dialog = await screen.findByRole('dialog', { name: 'AI generation' });
    await within(dialog).findByTestId('generate-param-texture-toggle');
    await user.type(within(dialog).getByTestId('scene-generate-prompt'), 'A stone lion');
    await user.click(within(dialog).getByTestId('scene-generate-run'));
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'AI generation' })).toBeNull());

    await act(async () => {
      answer.resolve({ task_id: 'task-1', row_id: 'row-1', status: 'pending' });
      await answer.promise;
    });
    await waitFor(() => expect(document.activeElement).toBe(row));
  });

  it('hands focus back to the AI generation button when the dialog is closed without a submit', async () => {
    const user = userEvent.setup();
    renderWithRow();

    const trigger = screen.getByRole('button', { name: 'AI generation' });
    await user.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: 'AI generation' });
    await user.click(within(dialog).getByRole('button', { name: 'Close' }));

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'AI generation' })).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });
});
