// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import en from '@locales/en.json';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ReactFlow } from '@xyflow/react';
import type { ModelCatalog, ModelEntry, VoicePage } from '@breatic/shared';
import type { ReactNode } from 'react';

vi.mock('sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));

// Real Radix Tooltip throws without the app-level provider (App.tsx mounts it);
// tooltip behaviour is pinned in its own suite.
vi.mock('@web/components/ui/tooltip', () => ({
  Tooltip: ({ children }: { children?: ReactNode }) => children,
  TooltipTrigger: ({ children }: { children?: ReactNode }) => children,
  TooltipContent: () => null,
  TooltipProvider: ({ children }: { children?: ReactNode }) => children,
}));

// So the component test never opens a real WebSocket.
vi.mock('@web/data/yjs/use-socket', () => ({
  useSocket: vi.fn(() => ({
    provider: null,
    synced: false,
    status: 'connecting' as const,
    authFailedReason: null,
  })),
}));

const listVoices = vi.fn();
const getVoice = vi.fn();
vi.mock('@web/data/api/voices', () => ({
  voicesApi: {
    list: (...args: unknown[]) => listVoices(...args),
    get: (...args: unknown[]) => getVoice(...args),
  },
}));

import * as Y from 'yjs';
import { toast } from 'sonner';
import { t } from '@breatic/shared';

import { AudioGeneratePanelContainer } from '@web/spaces/canvas/generate/AudioGeneratePanelContainer';
import { firstVoiceKey } from '@web/spaces/canvas/generate/first-voice-query';
import { taskRequestForNode } from '@web/spaces/canvas/generate/node-task-request';
import {
  addEdge,
  addNode,
  ensureTextBody,
  getLyricsFragment,
  getPromptFragment,
  nodeDataMap,
  readCanvasGraph,
} from '@web/data/yjs/canvas-space';
import { _resetForTests, docName, getDoc } from '@web/data/yjs/manager';
import type { AudioNodeView } from '@web/data/yjs/node-view';
import { canvasApi } from '@web/data/api/canvas';
import { modelsApi } from '@web/data/api';
import {
  CanvasContext,
  type CanvasContextValue,
} from '@web/spaces/canvas/canvas-context';
import { canvasSessions } from '@web/stores/canvas-session';

/**
 * The mode the panel binds its editors to: the node's stored mode, else the
 * first mode this panel offers (#2218 keeps one prompt per mode).
 * @returns The mode.
 */
function storedMode(): string {
  const mode = nodeDataMap(getDoc(docName.canvasSpace('p', 's')), 'target')?.get('mode');
  return typeof mode === 'string' ? mode : 'tts';
}


/**
 * Stands in for the canvas's "who made the newest write" getter.
 *
 * Module-level so its identity is stable across renders: the container lists
 * it in an effect's dependencies, and a fresh function each render would run
 * that effect every time.
 * @returns Always true — these cases never assert on the message it picks.
 */
function returnsTrue(): boolean {
  return true;
}


const ELEVEN: ModelEntry = {
  name: 'elevenlabs-v3',
  display_name: 'ElevenLabs V3',
  modality: 'tts',
  mode: 'tts',
  description: '',
  guide: '',
  tier: 'recommended',
  generation_time: 30,
  takes_prompt: true,
  params: {
    voice_id: { description: '', default: 'Alice', remote_source: 'voices' },
    // The shape elevenlabs.yaml declares: a continuous range, rendered as a
    // slider with the vendor's three named stops beneath it.
    stability: {
      description: '',
      min: 0,
      max: 1,
      step: 0.05,
      default: 0.5,
      value_labels: { 0: 'Creative', 0.5: 'Natural', 1: 'Robust' },
    },
  },
  availability: { upstreams: [{ upstream: 'wavespeed', weight: 1, configured: true, envVar: 'WAVESPEED_API_KEY' }] },
  // As provider prices it on WaveSpeed: the prompt goes as `text`.
  pricing_rules: {
    model: 'elevenlabs-v3',
    upstreams: [{
      upstream: 'wavespeed',
      prompt_field: 'text',
      fields: {},
      pricing: { kind: 'formula', base_price: 50000, formula: '{"total_price": $ceil(base_price * $length(text) / 1000)}', discount_rate: 100 },
      steps: [],
    }],
  },
};

/** ElevenLabs as an upstream here that takes at most five characters would carry it (#1521). */
const CAPPED: ModelEntry = {
  ...ELEVEN,
  name: 'capped-tts',
  display_name: 'Capped TTS',
  pricing_rules: {
    model: 'capped-tts',
    upstreams: [{
      upstream: 'wavespeed',
      prompt_field: 'text',
      fields: {},
      pricing: { kind: 'formula', base_price: 50000, formula: '{"total_price": base_price}', discount_rate: 100 },
      steps: [],
      rejects: [{ when: '$length(text) > 5', reason: 'WaveSpeed text maxLength 5', limit: { field: 'prompt', measure: 'characters', max: 5 } }],
    }],
  },
};

const FISH: ModelEntry = {
  ...ELEVEN,
  name: 'fish-s2-pro',
  display_name: 'Fish S2 Pro',
  params: {
    reference_id: { description: '', default: null, remote_source: 'voices' },
    speed: { description: '', min: 0.5, max: 2, step: 0.05, default: 1 },
  },
};

/** The voice-cloning model: no voice catalog, one audio source (#1960 PR2). */
const CLONE: ModelEntry = {
  ...ELEVEN,
  name: 'qwen3-tts-voice-clone',
  display_name: 'Qwen3 Voice Clone',
  mode: 'voice_clone',
  params: {
    audio: { description: '', default: null, fill: 'canvas', accepts: 'audio' },
  },
};

/** The voice changer: the user's recording in another voice, no prompt, the sample optional (inner#2478). */
const CHANGER: ModelEntry = {
  ...CLONE,
  name: 'chatterbox-speech-to-speech',
  display_name: 'Chatterbox',
  takes_prompt: false,
  params: {
    source_audio: { description: '', default: null, fill: 'canvas', accepts: 'audio', max_bytes: 50_000_000 },
    audio: { description: '', default: null, fill: 'canvas', accepts: 'audio', optional: true },
  },
};

/** The sound-effect model, as `config/models/audio/sonilo.yaml` declares it. */
const SFX: ModelEntry = {
  ...ELEVEN,
  name: 'sonilo-sfx-v1',
  display_name: 'Sonilo SFX',
  modality: 'audio',
  mode: 'sfx',
  params: {
    duration: {
      description: '',
      values: [1, 2, 5, 10, 15, 20, 30, 60, 120, 180],
      default: 5,
    },
    audio_format: { description: '', default: 'mp3' },
  },
  // As provider prices it: $0.002 a second, three seconds at least.
  pricing_rules: {
    model: 'sonilo-sfx-v1',
    upstreams: [{
      upstream: 'wavespeed',
      fields: {},
      pricing: { kind: 'formula', base_price: 2000, formula: '{"total_price": base_price * $max([3, $min([duration, 180])])}', discount_rate: 100 },
      steps: [],
    }],
  },
};

/** Text to music, as `config/models/audio/minimax.yaml` declares it (#1960). */
const T2M: ModelEntry = {
  ...ELEVEN,
  name: 'minimax-music-3.0',
  display_name: 'MiniMax Music 3.0',
  modality: 'audio',
  mode: 't2m',
  params: {
    lyrics: { description: '', default: null, fill: 'editor' },
  },
};

/** Text to music without vocals: a style brief and nothing to sing. */
const BGM: ModelEntry = {
  ...T2M,
  name: 'mureka-v9.5-generate-bgm',
  display_name: 'Mureka V9.5 BGM',
  params: {},
};

/**
 * Reference to music: three audio slots, and lyrics the gateway insists on.
 * It serves text to music as well, as `config/models/audio/models.yaml` has it.
 */
const A2M: ModelEntry = {
  ...T2M,
  name: 'mureka-v9.5-generate-song',
  display_name: 'Mureka V9.5 Song',
  mode: ['t2m', 'a2m'],
  // A melody takes no style, song or vocals (breatic#1393), as the catalog has it.
  prompt_when: { equals: { compose_from: 'references' } },
  params: {
    compose_from: {
      description: '',
      label: 'Compose from',
      default: 'references',
      values: ['references', 'melody'],
      value_labels: { references: 'Style & references', melody: 'Melody' },
      modes: ['a2m'],
      fill: 'panel',
    },
    lyrics: { description: '', default: null, fill: 'editor' },
    song: { description: '', default: null, fill: 'canvas', accepts: 'audio', optional: true, modes: ['a2m'], when: { equals: { compose_from: 'references' } } },
    melody: { description: '', default: null, fill: 'canvas', accepts: 'audio', optional: true, modes: ['a2m'], when: { equals: { compose_from: 'melody' } } },
    vocal: { description: '', default: null, fill: 'canvas', accepts: 'audio', optional: true, modes: ['a2m'], when: { equals: { compose_from: 'references' } } },
  },
  // The mode takes any one of its three places, which is what lets a submit
  // carrying only a song through.
  source_groups: [{ mode: 'a2m', any_of: ['song', 'melody', 'vocal'] }],
  // As provider has it: the vendor refuses a melody beside a style (#1521).
  pricing_rules: {
    model: 'mureka-v9.5-generate-song',
    rejects: [
      { when: '$exists(melody) and $exists(prompt)', reason: 'Mureka melody combination' },
      // The vendor's lyrics cap, shortened so a test can write past it.
      { when: '$length(lyrics) > 20', limit: { field: 'lyrics', measure: 'characters', max: 20 }, reason: 'Mureka lyrics cap' },
    ],
    upstreams: [{
      upstream: 'wavespeed',
      prompt_field: 'prompt',
      fields: {},
      pricing: { kind: 'formula', base_price: 50000, formula: '{"total_price": base_price}', discount_rate: 100 },
      steps: [],
    }],
  },
};

/**
 * A catalog holding both tts models — the two buckets this panel reads.
 * @returns A model catalog.
 */
function catalog(): ModelCatalog {
  return {
    image: [],
    video: [],
    // The audio bucket really does hold models outside text to speech today
    // (`config/models/audio/`), and this panel reads both buckets.
    audio: [SFX, T2M, BGM, A2M],
    tts: [ELEVEN, FISH, CLONE, CHANGER, CAPPED],
    three_d: [],
    total: 2,
    credit_multiplier: 1,
  };
}

/**
 * A page of voices.
 * @param ids - The voice ids.
 * @returns A voice page.
 */
function voicePage(ids: string[]): VoicePage {
  return { voices: ids.map((id) => ({ id, name: id })), hasMore: false };
}

/**
 * Seeds a real audio node so the panel gets a prompt fragment and the
 * collaborative editor mounts.
 * @param over - Node data overrides.
 */
function seedAudioNode(over: Record<string, unknown> = {}): void {
  addNode('p', 's', {
    id: 'target',
    type: 'audio',
    position: { x: 0, y: 0 },
    data: {
      name: 'A',
      createdAt: 1000,
      createdBy: 'u1',
      locked: false,
      state: 'idle',
      attachments: [],
      ...over,
    },
  } as Parameters<typeof addNode>[2]);
}

/**
 * Writes lines into one of the node's fragments — what typing produces.
 *
 * One paragraph per line, because that is the only document the editor can
 * make: its schema is Document / Paragraph / Text with no hard break, so Enter
 * splits a block and nothing else creates a line. A single paragraph holding a
 * raw newline reads back through `getText` verbatim, which would make an
 * assertion about line shape pass against any serializer at all.
 * @param fragment - The fragment to write into.
 * @param lines - The lines, in order.
 */
function typeInto(fragment: Y.XmlFragment | null, lines: string[]): void {
  if (!fragment) throw new Error('seedAudioNode must run first');
  fragment.insert(
    0,
    lines.map((line) => {
      const paragraph = new Y.XmlElement('paragraph');
      paragraph.insert(0, [new Y.XmlText(line)]);
      return paragraph;
    }),
  );
}

/**
 * Writes a prompt into the seeded node's fragment — what typing produces.
 * @param lines - The lines to speak.
 */
function typePrompt(...lines: string[]): void {
  typeInto(getPromptFragment('p', 's', 'target', storedMode()), lines);
}

/**
 * Writes words into the seeded node's lyrics fragment (#1960).
 * @param lines - The words to sing, one line per paragraph.
 */
function typeLyrics(...lines: string[]): void {
  typeInto(getLyricsFragment('p', 's', 'target', storedMode()), lines);
}

/**
 * Writes a paragraph into the lyrics fragment carrying a reference chip —
 * what `@`-picking a text node from the lyrics box leaves behind.
 * @param text - The words beside the chip.
 * @param sourceIds - The nodes the chips point at.
 */
function typeLyricsMentioning(text: string, sourceIds: string[]): void {
  const fragment = getLyricsFragment('p', 's', 'target', storedMode());
  if (!fragment) throw new Error('seedAudioNode must run first');
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(text)]);
  for (const id of sourceIds) {
    const chip = new Y.XmlElement('referenceMention');
    chip.setAttribute('sourceNodeId', id);
    chip.setAttribute('kind', 'text');
    paragraph.insert(paragraph.length, [chip]);
  }
  fragment.insert(0, [paragraph]);
}

