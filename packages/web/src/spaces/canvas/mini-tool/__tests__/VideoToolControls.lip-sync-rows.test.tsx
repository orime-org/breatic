// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 the compact lip-sync dialogue row (tools design §2 acceptance item 3: one row per dialogue, the person on the
 * left, its audio on the right, a start time that starts at 0 s and can be changed; canvas design line 98; restore DD lip-sync
 * web row on the two lip-sync cases of `VideoToolControls.test.tsx`) and the remaining lip-sync cases of the `614229d2a6^` `VideoToolControls.test.tsx`, which the first wave's
 * `VideoToolControls.lip-sync.test.tsx` and `.lip-sync-people.test.tsx` did not carry over):
 * - one dialogue row holds its person, its audio slot and its start time, the start time reading 0 for a new row;
 * - a start time that is not a finite non-negative number stays visible, is marked invalid and is not committed, so the
 *   draft never holds a time the schema refuses (`startTime` finite and non-negative, shared lipsync-draft LD rows);
 * - a later identification that failed stops showing the earlier identification's person on the row and keeps the person
 *   choice unavailable, since its people are no longer the current ones.
 */

import * as React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocale, t } from '@breatic/shared';
import type { MiniToolAnalysisRecord, VideoToolDraftById } from '@breatic/shared/mini-tools';