/** What else is on the board besides the audio node the panel opens on. */
interface BoardExtras {
  nodes?: Parameters<typeof AudioGeneratePanelContainer>[0]['nodes'];
  edges?: Parameters<typeof AudioGeneratePanelContainer>[0]['edges'];
}

/**
 * Puts a text node on the board, wires it into the audio node, and gives it
 * words — everything `deriveReferences` needs to produce one rail row.
 * @param id - The source node's id.
 * @param body - What the text node says.
 * @returns The board extras to hand the container.
 */
function textSource(id: string, body: string): BoardExtras {
  addNode('p', 's', {
    id,
    type: 'text',
    position: { x: 0, y: 0 },
    data: {
      name: 'Lines',
      createdAt: 1000,
      createdBy: 'u1',
      locked: false,
      state: 'idle',
      attachments: [],
    },
  } as Parameters<typeof addNode>[2]);
  const fragment = ensureTextBody('p', 's', id);
  if (!fragment) throw new Error(`no text body for ${id}`);
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(body)]);
  fragment.insert(0, [paragraph]);
  addEdge('p', 's', { id: `e-${id}`, source: id, target: 'target' });
  return {
    nodes: [
      {
        id,
        type: 'text',
        data: { handling: false, name: 'Lines' },
      } as Parameters<typeof AudioGeneratePanelContainer>[0]['nodes'][number],
    ],
    edges: [{ id: `e-${id}`, source: id, target: 'target' }],
  };
}

/**
 * The panel tree, with the canvas context and query client it needs.
 * @param nodeData - Extra fields on the target node's view data.
 * @returns The element to render.
 */
function panelTree(
  nodeData: Record<string, unknown> = {},
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  lastWriteWasLocal: () => boolean = returnsTrue,
  board: BoardExtras = {},
): React.ReactElement {
  const canvas: CanvasContextValue = {
    projectId: 'p',
    spaceId: 's',
    readOnly: false,
    myRole: 'editor',
    caretProvider: null,
  };
  return (
    <QueryClientProvider client={client}>
      {/* panOnDrag off: a pointer sequence in the panel bubbles to ReactFlow's
          d3-zoom, which reads `event.view.document` — null in jsdom. */}
      <ReactFlow
        nodes={[{ id: 'target', position: { x: 0, y: 0 }, data: {} }]}
        edges={[]}
        panOnDrag={false}
      >
        <CanvasContext.Provider value={canvas}>
          <AudioGeneratePanelContainer
            projectId='p'
            spaceId='s'
            getLastWriteWasLocal={lastWriteWasLocal}
            placeTemplate={() => ({ nodeIds: [], rects: [] })}
            edges={board.edges ?? []}
            nodes={[
              {
                id: 'target',
                type: 'audio',
                data: { handling: false, ...nodeData } as AudioNodeView,
              },
              ...(board.nodes ?? []),
            ]}
          />
        </CanvasContext.Provider>
      </ReactFlow>
    </QueryClientProvider>
  );
}

/**
 * Opens the panel on a seeded node, once the catalog has landed.
 * @param nodeData - Extra node data (model, paramsByModel, locked, …).
 * @param lastWriteWasLocal - Who made the newest document write.
 * @returns The render result.
 */
async function openPanel(
  nodeData: Record<string, unknown> = {},
  lastWriteWasLocal: () => boolean = returnsTrue,
  board: BoardExtras = {},
): Promise<ReturnType<typeof render>> {
  vi.spyOn(modelsApi, 'list').mockResolvedValue(catalog());
  seedAudioNode(nodeData);
  const view = render(panelTree(nodeData, undefined, lastWriteWasLocal, board));
  act(() => {
    canvasSessions.of('s').getState().openGeneratePanel('target', 'audio');
  });
  await screen.findByTestId('generate-audio-execute');
  return view;
}

beforeEach(() => {
  // vitest 4 returns the existing spy, calls and all, when a method is spied
  // on again; restoring first gives each case a fresh one.
  vi.restoreAllMocks();
  vi.mocked(toast.error).mockClear();
  vi.mocked(toast.warning).mockClear();
  listVoices.mockReset();
  listVoices.mockResolvedValue(voicePage(['Alice', 'Aria']));
  getVoice.mockReset();
  getVoice.mockResolvedValue({ id: 'Aria', name: 'Aria' });
  _resetForTests();
  canvasSessions.of('s').setState({ panelHostId: null, panelKind: null, pickSession: null });
});