vi.mock('@web/lib/toast', () => ({ toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock('@web/spaces/canvas/mini-tool/FilmStrip', () => ({ FilmStrip: () => null }));

import { VideoToolControls } from '../video/VideoToolControls';

type Draft = VideoToolDraftById['video.lip-sync'];
type Row = Draft['params']['dialogues'][number];
const source = { nodeId: '10000000-0000-4000-8000-000000000001', canonicalURL: 'https://media.example.test/source.mp4', mediaInfo: { width: 960, height: 540, duration: 5, mimeType: 'video/mp4' } };
const ROW = '40000000-0000-4000-8000-000000000001';
const RUN_OLD = '80000000-0000-4000-8000-000000000001'; const RUN_NEW = '80000000-0000-4000-8000-000000000002';
const presentationRef = { source: { toolInputId: 'd'.repeat(64), planSha256: 'f'.repeat(64) } };
const grid = { fps: { numerator: 25, denominator: 1 }, frameCount: 125 };

/**
 * A draft holding these rows.
 * @param rows - The dialogue rows.
 * @returns The draft.
 */
function draftWith(rows: Row[]): Draft {
  return { version: 1, draftId: '20000000-0000-4000-8000-000000000001', revision: '30000000-0000-4000-8000-000000000001', source, inputs: [], presentationRef,
    params: { anchor: { frameIndex: 0 }, dialogues: rows, syncMode: 'cut_off' } };
}

/**
 * A people analysis record.
 * @param analysisRunId - Its run.
 * @param status - Its status.
 * @param acceptedAt - When it was accepted; the later one is current.
 * @returns The record.
 */
function people(analysisRunId: string, status: 'completed' | 'failed', acceptedAt: string): MiniToolAnalysisRecord {
  return {
    analysisRunId, acceptedAt, kind: 'people', status, artifactUnavailable: false,
    error: status === 'failed' ? { code: 'failed', message: 'tool_failed' } : null,
    result: status === 'completed' ? { kind: 'people', analysisRunId, anchor: { frameIndex: 0 }, people: [{ personId: 'person-a', faceBox: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 }, artifactRefs: [] }] } : null,
  } as unknown as MiniToolAnalysisRecord;
}

/**
 * Mounts the lip-sync controls.
 * @param draft - The draft.
 * @param analyses - The draft's people records.
 * @param extra - Props over the defaults.
 * @returns The edit spy.
 */
function mount(draft: Draft, analyses: MiniToolAnalysisRecord[] = [people(RUN_OLD, 'completed', '2026-11-01T00:00:00.000001Z')], extra: object = {}): ReturnType<typeof vi.fn> {
  const onChange = vi.fn();
  const props: object = {
    toolId: 'video.lip-sync', draft, analyses, grid, presentedTime: 0, disabled: false, pickingSlot: null, inputNames: new Map(), onPick: vi.fn(), onAnalyse: vi.fn(),
    analysing: false, onChange, lipSync: { model: { minSeconds: 1, maxSeconds: null }, tracking: { minSeconds: 0.5, maxSeconds: null }, maxPeople: 2, maxDialogues: 8 }, ...extra,
  };
  render(<VideoToolControls {...(props as React.ComponentProps<typeof VideoToolControls>)} />);
  return onChange;
}

const fresh: Row = { dialogueId: ROW, personId: null, analysisRunId: null, audioInputId: null, startTime: 0 };

beforeEach(() => { vi.clearAllMocks(); });

describe('one dialogue row (tools design §2 item 3)', () => {
  it('shows the person, the audio and a zero-second start time on one row', () => {
    mount(draftWith([fresh]));
    const line = screen.getByTestId(`video-dialogue-${ROW}`);
    for (const part of [`video-person-${ROW}`, `video-audio-${ROW}`, `video-start-${ROW}`]) expect(line.contains(screen.getByTestId(part)), part).toBe(true);
    expect(screen.getByTestId(`video-start-${ROW}`)).toHaveValue('0');
  });

  it.each([['zh-CN', '秒'], ['ru', 'с']])('writes the unit %s uses after the start time (inner#2466)', (locale, unit) => {
    setLocale(locale);
    mount(draftWith([fresh]));
    const line = within(screen.getByTestId(`video-dialogue-${ROW}`));
    expect(line.getByText(unit)).toBeInTheDocument();
    expect(line.queryByText('s')).toBeNull();
  });

  it.each(['-1', 'abc', 'Infinity'])('keeps the start time %s visible, marks it invalid and commits nothing', (text) => {
    const onChange = mount(draftWith([fresh]));
    const input = screen.getByTestId(`video-start-${ROW}`);
    fireEvent.change(input, { target: { value: text } });
    expect(input).toHaveValue(text);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('a start past the video\'s end', () => {
  // A 74-frame picture at 24.7 fps ends between two hundredths of a second.
  // Round 7 finding 2: the message names the last start of whole hundredths the field takes, whatever the end.
  it.each([
    ['ends between two hundredths', 2.9959],
    ['ends on a whole hundredth', 3],
  ] as const)('names the last start the field takes when the video %s', (_case, videoEnd) => {
    mount(draftWith([{ ...fresh, startTime: 9 }]), undefined, { videoEnd });
    expect(screen.getByText(t('canvas.miniTool.videoUI.dialogueStartPastEnd', { last: '2.99' }))).toBeInTheDocument();
    const input = screen.getByTestId(`video-start-${ROW}`);
    fireEvent.change(input, { target: { value: '2.99' } });
    expect(input).toHaveAttribute('aria-invalid', 'false');
  });

  it('says the named start is still taken', () => {
    mount(draftWith([{ ...fresh, startTime: 9 }]), undefined, { videoEnd: 3 });
    expect(screen.getByText(/2\.99 s or earlier/)).toBeInTheDocument();
  });
});

describe('an audio slot whose input has no name', () => {
  // Round 7 finding 3: a slot's name comes only from the names the panel gives, never from the stored file.
  it('shows no storage file name', () => {
    const input = { inputId: '60000000-0000-4000-8000-000000000009', url: 'https://media.example.test/audio/1796989292641_storage-key.mp3', mediaInfo: { duration: 2, mimeType: 'audio/mpeg' } };
    const draft = { ...draftWith([{ ...fresh, audioInputId: input.inputId }]), inputs: [input] } as unknown as Draft;
    mount(draft);
    expect(screen.getByTestId(`video-audio-${ROW}`)).not.toHaveTextContent('storage-key');
  });
});

describe('a later identification that failed (canvas design line 98)', () => {
  it('stops showing the earlier identification\'s person and keeps the person choice unavailable', () => {
    const success = people(RUN_OLD, 'completed', '2026-11-01T00:00:00.000001Z');
    const failed = people(RUN_NEW, 'failed', '2026-11-01T00:00:00.000002Z');
    mount(draftWith([{ ...fresh, personId: 'person-a', analysisRunId: RUN_OLD }]), [failed, success]);
    expect(screen.getByTestId(`video-person-${ROW}`)).not.toHaveTextContent('Person 1');
    expect(screen.getByTestId(`video-person-${ROW}`)).toBeDisabled();
  });
});

describe('the person choice shows faces and lines up its names', () => {
  const face = (personId: string): string => `https://media.example.test/${personId}.jpg`;
  const faces = (): MiniToolAnalysisRecord => {
    const record = people(RUN_OLD, 'completed', '2026-11-01T00:00:00.000001Z') as unknown as { result: { people: object[] } };
    record.result.people = ['person-a', 'person-b'].map((personId) => ({ personId, faceBox: { x: 0.1, y: 0.1, width: 0.2, height: 0.2 }, artifactRefs: [{ role: 'thumbnail', canonicalURL: face(personId) }] }));
    return record as unknown as MiniToolAnalysisRecord;
  };

  it('lists every person with their face', async () => {
    mount(draftWith([fresh]), [faces()]);
    await userEvent.click(screen.getByTestId(`video-person-${ROW}`));
    const options = screen.getAllByRole('option');
    expect(options.map((option) => option.querySelector('img')?.getAttribute('src'))).toEqual([face('person-a'), face('person-b')]);
    expect(options.map((option) => option.textContent)).toEqual(['Person 1', 'Person 2']);
  });

  it('shows the chosen person\'s face once on the closed control, the name right beside it', () => {
    mount(draftWith([{ ...fresh, personId: 'person-b', analysisRunId: RUN_OLD }]), [faces()]);
    const trigger = screen.getByTestId(`video-person-${ROW}`);
    expect([...trigger.querySelectorAll('img')].map((img) => img.getAttribute('src'))).toEqual([face('person-b')]);
    const name = within(trigger).getByText('Person 2').closest('.truncate')!;
    expect(name.classList.contains('flex-1')).toBe(true);
    expect(name.classList.contains('text-start')).toBe(true);
  });

  it('draws an unchosen person muted, as the unchosen audio beside it', () => {
    mount(draftWith([fresh]), [faces()]);
    const trigger = screen.getByTestId(`video-person-${ROW}`);
    expect(trigger).toHaveAttribute('data-placeholder');
    expect(trigger.className).toContain('data-[placeholder]:text-muted-foreground');
    expect(trigger.querySelector('svg')!.classList.contains('size-3.5')).toBe(true);
  });
});