describe('AudioGeneratePanelContainer — what it offers', () => {
  it('shows the panel with the model and the voice-and-settings pill', async () => {
    await openPanel({ model: 'elevenlabs-v3' });
    expect(screen.getByTestId('generate-model-trigger')).toBeInTheDocument();
    expect(screen.getByTestId('generate-audio-settings-trigger')).toBeInTheDocument();
    expect(screen.getByTestId('generate-audio-tool-reference')).toBeInTheDocument();
  });

  it('offers only the models this mode can run', async () => {
    // The panel reads two catalog buckets, and the audio one holds sound
    // effect, music and vocal-remover models. Listing one of those under
    // text to speech offers a pick the panel then silently reverts.
    await openPanel({ model: 'elevenlabs-v3' });
    fireEvent.click(screen.getByTestId('generate-model-trigger'));
    expect(screen.getByTestId('generate-model-option-elevenlabs-v3')).toBeInTheDocument();
    expect(screen.getByTestId('generate-model-option-fish-s2-pro')).toBeInTheDocument();
    expect(screen.queryByTestId('generate-model-option-sonilo-sfx-v1')).toBeNull();
  });

  it('opens a node with no prompt container on the sentence alone', async () => {
    // A node built before generation reached audio has nowhere to put the
    // lines, and nothing the panel offers can change that. It says so once and
    // leaves the way out.
    vi.spyOn(modelsApi, 'list').mockResolvedValue(catalog());
    seedAudioNode({ model: 'elevenlabs-v3' });
    nodeDataMap(getDoc(docName.canvasSpace('p', 's')), 'target')?.delete('prompts');
    render(panelTree({ model: 'elevenlabs-v3' }));
    act(() => {
      canvasSessions.of('s').getState().openGeneratePanel('target', 'audio');
    });

    await screen.findByTestId('generate-audio-legacy');
    expect(screen.getByTestId('generate-audio-exit')).toBeInTheDocument();
    for (const gone of [
      'generate-audio-execute',
      'generate-model-trigger',
      'generate-audio-settings-trigger',
      'generate-audio-tool-reference',
      'generate-audio-rate',
    ]) {
      expect(screen.queryByTestId(gone)).toBeNull();
    }
  });

  it('asks for lines to speak, not for a picture', async () => {
    // The prompt box carries the panel's only instruction on what to type. The
    // image panel's copy asks for a picture, which is the wrong thing to write
    // into a box whose text a voice will read out.
    await openPanel({ model: 'elevenlabs-v3' });
    const placeholder = screen
      .getByTestId('generate-prompt-editor')
      .querySelector('[data-placeholder]')
      ?.getAttribute('data-placeholder');
    expect(placeholder).toBe(t('canvas.generatePanel.audioPromptPlaceholder'));
    expect(placeholder).not.toBe(t('canvas.generatePanel.promptPlaceholder'));
  });

  it('asks for a sound under the sound-effect mode, not for lines to speak', async () => {
    // One placeholder across all three modes would tell someone writing a
    // sound effect to write the lines a voice will read (#2088 A3).
    await openPanel({ mode: 'sfx', model: 'sonilo-sfx-v1' });
    const placeholder = screen
      .getByTestId('generate-prompt-editor')
      .querySelector('[data-placeholder]')
      ?.getAttribute('data-placeholder');
    expect(placeholder).toBe(t('canvas.generatePanel.sfxPromptPlaceholder'));
    expect(placeholder).not.toBe(t('canvas.generatePanel.audioPromptPlaceholder'));
  });

  it('prices a sound effect by the length on the node, not by the description', async () => {
    // The model bills per second, so the figure reads off the length the node
    // holds rather than the prompt (#2088 A6). $0.002 a second at 1 credit =
    // 1 cent: five seconds is one credit, thirty is six.
    const { unmount } = await openPanel({
      mode: 'sfx',
      model: 'sonilo-sfx-v1',
      paramsByModel: { 'sonilo-sfx-v1': { duration: 5 } },
    });
    await waitFor(() =>
      expect(screen.getByTestId('generate-audio-rate')).toHaveTextContent('1'),
    );
    unmount();

    await openPanel({
      mode: 'sfx',
      model: 'sonilo-sfx-v1',
      paramsByModel: { 'sonilo-sfx-v1': { duration: 30 } },
    });
    await waitFor(() =>
      expect(screen.getByTestId('generate-audio-rate')).toHaveTextContent('6'),
    );
  });

  it('states the price per thousand characters while the prompt is still empty', async () => {
    // A model priced by its text has no figure for a run with no text, so the
    // panel states the rate instead: $0.05 per thousand characters is five
    // credits. What it does as text arrives is provider's `estimateCost`, and its
    // own tests cover the pricing formulas.
    await openPanel({ model: 'fish-s2-pro' });
    await waitFor(() =>
      expect(screen.getByTestId('generate-audio-rate')).toHaveTextContent(
        '5 / 1K chars',
      ),
    );
  });
});

describe('AudioGeneratePanelContainer — the mode comes off the node', () => {
  it('opens on the mode the node stores, not on the first one offered', async () => {
    await openPanel({ model: 'qwen3-tts-voice-clone', mode: 'voice_clone' });
    fireEvent.click(screen.getByTestId('generate-model-trigger'));
    expect(
      screen.getByTestId('generate-model-option-qwen3-tts-voice-clone'),
    ).toBeInTheDocument();
    expect(screen.queryByTestId('generate-model-option-elevenlabs-v3')).toBeNull();
  });

  it('writes a switched mode onto the node, with a model that mode can run', async () => {
    await openPanel({ model: 'elevenlabs-v3' });
    fireEvent.click(screen.getByTestId('generate-audio-mode-trigger'));
    fireEvent.click(await screen.findByTestId('generate-audio-mode-voice-clone'));

    await waitFor(() => {
      const node = readCanvasGraph('p', 's').nodes.find((n) => n.id === 'target');
      const data = node?.data as { mode?: string; model?: string };
      expect(data.mode).toBe('voice_clone');
      expect(data.model).toBe('qwen3-tts-voice-clone');
    });
  });
});

describe('AudioGeneratePanelContainer — picking writes to the node', () => {
  it('stores a picked voice on the model\'s own record', async () => {
    await openPanel({ model: 'elevenlabs-v3' });
    fireEvent.click(screen.getByTestId('generate-audio-settings-trigger'));
    fireEvent.click(screen.getByTestId('generate-audio-row-voice_id'));
    await screen.findByTestId('generate-voice-option-Aria');
    fireEvent.click(screen.getByTestId('generate-voice-option-Aria'));

    await waitFor(() => {
      const node = readCanvasGraph('p', 's').nodes.find((n) => n.id === 'target');
      const record = (node?.data as { paramsByModel?: Record<string, Record<string, unknown>> })
        .paramsByModel?.['elevenlabs-v3'];
      expect(record?.voice_id).toBe('Aria');
    });
  });

  it('keeps the name off the row it was clicked on, sparing a round trip', async () => {
    // The trigger shows a name while the record holds an id, and the query
    // that turns one into the other is keyed by both. Seeding it from the
    // clicked row spares that query a request whose whole job is to fetch back
    // what the user just saw — and which, until it lands or if it fails,
    // leaves a raw id on the trigger.
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    vi.spyOn(modelsApi, 'list').mockResolvedValue(catalog());
    seedAudioNode({ model: 'elevenlabs-v3' });
    render(panelTree({ model: 'elevenlabs-v3' }, client));
    act(() => {
      canvasSessions.of('s').getState().openGeneratePanel('target', 'audio');
    });
    await screen.findByTestId('generate-audio-execute');
    fireEvent.click(screen.getByTestId('generate-audio-settings-trigger'));
    fireEvent.click(screen.getByTestId('generate-audio-row-voice_id'));
    await screen.findByTestId('generate-voice-option-Aria');
    fireEvent.click(screen.getByTestId('generate-voice-option-Aria'));

    await waitFor(() => {
      expect(client.getQueryData(['voice', 'elevenlabs-v3', 'Aria'])).toEqual({
        id: 'Aria',
        name: 'Aria',
      });
    });
  });

  it('refuses a voice whose model is no longer the one on the node', async () => {
    // A collaborator switched the model while this picker was open. The id in
    // hand belongs to the outgoing model's domain; writing it into the
    // incoming model's record submits a value that vendor never issued.
    await openPanel({ model: 'elevenlabs-v3' });
    fireEvent.click(screen.getByTestId('generate-audio-settings-trigger'));
    fireEvent.click(screen.getByTestId('generate-audio-row-voice_id'));
    await screen.findByTestId('generate-voice-option-Aria');
    nodeDataMap(getDoc(docName.canvasSpace('p', 's')), 'target')?.set(
      'model',
      'fish-s2-pro',
    );
    fireEvent.click(screen.getByTestId('generate-voice-option-Aria'));

    await waitFor(() => {
      expect(toast.warning).toHaveBeenCalled();
    });
    const node = readCanvasGraph('p', 's').nodes.find((n) => n.id === 'target');
    const records = (
      node?.data as {
        paramsByModel?: Record<string, Record<string, unknown>>;
      }
    ).paramsByModel;
    expect(records?.['fish-s2-pro']?.reference_id).toBeUndefined();
  });

  it('stores a changed param on that same record', async () => {
    await openPanel({ model: 'elevenlabs-v3' });
    fireEvent.click(screen.getByTestId('generate-audio-settings-trigger'));
    fireEvent.click(screen.getByTestId('generate-audio-stability-stop-1'));

    await waitFor(() => {
      const node = readCanvasGraph('p', 's').nodes.find((n) => n.id === 'target');
      const record = (node?.data as { paramsByModel?: Record<string, Record<string, unknown>> })
        .paramsByModel?.['elevenlabs-v3'];
      expect(record?.stability).toBe(1);
    });
  });
});

describe('AudioGeneratePanelContainer — what the trigger says', () => {
  it('names the stored voice, rather than leaving its raw id on the trigger', async () => {
    // The record holds an id; the trigger shows a name. The two must differ
    // here, or the trigger's own id fallback satisfies the assertion and the
    // wiring under test could be severed without a word.
    getVoice.mockResolvedValue({ id: '21m00Tcm4Tlv', name: 'Rachel' });
    await openPanel({
      model: 'elevenlabs-v3',
      paramsByModel: { 'elevenlabs-v3': { voice_id: '21m00Tcm4Tlv' } },
    });

    await waitFor(() => {
      expect(screen.getByTestId('generate-audio-settings-trigger').textContent).toContain(
        'Rachel',
      );
    });
    expect(getVoice).toHaveBeenCalledWith('elevenlabs-v3', '21m00Tcm4Tlv');
  });
});

describe('AudioGeneratePanelContainer — submitting', () => {
  it('sends the list\'s first voice when none has been chosen', async () => {
    // User 2026-09-29: with no voice chosen, the voice is the first one.
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({} as never);
    await openPanel({ model: 'elevenlabs-v3' });
    await waitFor(() => expect(listVoices).toHaveBeenCalled());
    typePrompt('Good evening.');
    fireEvent.click(screen.getByTestId('generate-audio-execute'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[0]?.params.voice_id).toBe('Alice');
  });

  it('refuses when no voice is chosen and the list has none, and says which', async () => {
    listVoices.mockResolvedValue(voicePage([]));
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({} as never);
    await openPanel({ model: 'elevenlabs-v3' });
    await waitFor(() => expect(listVoices).toHaveBeenCalled());
    typePrompt('Good evening.');
    fireEvent.click(screen.getByTestId('generate-audio-execute'));
    // The sentence, not just that one appeared: both refusals a click can
    // reach warn, so "a toast fired" would survive the container naming the
    // prompt one here.
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith('Choose a voice', expect.anything()),
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('says which limit an upstream here holds the lines to, and sends nothing (#1521)', async () => {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({} as never);
    await openPanel({ model: 'capped-tts', paramsByModel: { 'capped-tts': { voice_id: 'Aria' } } });
    typePrompt('Good evening.');
    // The refusal is worked out off the render path, once the rules have loaded.
    await new Promise((resolve) => setTimeout(resolve, 300));
    fireEvent.click(screen.getByTestId('generate-audio-execute'));
    expect(toast.warning).toHaveBeenCalledWith('Capped TTS takes at most 5 characters in the text.', expect.objectContaining({ duration: 8000 }));
    expect(create).not.toHaveBeenCalled();
  });

  it('sends a run the upstream takes', async () => {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({} as never);
    await openPanel({ model: 'capped-tts', paramsByModel: { 'capped-tts': { voice_id: 'Aria' } } });
    typePrompt('Hi.');
    fireEvent.click(screen.getByTestId('generate-audio-execute'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  });

  it('sends the task once a voice and lines are in place', async () => {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({} as never);
    await openPanel({
      model: 'elevenlabs-v3',
      paramsByModel: { 'elevenlabs-v3': { voice_id: 'Aria' } },
    });
    typePrompt('Good evening.');
    fireEvent.click(screen.getByTestId('generate-audio-execute'));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const payload = create.mock.calls[0]?.[0];
    expect(payload?.task_type).toBe('tts');
    expect(payload?.model).toBe('elevenlabs-v3');
    expect(payload?.params.prompt).toBe('Good evening.');
    expect(payload?.params.voice_id).toBe('Aria');
  });

  it('spins and greys the button while the submit is out', async () => {
    // The container's own render-time gate call: severing it leaves the button
    // live and arrow-shaped through the whole POST, so a second click lands on
    // a latch that drops it without a word.
    let settle: (() => void) | undefined;
    vi.spyOn(canvasApi, 'createTask').mockImplementation(
      () =>
        new Promise((resolve) => {
          settle = () => resolve({} as never);
        }),
    );
    await openPanel({
      model: 'elevenlabs-v3',
      paramsByModel: { 'elevenlabs-v3': { voice_id: 'Aria' } },
    });
    typePrompt('Good evening.');
    fireEvent.click(screen.getByTestId('generate-audio-execute'));

    const btn = screen.getByTestId('generate-audio-execute');
    await waitFor(() => expect(btn).toHaveAttribute('aria-busy', 'true'));
    expect(btn).toHaveAttribute('aria-disabled', 'true');

    settle?.();
  });

  // inner#1490: the press is held outside the panel, so a reopened panel
  // shows it still waiting and a second press sends nothing.
  it('keeps the press waiting across closing and reopening the panel', async () => {
    let finish: (() => void) | undefined;
    const create = vi.spyOn(canvasApi, 'createTask').mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = () => resolve({} as never);
        }),
    );
    await openPanel({
      model: 'elevenlabs-v3',
      paramsByModel: { 'elevenlabs-v3': { voice_id: 'Aria' } },
    });
    typePrompt('Good evening.');
    fireEvent.click(screen.getByTestId('generate-audio-execute'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const kind = canvasSessions.of('s').getState().panelKind;
    act(() => {
      canvasSessions.of('s').getState().closeActivePanel();
    });
    act(() => {
      canvasSessions.of('s').getState().openGeneratePanel('target', 'audio');
    });
    const reopened = await screen.findByTestId('generate-audio-execute');
    await waitFor(() => expect(reopened).toHaveAttribute('aria-busy', 'true'));
    fireEvent.click(reopened);
    expect(create).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish?.();
    });
    expect(kind).toBe('generateAudio');
    expect(canvasSessions.of('s').getState().panelHostId).toBeNull();
  });

  it('stops waiting once a refused submit is answered', async () => {
    let refuse: (() => void) | undefined;
    vi.spyOn(canvasApi, 'createTask').mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          refuse = () => reject(new Error('refused'));
        }),
    );
    await openPanel({
      model: 'elevenlabs-v3',
      paramsByModel: { 'elevenlabs-v3': { voice_id: 'Aria' } },
    });
    typePrompt('Good evening.');
    const btn = screen.getByTestId('generate-audio-execute');
    fireEvent.click(btn);
    await waitFor(() => expect(btn).toHaveAttribute('aria-busy', 'true'));

    await act(async () => {
      refuse?.();
      await Promise.resolve();
    });

    await waitFor(() => expect(btn).not.toHaveAttribute('aria-busy'));
    expect(btn).not.toHaveAttribute('aria-disabled');
  });

  it('closes the panel, spinner and all, once an accepted submit is answered', async () => {
    let accept: (() => void) | undefined;
    vi.spyOn(canvasApi, 'createTask').mockImplementation(
      () =>
        new Promise((resolve) => {
          accept = () => resolve({} as never);
        }),
    );
    await openPanel({
      model: 'elevenlabs-v3',
      paramsByModel: { 'elevenlabs-v3': { voice_id: 'Aria' } },
    });
    typePrompt('Good evening.');
    const btn = screen.getByTestId('generate-audio-execute');
    fireEvent.click(btn);
    await waitFor(() => expect(btn).toHaveAttribute('aria-busy', 'true'));

    await act(async () => {
      accept?.();
      await Promise.resolve();
    });

    await waitFor(() =>
      expect(screen.queryByTestId('generate-audio-execute')).toBeNull(),
    );
  });

  it('refuses on a locked node', async () => {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({} as never);
    await openPanel({
      model: 'elevenlabs-v3',
      paramsByModel: { 'elevenlabs-v3': { voice_id: 'Aria' } },
      locked: true,
    });
    typePrompt('Good evening.');
    fireEvent.click(screen.getByTestId('generate-audio-execute'));
    await waitFor(() => expect(toast.warning).toHaveBeenCalled());
    expect(create).not.toHaveBeenCalled();
  });
});

describe('AudioGeneratePanelContainer — a mode switch that takes the slot away', () => {
  it('ends the running pick and says so', async () => {
    // The slot list comes from the mode, and a collaborator can write the
    // mode. Without the message the canvas simply stops dimming candidates
    // mid-pick and nothing says why.
    const view = await openPanel({ mode: 'voice_clone', model: 'qwen3-tts-voice-clone' });
    fireEvent.click(await screen.findByTestId('generate-audio-tool-ref-audio'));
    expect(canvasSessions.of('s').getState().pickSession?.purpose).toBe('refAudio');
    vi.mocked(toast.warning).mockClear();

    const moved = { mode: 'tts', model: 'elevenlabs-v3' };
    seedAudioNode(moved);
    view.rerender(panelTree(moved));

    await waitFor(() => expect(canvasSessions.of('s').getState().pickSession).toBeNull());
    expect(vi.mocked(toast.warning).mock.calls.at(-1)?.[0]).toBe(
      en.canvas.generatePanel.pickEnded,
    );
  });

  it('names the collaborator when the mode change was theirs', async () => {
    // Same ending, other author. Only the first wording was pinned before
    // this case, so the call site could have passed a constant and stayed
    // green.
    const byPeer = (): boolean => false;
    const view = await openPanel(
      { mode: 'voice_clone', model: 'qwen3-tts-voice-clone' },
      byPeer,
    );
    fireEvent.click(await screen.findByTestId('generate-audio-tool-ref-audio'));
    expect(canvasSessions.of('s').getState().pickSession?.purpose).toBe('refAudio');
    vi.mocked(toast.warning).mockClear();

    const moved = { mode: 'tts', model: 'elevenlabs-v3' };
    seedAudioNode(moved);
    view.rerender(panelTree(moved, undefined, byPeer));

    await waitFor(() => expect(canvasSessions.of('s').getState().pickSession).toBeNull());
    expect(vi.mocked(toast.warning).mock.calls.at(-1)?.[0]).toBe(
      en.canvas.generatePanel.pickEndedByPeer,
    );
  });
});

/**
 * The two music modes (#1960).
 *
 * The surface they add is a second editor: a style brief above, the words to
 * sing below. Both boxes are live views of their own Yjs fragment, which is
 * why the container owns them and the panel takes them as slots.
 *
 * Measured against the WaveSpeed gateway on 2026-09-05: both models refuse a
 * run without lyrics.
 */
describe('AudioGeneratePanelContainer — the music modes', () => {
  it('opens a second box for the words to sing', async () => {
    await openPanel({ mode: 't2m', model: 'minimax-music-3.0' });
    expect(screen.getByTestId('generate-prompt-editor')).toBeInTheDocument();
    expect(screen.getByTestId('generate-lyrics-editor')).toBeInTheDocument();
  });

  it('names the style box on a music model that takes no lyrics, as on one that does', async () => {
    // The box still asks for a style brief; without its name it would read as
    // the plain prompt every other mode shows (user 2026-09-06).
    await openPanel({ mode: 't2m', model: 'mureka-v9.5-generate-bgm' });
    expect(screen.queryByTestId('generate-lyrics-editor')).toBeNull();
    expect(screen.getByText('Style')).toBeInTheDocument();
  });

  it('leaves the prompt box unnamed on a mode that asks for no style', async () => {
    await openPanel({ mode: 'sfx', model: 'sonilo-sfx-v1' });
    expect(screen.queryByText('Style')).toBeNull();
  });

  it('opens one box on a mode that collects no lyrics', async () => {
    await openPanel({ mode: 'sfx', model: 'sonilo-sfx-v1' });
    expect(screen.queryByTestId('generate-lyrics-editor')).toBeNull();
  });

  it('refuses text to music while the lyrics box is empty, and says which', async () => {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({} as never);
    await openPanel({ mode: 't2m', model: 'minimax-music-3.0' });
    typePrompt('warm indie folk, 90 BPM');
    fireEvent.click(screen.getByTestId('generate-audio-execute'));
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        'Write the lyrics first',
        expect.anything(),
      ),
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('refuses reference to music on the same empty box', async () => {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({} as never);
    await openPanel({
      mode: 'a2m',
      model: 'mureka-v9.5-generate-song',
      musicSong: { url: 'https://x/y.mp3' },
    });
    typePrompt('same mood, slower');
    fireEvent.click(screen.getByTestId('generate-audio-execute'));
    await waitFor(() =>
      expect(toast.warning).toHaveBeenCalledWith(
        'Write the lyrics first',
        expect.anything(),
      ),
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('sends the style and the words as two separate fields', async () => {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({} as never);
    await openPanel({ mode: 't2m', model: 'minimax-music-3.0' });
    typePrompt('warm indie folk, 90 BPM');
    typeLyrics('[Verse]', 'morning light');
    fireEvent.click(screen.getByTestId('generate-audio-execute'));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const payload = create.mock.calls[0]?.[0];
    expect(payload?.task_type).toBe('audio');
    expect(payload?.model).toBe('minimax-music-3.0');
    expect(payload?.params.prompt).toBe('warm indie folk, 90 BPM');
    // One newline per line the user pressed Enter on. The style box keeps
    // the prompt default (a blank line between blocks); lyrics are the field
    // whose line structure IS the content.
    expect(payload?.params.lyrics).toBe('[Verse]\nmorning light');
  });

  it('composes from a melody and the lyrics alone, with no style box', async () => {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({} as never);
    await openPanel({
      mode: 'a2m',
      model: 'mureka-v9.5-generate-song',
      paramsByModel: { 'mureka-v9.5-generate-song': { compose_from: 'melody' } },
      musicMelody: { url: 'https://x/m.mp3' },
      // Picked while composing from style and references; kept, not sent.
      musicSong: { url: 'https://x/y.mp3' },
    });
    expect(screen.queryByTestId('generate-prompt-group-prompt')).toBeNull();
    expect(screen.getByTestId('generate-audio-tool-music-melody')).toBeInTheDocument();
    expect(screen.queryByTestId('generate-audio-tool-music-song')).toBeNull();
    expect(screen.queryByTestId('generate-audio-tool-music-vocal')).toBeNull();
    typeLyrics('la la la');
    fireEvent.click(screen.getByTestId('generate-audio-execute'));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const params = create.mock.calls[0]?.[0]?.params;
    expect(params?.melody).toBe('https://x/m.mp3');
    // An undrawn slot travels as null, which the worker leaves out of the request.
    expect(params?.song ?? null).toBeNull();
    expect(params?.prompt ?? '').toBe('');
  });

  it('says which limit the lyrics break, and sends nothing (#1521)', async () => {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({} as never);
    await openPanel({
      mode: 'a2m',
      model: 'mureka-v9.5-generate-song',
      paramsByModel: { 'mureka-v9.5-generate-song': { compose_from: 'melody' } },
      musicMelody: { url: 'https://x/m.mp3' },
    });
    typeLyrics('la la la la la la la la');
    // The refusal is worked out off the render path, once the rules have loaded.
    await new Promise((resolve) => setTimeout(resolve, 300));
    fireEvent.click(screen.getByTestId('generate-audio-execute'));
    expect(toast.warning).toHaveBeenCalledWith('Mureka V9.5 Song takes at most 20 characters in the lyrics.', expect.objectContaining({ duration: 8000 }));
    expect(create).not.toHaveBeenCalled();
  });

  it('offers song and vocals, and no melody, when composing from style and references', async () => {
    await openPanel({ mode: 'a2m', model: 'mureka-v9.5-generate-song' });
    expect(screen.getByTestId('generate-prompt-group-prompt')).toBeInTheDocument();
    expect(screen.getByTestId('generate-audio-tool-music-song')).toBeInTheDocument();
    expect(screen.getByTestId('generate-audio-tool-music-vocal')).toBeInTheDocument();
    expect(screen.queryByTestId('generate-audio-tool-music-melody')).toBeNull();
    expect(screen.getByTestId('generate-audio-settings-trigger')).toBeInTheDocument();
  });

  describe('changing the voice of a recording (inner#2478)', () => {
    const CHANGING = { mode: 'voice_clone', model: 'chatterbox-speech-to-speech' };

    it('says no prompt is needed in place of the box, and shows the words again on a model that reads them', async () => {
      const cloning = { mode: 'voice_clone', model: 'qwen3-tts-voice-clone' };
      const view = await openPanel(cloning);
      typePrompt('Good evening.');
      await waitFor(() => expect(screen.getByTestId('generate-prompt-editor')).toHaveTextContent('Good evening.'));

      view.rerender(panelTree(CHANGING));
      expect(await screen.findByTestId('generate-prompt-not-used')).toHaveTextContent('This model does not need a prompt.');
      expect(screen.queryByTestId('generate-prompt-editor')).toBeNull();
      expect(screen.queryByTestId('prompt-fullscreen-button')).toBeNull();

      view.rerender(panelTree(cloning));
      expect(await screen.findByTestId('generate-prompt-editor')).toHaveTextContent('Good evening.');
      expect(screen.queryByTestId('generate-prompt-not-used')).toBeNull();
    });

    it('offers the recording before the voice sample, and only the sample on a cloning model', async () => {
      const view = await openPanel(CHANGING);
      const recording = screen.getByTestId('generate-audio-tool-source-recording');
      const sample = screen.getByTestId('generate-audio-tool-ref-audio');
      expect(recording).toHaveTextContent('Recording');
      expect(recording.compareDocumentPosition(sample) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

      view.rerender(panelTree({ mode: 'voice_clone', model: 'qwen3-tts-voice-clone' }));
      await waitFor(() => expect(screen.queryByTestId('generate-audio-tool-source-recording')).toBeNull());
      expect(screen.getByTestId('generate-audio-tool-ref-audio')).toBeInTheDocument();
    });

    it('starts the pick of the recording from its button', async () => {
      await openPanel(CHANGING);
      fireEvent.click(screen.getByTestId('generate-audio-tool-source-recording'));
      expect(canvasSessions.of('s').getState().pickSession?.purpose).toBe('sourceRecording');
    });

    it('asks for the recording and sends nothing without one, a sample picked or not', async () => {
      const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({} as never);
      await openPanel({ ...CHANGING, refAudio: { url: 'https://x/voice.mp3' } });
      fireEvent.click(screen.getByTestId('generate-audio-execute'));
      expect(vi.mocked(toast.warning).mock.calls.at(-1)?.[0]).toBe('Pick a recording first');
      expect(create).not.toHaveBeenCalled();
    });

    it.each([
      ['with the sample', { refAudio: { url: 'https://x/voice.mp3' } }, 'https://x/voice.mp3'],
      ['in the model\'s own voice without one', {}, null],
    ])('sends the recording %s', async (_name, sample, audio) => {
      const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({} as never);
      await openPanel({ ...CHANGING, sourceRecording: { url: 'https://x/line.mp3' }, ...sample });
      fireEvent.click(screen.getByTestId('generate-audio-execute'));
      await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
      const params = create.mock.calls[0]?.[0]?.params;
      expect(params?.source_audio).toBe('https://x/line.mp3');
      expect(params?.audio ?? null).toBe(audio);
      expect(params?.prompt ?? '').toBe('');
    });

    it('sends a recording larger than the model takes, which is made an MP3 it takes (inner#2134)', async () => {
      const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({} as never);
      const url = 'https://x/line.mp3';
      await openPanel({ ...CHANGING, sourceRecording: { url } }, undefined, {
        nodes: [{ id: 'src', type: 'audio', data: { handling: false, content: url, sizeBytes: 60_000_000, mimeType: 'audio/mpeg' } }],
      });
      fireEvent.click(screen.getByTestId('generate-audio-execute'));
      await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
      expect(create.mock.calls[0]?.[0]?.params).toMatchObject({ source_audio: url });
    });

    it('shows the first cloning model on a node that stored a model no longer offered', async () => {
      await openPanel({ mode: 'voice_clone', model: 'elevenlabs-voice-changer', refAudio: { url: 'https://x/line.mp3' } });
      expect(screen.getByTestId('generate-model-trigger')).toHaveTextContent('Qwen3 Voice Clone');
    });
  });

  it('keeps and sends the style in Text to Music after a melody was chosen in Reference to Music', async () => {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({} as never);
    await openPanel({
      mode: 't2m',
      model: 'mureka-v9.5-generate-song',
      paramsByModel: { 'mureka-v9.5-generate-song': { compose_from: 'melody' } },
    });
    expect(screen.getByTestId('generate-prompt-group-prompt')).toBeInTheDocument();
    typePrompt('lo-fi piano');
    typeLyrics('la la la');
    fireEvent.click(screen.getByTestId('generate-audio-execute'));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const params = create.mock.calls[0]?.[0]?.params;
    expect(params?.prompt).toBe('lo-fi piano');
    // A setting of Reference to Music alone stays off a Text to Music run.
    expect(params).not.toHaveProperty('compose_from');
  });

  it('sends no style written before switching to a melody, and keeps it on the node', async () => {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({} as never);
    const node = { mode: 'a2m', model: 'mureka-v9.5-generate-song', musicMelody: { url: 'https://x/m.mp3' } };
    const view = await openPanel(node);
    typePrompt('lo-fi piano');
    await waitFor(() => expect(screen.getByTestId('generate-prompt-editor')).toHaveTextContent('lo-fi piano'));
    fireEvent.click(screen.getByTestId('generate-audio-settings-trigger'));
    fireEvent.click(await screen.findByTestId('generate-param-compose_from-option-melody'));
    // The canvas hands the panel the node the setting was written to.
    view.rerender(panelTree({ ...node, paramsByModel: { 'mureka-v9.5-generate-song': { compose_from: 'melody' } } }));
    await waitFor(() => expect(screen.queryByTestId('generate-prompt-group-prompt')).toBeNull());
    typeLyrics('la la la');
    // The vendor refuses a melody beside a style; the style left on the node is
    // not sent, so it refuses nothing (#1521). Pressed once the rules have read the run.
    await new Promise((resolve) => setTimeout(resolve, 300));
    fireEvent.click(screen.getByTestId('generate-audio-execute'));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(toast.warning).not.toHaveBeenCalled();
    const params = create.mock.calls[0]?.[0]?.params;
    expect(params?.melody).toBe('https://x/m.mp3');
    expect(params?.prompt ?? '').toBe('');
    expect(getPromptFragment('p', 's', 'target', storedMode())?.toString()).toContain('lo-fi piano');
  });

  it('inserts a rail row into the lyrics when composing from a melody, with no style box drawn', async () => {
    const board = textSource('src', 'let the river carry me home');
    await openPanel(
      { mode: 'a2m', model: 'mureka-v9.5-generate-song', paramsByModel: { 'mureka-v9.5-generate-song': { compose_from: 'melody' } } },
      returnsTrue,
      board,
    );
    expect(await screen.findByTestId('generate-lyrics-editor')).toBeVisible();
    fireEvent.click(screen.getByTestId('generate-ref-insert-e-src'));

    await waitFor(() =>
      expect(getLyricsFragment('p', 's', 'target', storedMode())?.toString()).toContain('sourceNodeId="src"'),
    );
  });

  it('asks for the melody when composing from one with nothing picked', async () => {
    await openPanel({
      mode: 'a2m',
      model: 'mureka-v9.5-generate-song',
      paramsByModel: { 'mureka-v9.5-generate-song': { compose_from: 'melody' } },
      // Picked while composing from style and references; not on screen now.
      musicSong: { url: 'https://x/y.mp3' },
    });
    typeLyrics('la la la');
    fireEvent.click(screen.getByTestId('generate-audio-execute'));
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith('Pick a melody first', expect.anything()));
  });

  it('asks for a song or vocals when composing from style and references with nothing picked', async () => {
    await openPanel({
      mode: 'a2m',
      model: 'mureka-v9.5-generate-song',
      musicMelody: { url: 'https://x/m.mp3' },
    });
    typePrompt('warm indie folk');
    typeLyrics('la la la');
    fireEvent.click(screen.getByTestId('generate-audio-execute'));
    await waitFor(() => expect(toast.warning).toHaveBeenCalledWith('Pick a song or vocals first', expect.anything()));
  });

  it('carries a picked reference under the name its vendor reads', async () => {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({} as never);
    await openPanel({
      mode: 'a2m',
      model: 'mureka-v9.5-generate-song',
      musicSong: { url: 'https://x/y.mp3' },
    });
    typePrompt('same mood, slower');
    typeLyrics('la la la');
    fireEvent.click(screen.getByTestId('generate-audio-execute'));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[0]?.params.song).toBe('https://x/y.mp3');
  });

  it('asks for the words in the lyrics box placeholder', async () => {
    await openPanel({ mode: 't2m', model: 'minimax-music-3.0' });
    const box = await screen.findByTestId('generate-lyrics-editor');
    await waitFor(() =>
      expect(box.querySelector('[data-placeholder]')).toHaveAttribute(
        'data-placeholder',
        'Write the lyrics',
      ),
    );
  });

  it('leaves the lyrics box writable', async () => {
    await openPanel({ mode: 't2m', model: 'minimax-music-3.0' });
    const box = await screen.findByTestId('generate-lyrics-editor');
    await waitFor(() =>
      expect(box.querySelector('.ProseMirror')).toHaveAttribute(
        'contenteditable',
        'true',
      ),
    );
  });

  // 歌词也能引用 text 节点（user 2026-09-06）：一首歌的词常常已经写在画布上
  // 的某个文本节点里，而 @ 引用正是把那份内容接过来的入口。风格框一直可以，
  // 歌词框此前拿到的是一个空参考池，弹层只能答「没有可引用的内容」。
  it('substitutes a text chip in the lyrics with the source node’s words', async () => {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({} as never);
    const board = textSource('src', 'let the river carry me home');
    await openPanel(
      { mode: 't2m', model: 'minimax-music-3.0' },
      returnsTrue,
      board,
    );
    typePrompt('dream pop, slow');
    // Words beside the chip, so the execute gate lets this through and the one
    // thing under test is what the chip turns into.
    typeLyricsMentioning('sing: ', ['src']);
    fireEvent.click(screen.getByTestId('generate-audio-execute'));

    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[0]?.params.lyrics).toContain(
      'let the river carry me home',
    );
  });

  // The rail row's insert button puts the chip into the box on show (#1201).
  // Only one of the two is open at a time, and a chip landing in the hidden
  // one is a chip the writer never sees arrive.
  it('opens on the style box, with the lyrics as one row', async () => {
    await openPanel({ mode: 't2m', model: 'minimax-music-3.0' });
    expect(screen.getByTestId('generate-prompt-editor')).toBeVisible();
    expect(await screen.findByTestId('generate-lyrics-editor')).not.toBeVisible();
  });

  it('inserts a rail row into the lyrics once their row is opened', async () => {
    const board = textSource('src', 'let the river carry me home');
    await openPanel(
      { mode: 't2m', model: 'minimax-music-3.0' },
      returnsTrue,
      board,
    );
    fireEvent.click(screen.getByTestId('generate-prompt-group-lyrics-toggle'));
    fireEvent.click(screen.getByTestId('generate-ref-insert-e-src'));

    // Yjs lower-cases element names when it serializes, so the chip reads as
    // `referencemention` here; the source id is what says it is the right one.
    await waitFor(() =>
      expect(getLyricsFragment('p', 's', 'target', storedMode())?.toString()).toContain(
        'sourceNodeId="src"',
      ),
    );
    expect(getPromptFragment('p', 's', 'target', storedMode())?.toString()).not.toContain(
      'sourceNodeId="src"',
    );
  });

  it('inserts a rail row into the open style box, wherever the caret was before', async () => {
    const board = textSource('src', 'let the river carry me home');
    await openPanel(
      { mode: 't2m', model: 'minimax-music-3.0' },
      returnsTrue,
      board,
    );
    const lyrics = await screen.findByTestId('generate-lyrics-editor');
    // A real focus move into the hidden box: the open one still decides.
    act(() => {
      (lyrics.querySelector('.ProseMirror') as HTMLElement).focus();
    });
    fireEvent.click(screen.getByTestId('generate-ref-insert-e-src'));

    await waitFor(() =>
      expect(getPromptFragment('p', 's', 'target', storedMode())?.toString()).toContain(
        'sourceNodeId="src"',
      ),
    );
    expect(getLyricsFragment('p', 's', 'target', storedMode())?.toString()).not.toContain(
      'sourceNodeId="src"',
    );
  });

  it('puts the caret in the lyrics box when the writer opens it', async () => {
    await openPanel({ mode: 't2m', model: 'minimax-music-3.0' });
    fireEvent.click(screen.getByTestId('generate-prompt-group-lyrics-toggle'));
    const lyrics = screen.getByTestId('generate-lyrics-editor');
    await waitFor(() =>
      expect(lyrics.contains(document.activeElement)).toBe(true),
    );
  });

  it('shows the lyrics row their first line with words, and follows what is typed', async () => {
    const board = textSource('src', 'let the river carry me home');
    await openPanel(
      { mode: 't2m', model: 'minimax-music-3.0' },
      returnsTrue,
      board,
    );
    act(() => typeLyrics('', 'Walking down the empty street', 'second line'));
    await waitFor(() =>
      expect(screen.getByTestId('generate-prompt-group-lyrics-toggle')).toHaveTextContent(
        'Walking down the empty street',
      ),
    );
    expect(screen.getByTestId('generate-prompt-group-lyrics-toggle')).not.toHaveTextContent('second line');
  });

  it('opens the style box when the mode switches to another pair of boxes (#1201)', async () => {
    const view = await openPanel({ mode: 't2m', model: 'mureka-v9.5-generate-song' });
    fireEvent.click(screen.getByTestId('generate-prompt-group-lyrics-toggle'));
    expect(screen.getByTestId('generate-lyrics-editor')).toBeVisible();

    view.rerender(panelTree({ mode: 'a2m', model: 'mureka-v9.5-generate-song' }));

    await waitFor(() => expect(screen.getByTestId('generate-prompt-editor')).toBeVisible());
    expect(screen.getByTestId('generate-lyrics-editor')).not.toBeVisible();
  });

  it('closes the lyrics full screen when the lyrics box goes, and opens it again on a new editor (inner#2115)', async () => {
    const view = await openPanel({ mode: 't2m', model: 'minimax-music-3.0' });
    /**
     * Opens the lyrics full screen and returns its editor's element.
     * @returns The editor's element.
     */
    const openLyricsFullscreen = async (): Promise<Element> => {
      fireEvent.click(await screen.findByTestId('generate-prompt-group-lyrics-toggle'));
      fireEvent.click(screen.getByTestId('prompt-fullscreen-button'));
      return waitFor(() => {
        const editor = screen.getByTestId('prompt-fullscreen').querySelector('.ProseMirror');
        expect(editor).not.toBeNull();
        return editor as Element;
      });
    };
    const first = await openLyricsFullscreen();
    view.rerender(panelTree({ mode: 't2m', model: 'mureka-v9.5-generate-bgm' }));
    await waitFor(() => expect(screen.queryByTestId('prompt-fullscreen')).toBeNull());
    view.rerender(panelTree({ mode: 't2m', model: 'minimax-music-3.0' }));
    expect(await openLyricsFullscreen()).not.toBe(first);
  });

  it('keeps the lyrics open when the model switches within the mode (#1201)', async () => {
    const view = await openPanel({ mode: 't2m', model: 'minimax-music-3.0' });
    fireEvent.click(screen.getByTestId('generate-prompt-group-lyrics-toggle'));

    view.rerender(panelTree({ mode: 't2m', model: 'mureka-v9.5-generate-song' }));

    await screen.findByTestId('generate-lyrics-editor');
    expect(screen.getByTestId('generate-lyrics-editor')).toBeVisible();
    expect(screen.getByTestId('generate-prompt-editor')).not.toBeVisible();
  });

  it('still inserts once the open box goes away', async () => {
    // The lyrics were open, and then the box left: a mode switch takes it
    // away, and the style box left standing is the one on show.
    const board = textSource('src', 'let the river carry me home');
    const view = await openPanel(
      { mode: 't2m', model: 'minimax-music-3.0' },
      returnsTrue,
      board,
    );
    fireEvent.click(screen.getByTestId('generate-prompt-group-lyrics-toggle'));

    // Re-render on a mode that collects no lyrics. Clicking the mode picker
    // writes to Yjs, and this suite feeds the node in as a prop, so the panel
    // sees the switch only when that prop changes (todo #2105).
    view.rerender(
      panelTree({ mode: 'tts', model: 'elevenlabs-v3' }, undefined, returnsTrue, board),
    );
    await waitFor(() =>
      expect(screen.queryByTestId('generate-lyrics-editor')).toBeNull(),
    );

    fireEvent.click(screen.getByTestId('generate-ref-insert-e-src'));
    await waitFor(() =>
      expect(getPromptFragment('p', 's', 'target', 'tts')?.toString()).toContain(
        'sourceNodeId="src"',
      ),
    );
  });

});

describe('AudioGeneratePanelContainer — a dialogue written line by line (inner#1825)', () => {
  const GEMINI: ModelEntry = {
    ...ELEVEN,
    name: 'gemini-3.8-flash-text-to-speech',
    display_name: 'Gemini 3.1 Flash TTS',
    params: {
      speakers: {
        description: '',
        default: null,
        type: 'items',
        min_items: 2,
        max_items: 2,
        replaces: 'voice_id',
        fields: { speaker: { type: 'text' }, voice: { values: ['Kore', 'Puck'] } },
      },
      voice_id: { description: '', default: 'Kore', remote_source: 'voices' },
    },
  } as ModelEntry;
  const PAIR = [{ speaker: 'Ava', voice: 'Kore' }, { speaker: 'Leo', voice: 'Puck' }];

  /**
   * Opens the panel on a Gemini node whose tts prompt holds the given lines.
   * @param lines - Each line's speaker and words.
   * @param standInOn - Which side the record is on.
   */
  async function openDialogue(lines: Array<[number, string]>, standInOn = true): Promise<void> {
    vi.spyOn(modelsApi, 'list').mockResolvedValue({ ...catalog(), tts: [GEMINI, ...catalog().tts] });
    const data = { mode: 'tts', model: GEMINI.name, paramsByModel: { [GEMINI.name]: { speakers: PAIR, _stand_in_on: standInOn } } };
    seedAudioNode(data);
    const fragment = getPromptFragment('p', 's', 'target', 'tts');
    if (!fragment) throw new Error('the node has no tts prompt');
    fragment.insert(
      0,
      lines.map(([speaker, text]) => {
        const paragraph = new Y.XmlElement('paragraph');
        paragraph.setAttribute('speaker', speaker as unknown as string);
        if (text !== '') paragraph.insert(0, [new Y.XmlText(text)]);
        return paragraph;
      }),
    );
    render(panelTree(data));
    act(() => {
      canvasSessions.of('s').getState().openGeneratePanel('target', 'audio');
    });
    await screen.findByTestId('generate-audio-execute');
  }

  /**
   * The tts prompt as stored: each paragraph's speaker and words.
   * @returns One entry per paragraph.
   */
  function stored(): Array<[unknown, string]> {
    return (getPromptFragment('p', 's', 'target', 'tts')?.toArray() ?? [])
      .filter((block): block is Y.XmlElement => block instanceof Y.XmlElement && block.nodeName === 'paragraph')
      .map((block) => [block.getAttribute('speaker') ?? null, block.toArray().map((child) => (child instanceof Y.XmlText ? child.toString() : '')).join('')]);
  }

  it('says to write a line when every line is blank, and sends nothing', async () => {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({} as never);
    await openDialogue([[1, ''], [2, '   ']]);
    fireEvent.click(screen.getByTestId('generate-audio-execute'));
    await waitFor(() => expect(toast.warning).toHaveBeenCalled());
    expect(create).not.toHaveBeenCalled();
    // The sentence, not just that one appeared: an empty dialogue would
    // otherwise say the prompt one.
    expect(vi.mocked(toast.warning).mock.calls.at(-1)?.[0]).toBe(t('canvas.generatePanel.refuseExecuteNoLines'));
    expect((en.canvas.generatePanel as unknown as Record<string, string | undefined>).refuseExecuteNoLines).toBe(t('canvas.generatePanel.refuseExecuteNoLines'));
  });

  it('sends the lines written out after each speaker\'s name', async () => {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({} as never);
    await openDialogue([[1, 'Hi.'], [2, 'Hello.']]);
    fireEvent.click(screen.getByTestId('generate-audio-execute'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect(create.mock.calls[0]?.[0]?.params.prompt).toBe('Ava: Hi.\nLeo: Hello.');
    expect(create.mock.calls[0]?.[0]?.params.speakers).toEqual(PAIR);
  });

  it('names each speaker\'s voice beside it in a line\'s speaker menu', async () => {
    await openDialogue([[1, 'Hi.'], [2, 'Hello.']]);
    const user = userEvent.setup();
    await user.click((await screen.findAllByTestId('dialogue-line-speaker'))[0] as HTMLElement);
    expect(await screen.findByTestId('dialogue-line-speaker-option-1')).toHaveTextContent('Kore');
    expect(screen.getByTestId('dialogue-line-speaker-option-2')).toHaveTextContent('Puck');
  });

  it('keeps the lines\' words and speakers as they are when the reading mode goes to single and back', async () => {
    await openDialogue([[1, 'Hi.'], [2, 'Hello.']]);
    const before = stored();
    fireEvent.click(screen.getByTestId('generate-audio-settings-trigger'));
    fireEvent.click(await screen.findByTestId('generate-audio-reading-single'));
    await waitFor(() => {
      const node = readCanvasGraph('p', 's').nodes.find((n) => n.id === 'target');
      expect((node?.data as { paramsByModel?: Record<string, Record<string, unknown>> }).paramsByModel?.[GEMINI.name]?._stand_in_on).toBe(false);
    });
    expect(stored()).toEqual(before);
    fireEvent.click(screen.getByTestId('generate-audio-reading-dialogue'));
    await waitFor(() => {
      const node = readCanvasGraph('p', 's').nodes.find((n) => n.id === 'target');
      expect((node?.data as { paramsByModel?: Record<string, Record<string, unknown>> }).paramsByModel?.[GEMINI.name]?._stand_in_on).toBe(true);
    });
    expect(stored()).toEqual(before);
  });
});

describe('AudioGeneratePanelContainer — a text setting a model needs written (inner#1825)', () => {
  const DESIGN: ModelEntry = {
    ...ELEVEN,
    name: 'qwen3-tts-voice-design',
    display_name: 'Qwen3 TTS Voice Design',
    params: {
      voice_description: { description: '', default: 'A warm narrator', type: 'text', min_length: 1, fill: 'panel' },
    },
  } as ModelEntry;

  it('says to fill the setting in when it is emptied, and sends nothing', async () => {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({} as never);
    vi.spyOn(modelsApi, 'list').mockResolvedValue({ ...catalog(), tts: [DESIGN, ...catalog().tts] });
    const data = { mode: 'tts', model: DESIGN.name, paramsByModel: { [DESIGN.name]: { voice_description: '' } } };
    seedAudioNode(data);
    const fragment = getPromptFragment('p', 's', 'target', 'tts');
    if (!fragment) throw new Error('the node has no tts prompt');
    const paragraph = new Y.XmlElement('paragraph');
    paragraph.insert(0, [new Y.XmlText('Hello.')]);
    fragment.insert(0, [paragraph]);
    render(panelTree(data));
    act(() => {
      canvasSessions.of('s').getState().openGeneratePanel('target', 'audio');
    });
    fireEvent.click(await screen.findByTestId('generate-audio-execute'));
    await waitFor(() => expect(toast.warning).toHaveBeenCalled());
    expect(vi.mocked(toast.warning).mock.calls.at(-1)?.[0]).toBe(
      t('canvas.generatePanel.refuseExecuteParamEmpty', { name: t('canvas.generatePanel.param.voice_description') }),
    );
    expect(create).not.toHaveBeenCalled();
  });
});

describe('AudioGeneratePanelContainer — the request a Run builds for the node', () => {
  const GEMINI: ModelEntry = {
    ...ELEVEN,
    name: 'gemini-3.8-flash-text-to-speech',
    display_name: 'Gemini 3.1 Flash TTS',
    params: {
      speakers: {
        description: '',
        default: null,
        type: 'items',
        min_items: 2,
        max_items: 2,
        replaces: 'voice_id',
        fields: { speaker: { type: 'text' }, voice: { values: ['Kore', 'Puck'] } },
      },
      voice_id: { description: '', default: 'Kore', remote_source: 'voices' },
    },
  } as ModelEntry;

  /**
   * Presses the panel's generate button and reads what it sent.
   * @param data - The target's data.
   * @param client - The query client the panel reads its first voice through.
   * @param board - Extra board nodes and edges.
   * @param ready - Waits for what the press needs besides an enabled button.
   * @returns The request the panel sent.
   */
  async function panelSends(
    data: Record<string, unknown>,
    client: QueryClient,
    board: BoardExtras = {},
    ready: () => Promise<void> = async () => undefined,
  ): Promise<unknown> {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({} as never);
    render(panelTree(data, client, returnsTrue, board));
    act(() => {
      canvasSessions.of('s').getState().openGeneratePanel('target', 'audio');
    });
    const execute = await screen.findByTestId('generate-audio-execute');
    await waitFor(() => expect(execute).not.toBeDisabled());
    await ready();
    fireEvent.click(execute);
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    return create.mock.calls[0]?.[0];
  }

  it('is the request the panel sends, a text chip saying its node\'s words and the list\'s first voice standing in', async () => {
    const models = catalog();
    vi.spyOn(modelsApi, 'list').mockResolvedValue(models);
    const data = { mode: 'tts', model: 'elevenlabs-v3' };
    seedAudioNode(data);
    const board = textSource('lines', 'Good evening, everyone.');
    const fragment = getPromptFragment('p', 's', 'target', 'tts');
    if (!fragment) throw new Error('the node has no tts prompt');
    const paragraph = new Y.XmlElement('paragraph');
    const chip = new Y.XmlElement('referenceMention');
    chip.setAttribute('sourceNodeId', 'lines');
    chip.setAttribute('kind', 'text');
    paragraph.insert(0, [new Y.XmlText('Say: '), chip]);
    fragment.insert(0, [paragraph]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const sent = await panelSends(data, client, board, async () => {
      await waitFor(() => expect(client.getQueryData(firstVoiceKey('elevenlabs-v3'))).toBeDefined());
    });
    const built = taskRequestForNode({
      projectId: 'p',
      spaceId: 's',
      nodeId: 'target',
      catalog: models,
      firstVoiceOf: (model) => client.getQueryData(firstVoiceKey(model)),
      keyPlan: undefined,
    });
    expect(built.params.prompt).toContain('Good evening, everyone.');
    expect(built.params.voice_id).toBe('Alice');
    expect(built).toEqual(sent);
  });

  it('is the request the panel sends for a dialogue written line by line', async () => {
    const models = { ...catalog(), tts: [GEMINI, ...catalog().tts] };
    vi.spyOn(modelsApi, 'list').mockResolvedValue(models);
    const pair = [{ speaker: 'Ava', voice: 'Kore' }, { speaker: 'Leo', voice: 'Puck' }];
    const data = { mode: 'tts', model: GEMINI.name, paramsByModel: { [GEMINI.name]: { speakers: pair, _stand_in_on: true } } };
    seedAudioNode(data);
    const fragment = getPromptFragment('p', 's', 'target', 'tts');
    if (!fragment) throw new Error('the node has no tts prompt');
    fragment.insert(
      0,
      ([[1, 'Hi.'], [2, 'Hello.']] as const).map(([speaker, text]) => {
        const paragraph = new Y.XmlElement('paragraph');
        paragraph.setAttribute('speaker', speaker as unknown as string);
        paragraph.insert(0, [new Y.XmlText(text)]);
        return paragraph;
      }),
    );
    const built = taskRequestForNode({ projectId: 'p', spaceId: 's', nodeId: 'target', catalog: models, keyPlan: undefined });
    expect(built.params.prompt).toBe('Ava: Hi.\nLeo: Hello.');
    expect(built).toEqual(await panelSends(data, new QueryClient()));
  });

  it('is the request the panel sends for a song, its lyrics one line per line', async () => {
    const models = catalog();
    vi.spyOn(modelsApi, 'list').mockResolvedValue(models);
    const data = { mode: 't2m', model: 'minimax-music-3.0' };
    seedAudioNode(data);
    typePrompt('warm indie folk, 90 BPM');
    typeLyrics('[Verse]', 'morning light');
    const built = taskRequestForNode({ projectId: 'p', spaceId: 's', nodeId: 'target', catalog: models, keyPlan: undefined });
    expect(built.params.lyrics).toBe('[Verse]\nmorning light');
    expect(built).toEqual(await panelSends(data, new QueryClient()));
  });
});

// Music and sound effects make 1, 2 or 4 results a run, as pictures and videos do;
// speech and voice cloning make one (inner#2037, A13).
describe('AudioGeneratePanelContainer — how many results a run makes', () => {
  it('shows the count pill after the settings on a sound-effect model, and writes the pick to the node', async () => {
    await openPanel({ mode: 'sfx', model: 'sonilo-sfx-v1' });
    const pill = screen.getByTestId('generate-output-count');
    expect(pill).toHaveTextContent(/^1$/);
    fireEvent.click(pill);
    fireEvent.click(await screen.findByTestId('generate-output-count-4'));
    expect(nodeDataMap(getDoc(docName.canvasSpace('p', 's')), 'target')?.get('outputCount')).toBe(4);
  });

  it('shows no count pill on a speech model, whatever the node holds', async () => {
    await openPanel({ model: 'elevenlabs-v3', outputCount: 4 });
    expect(screen.queryByTestId('generate-output-count')).toBeNull();
  });

  it('prices a sound effect asking for 2 at twice one', async () => {
    await openPanel({ mode: 'sfx', model: 'sonilo-sfx-v1', outputCount: 2, paramsByModel: { 'sonilo-sfx-v1': { duration: 30 } } });
    await waitFor(() => expect(screen.getByTestId('generate-audio-rate')).toHaveTextContent('12'));
  });

  it('sends the node count as output_count on a sound-effect run', async () => {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({} as never);
    await openPanel({ mode: 'sfx', model: 'sonilo-sfx-v1', outputCount: 2 });
    typePrompt('Rain on a tin roof.');
    fireEvent.click(screen.getByTestId('generate-audio-execute'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    const body = create.mock.calls[0]![0] as Record<string, unknown>;
    expect(body).toMatchObject({ task_type: 'audio', output_count: 2 });
    expect((body.params as Record<string, unknown>).output_count).toBeUndefined();
  });

  it('sends no count above 1 on a speech run from a node holding 4', async () => {
    const create = vi.spyOn(canvasApi, 'createTask').mockResolvedValue({} as never);
    await openPanel({ model: 'elevenlabs-v3', outputCount: 4, paramsByModel: { 'elevenlabs-v3': { voice_id: 'Aria' } } });
    typePrompt('Good evening.');
    fireEvent.click(screen.getByTestId('generate-audio-execute'));
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    expect([undefined, 1]).toContain((create.mock.calls[0]![0] as Record<string, unknown>).output_count);
  });
});
