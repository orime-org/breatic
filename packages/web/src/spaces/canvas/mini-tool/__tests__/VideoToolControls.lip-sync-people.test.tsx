// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2047 lip-sync people section (execution design §13.4, §13.6; restore DD web rows 17-22, 72; tools design §2 item 3;
 * demo v15 lip-sync-controls.tsx): the heading icon, one dialogue row per line with its person picker, audio slot and start
 * time, the person cap (over-cap people greyed out with `aria-disabled`, a press toasts the limit), the dialogue cap on
 * Add dialogue, the playback strip's place, hiding people while identifying and after a failed identification, and Add
 * dialogue making the new row the active one.
 *
 * Restored from `614229d2a6^` with E2 changed (§12.3 tracking-failure pattern): a failed identification says the host task
 * row's sentence (`settledNote` of `error.message`) and offers `canvas.task.action.retry`; the old `peopleIdentificationFailed`
 * and `retryPeople` copy is gone. E7 (per-person failure block) is not restored (§13.2).
 */

import * as React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { t } from '@breatic/shared';
import type { MiniToolAnalysisRecord, VideoToolDraftById } from '@breatic/shared/mini-tools';

vi.mock('@web/lib/toast', () => ({ toast: { error: vi.fn(), warning: vi.fn(), success: vi.fn(), info: vi.fn() } }));
vi.mock('@web/spaces/canvas/mini-tool/FilmStrip', () => ({ FilmStrip: () => null }));

import { toast } from '@web/lib/toast';
import { settledNote } from '@web/spaces/canvas/tasks/settled-note';
import { VideoToolControls } from '../video/VideoToolControls';

const source = { nodeId: '10000000-0000-4000-8000-000000000001', canonicalURL: 'https://media.example.test/source.mp4', mediaInfo: { width: 960, height: 540, duration: 5, mimeType: 'video/mp4' } };
const ROW_A = '40000000-0000-4000-8000-000000000001'; const ROW_B = '40000000-0000-4000-8000-000000000002';
const RUN_OLD = '80000000-0000-4000-8000-000000000001'; const RUN_NEW = '80000000-0000-4000-8000-000000000002';
type Row = VideoToolDraftById['video.lip-sync']['params']['dialogues'][number];
const row = (dialogueId: string, personId: string | null = null, runId: string | null = null): Row => ({ dialogueId, personId, analysisRunId: runId, audioInputId: null, startTime: 0 });
const presentationRef = { source: { toolInputId: 'd'.repeat(64), planSha256: 'f'.repeat(64) } };
const draftWith = (rows: Row[]): VideoToolDraftById['video.lip-sync'] => ({
  version: 1, draftId: '20000000-0000-4000-8000-000000000001', revision: '30000000-0000-4000-8000-000000000001', source, inputs: [], presentationRef,
  params: { anchor: { frameIndex: 0 }, dialogues: rows, syncMode: 'cut_off' },
});
const grid = { fps: { numerator: 25, denominator: 1 }, frameCount: 125 };

/**
 * A people analysis record, as the panel reads it.
 * @param analysisRunId - The run.
 * @param status - Its status.
 * @param acceptedAt - When it was accepted, which orders records.
 * @param ids - The person ids found, for a completed one.
 * @returns The record.
 */
function people(analysisRunId: string, status: 'completed' | 'failed' | 'running', acceptedAt: string, ids: readonly string[] = ['person-a', 'person-b']): MiniToolAnalysisRecord {
  return {
    analysisRunId, acceptedAt, kind: 'people', status, artifactUnavailable: false,
    // The worker stores the analysis code and, as `message`, the task row code (§12.3, §13.6 people row).
    error: status === 'failed' ? { code: 'failed', message: 'tool_failed' } : null,
    result: status === 'completed' ? { kind: 'people', analysisRunId, anchor: { frameIndex: 0 }, people: ids.map((personId, index) => ({ personId, faceBox: { x: index * 0.4, y: 0, width: 0.2, height: 0.2 }, artifactRefs: [] })) } : null,
  } as unknown as MiniToolAnalysisRecord;
}

const ui = (key: string, params?: Record<string, string | number>): string => t(`canvas.miniTool.videoUI.${key}`, params);

/**
 * Mounts the lip-sync controls.
 * @param extra - Props overriding the defaults.
 * @returns The callbacks.
 */
function mount(extra: Record<string, unknown> = {}): { onChange: ReturnType<typeof vi.fn>; onActiveDialogue: ReturnType<typeof vi.fn>; onSeek: ReturnType<typeof vi.fn>; onAnalyse: ReturnType<typeof vi.fn> } {
  const onChange = vi.fn(); const onActiveDialogue = vi.fn(); const onSeek = vi.fn(); const onAnalyse = vi.fn();
  const props: object = {
    toolId: 'video.lip-sync', draft: draftWith([row(ROW_A)]), analyses: [people(RUN_OLD, 'completed', '2026-11-01T00:00:00.000001Z')], grid, presentedTime: 0, disabled: false,
    pickingSlot: null, inputNames: new Map(), onPick: vi.fn(), onAnalyse, analysing: false, onChange, onActiveDialogue, onSeek,
    lipSync: { model: { name: 'sync-lipsync-3', minSeconds: 1, maxSeconds: null }, tracking: { minSeconds: 0.5, maxSeconds: null }, maxPeople: 1, maxDialogues: 8 }, ...extra,
  };
  render(<VideoToolControls {...(props as React.ComponentProps<typeof VideoToolControls>)} />);
  return { onChange, onActiveDialogue, onSeek, onAnalyse };
}

const controls = (): HTMLElement => screen.getByTestId('video-lip-sync-controls');

beforeEach(() => { vi.clearAllMocks(); });

describe('lip-sync people section (demo lip-sync-controls.tsx)', () => {
  it('E9 leads the People and dialogue heading with an icon', () => {
    mount();
    const heading = within(controls()).getByText(ui('dialoguePairs'));
    expect(heading.querySelector('svg')).not.toBeNull();
  });

  it('E2 says the host task row sentence for a failed identification and offers Retry, which identifies again', () => {
    const { onAnalyse } = mount({ analyses: [people(RUN_OLD, 'completed', '2026-11-01T00:00:00.000001Z'), people(RUN_NEW, 'failed', '2026-11-02T00:00:00.000001Z')] });
    const sentence = settledNote({ status: 'failed', errorMessage: 'tool_failed', content: null }, t, 'video', undefined);
    expect(sentence).not.toBeNull();
    expect(controls().textContent).toContain(sentence);
    const retry = within(controls()).getByRole('button', { name: t('canvas.task.action.retry') });
    fireEvent.click(retry);
    expect(onAnalyse).toHaveBeenCalledExactlyOnceWith('people');
  });

  it('E2 reads Re-detect after a successful identification and offers no Retry', () => {
    mount();
    expect(screen.getByTestId('video-identify-people')).toHaveTextContent(ui('redetectPeople'));
    expect(within(controls()).queryByRole('button', { name: t('canvas.task.action.retry') })).toBeNull();
  });

  it('shows the empty sentence for an identification that found nobody, which is a success', () => {
    mount({ analyses: [people(RUN_OLD, 'completed', '2026-11-01T00:00:00.000001Z', [])] });
    expect(controls()).toHaveTextContent(ui('peopleEmpty'));
    expect(screen.getByTestId(`video-person-${ROW_A}`)).toBeDisabled();
  });

  it('E3 greys out a person over the cap with the person limit, and a press toasts the limit and keeps the row', async () => {
    const user = userEvent.setup();
    const { onChange } = mount({ draft: draftWith([row(ROW_A, 'person-a', RUN_OLD), row(ROW_B)]) });
    await user.click(screen.getByTestId(`video-person-${ROW_B}`));
    const over = screen.getByRole('option', { name: new RegExp(ui('personNumber', { number: 2 })) });
    expect(over).toHaveAttribute('aria-disabled', 'true');
    expect(over).toHaveTextContent(ui('personCapReached', { count: 1 }));
    expect(screen.getByRole('option', { name: ui('personNumber', { number: 1 }) })).not.toHaveTextContent(ui('personCapReached', { count: 1 }));
    await user.click(over);
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(t('server.mini_tool.lipSyncTooManyPeople', { max: 1 }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('lets one person take several rows, each row its own person, audio and start time', async () => {
    const user = userEvent.setup();
    const { onChange } = mount({ draft: draftWith([row(ROW_A, 'person-a', RUN_OLD), row(ROW_B)]) });
    await user.click(screen.getByTestId(`video-person-${ROW_B}`));
    await user.click(await screen.findByRole('option', { name: ui('personNumber', { number: 1 }) }));
    const next = onChange.mock.calls.at(-1)![0] as VideoToolDraftById['video.lip-sync'];
    expect(next.params.dialogues).toEqual([row(ROW_A, 'person-a', RUN_OLD), row(ROW_B, 'person-a', RUN_OLD)]);
  });

  it.each(['', '-1'])('E4 says "%s" is not a valid start under its row', (text) => {
    mount();
    expect(screen.queryByText(ui('dialogueStartInvalid'))).toBeNull();
    fireEvent.change(screen.getByTestId(`video-start-${ROW_A}`), { target: { value: text } });
    expect(within(screen.getByTestId(`video-dialogue-${ROW_A}`)).getByText(ui('dialogueStartInvalid'))).toBeInTheDocument();
  });

  it('E5 puts the playback strip after the timing hint and before the duration mode row, seeking the source', () => {
    const { onSeek } = mount();
    const strip = screen.getByTestId('video-playback-strip');
    const hint = screen.getByText(ui('dialogueTimingHint'));
    const bottom = screen.getByTestId('video-lipsync-bottom-row');
    expect(hint.compareDocumentPosition(strip) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(strip.compareDocumentPosition(bottom) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const track = screen.getByTestId('video-playback-track');
    vi.spyOn(track, 'getBoundingClientRect').mockReturnValue({ left: 0, top: 0, width: 100, height: 10 } as DOMRect);
    fireEvent.pointerDown(track, { button: 0, clientX: 50 });
    expect(onSeek).toHaveBeenCalledWith(2.5);
  });

  it('E6 keeps the person dropdowns and Add dialogue unavailable after a failed re-detect', () => {
    mount({ analyses: [people(RUN_OLD, 'completed', '2026-11-01T00:00:00.000001Z'), people(RUN_NEW, 'failed', '2026-11-02T00:00:00.000001Z')] });
    expect(screen.getByTestId(`video-person-${ROW_A}`)).toBeDisabled();
    expect(screen.getByRole('button', { name: ui('addDialogue') })).toBeDisabled();
  });

  it('E6 keeps them unavailable while a re-detect is running', () => {
    mount({ analyses: [people(RUN_OLD, 'completed', '2026-11-01T00:00:00.000001Z'), people(RUN_NEW, 'running', '2026-11-02T00:00:00.000001Z')] });
    expect(screen.getByTestId(`video-person-${ROW_A}`)).toBeDisabled();
    expect(screen.getByRole('button', { name: ui('addDialogue') })).toBeDisabled();
  });

  it('E8 makes the added row the active one', () => {
    const { onChange, onActiveDialogue } = mount();
    fireEvent.click(screen.getByRole('button', { name: ui('addDialogue') }));
    const added = (onChange.mock.calls[0]![0] as VideoToolDraftById['video.lip-sync']).params.dialogues[1]!;
    expect(added).toMatchObject({ personId: null, audioInputId: null, startTime: 0 });
    expect(onActiveDialogue).toHaveBeenCalledExactlyOnceWith(added.dialogueId);
  });

  it('greys out Add dialogue at the dialogue cap, and a press toasts the limit and adds no row', () => {
    const { onChange } = mount({ lipSync: { model: { name: 'sync-lipsync-3', minSeconds: 1, maxSeconds: null }, tracking: { minSeconds: 0.5, maxSeconds: null }, maxPeople: 2, maxDialogues: 2 }, draft: draftWith([row(ROW_A), row(ROW_B)]) });
    const add = screen.getByRole('button', { name: ui('addDialogue') });
    expect(add).toHaveAttribute('aria-disabled', 'true');
    expect(add).not.toBeDisabled();
    fireEvent.click(add);
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(t('server.mini_tool.lipSyncTooManyDialogues', { max: 2 }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('removes a row from its own delete button and drops the audio input only that row used', () => {
    const AUDIO = '60000000-0000-4000-8000-000000000001';
    const rows = [{ ...row(ROW_A, 'person-a', RUN_OLD), audioInputId: AUDIO }, row(ROW_B, 'person-a', RUN_OLD)];
    const { onChange } = mount({ draft: { ...draftWith(rows), inputs: [{ inputId: AUDIO, url: 'https://media.example.test/voice.mp3', mediaInfo: { duration: 2, mimeType: 'audio/mpeg' } }] } });
    fireEvent.click(within(screen.getByTestId(`video-dialogue-${ROW_A}`)).getByRole('button', { name: ui('removeDialogue') }));
    const next = onChange.mock.calls.at(-1)![0] as VideoToolDraftById['video.lip-sync'];
    expect(next.params.dialogues.map((item) => item.dialogueId)).toEqual([ROW_B]);
    expect(next.inputs).toEqual([]);
  });
});

// packages/web/AGENTS.md#disabled-controls: a control that exists but whose condition is unmet says why with a toast, as
// Track selection does on the same panel. `onAnalyse` answers whether it sent the request; it sends nothing while the
// player shows no frame yet (the identification anchors on that frame), so Re-detect and Retry say the video is not ready.
describe('a people identification the panel cannot send yet says why (inner#2047)', () => {
  it.each([
    ['Re-detect', (): HTMLElement => screen.getByTestId('video-identify-people'), [people(RUN_OLD, 'completed', '2026-11-01T00:00:00.000001Z')]],
    ['Retry', (): HTMLElement => within(controls()).getByRole('button', { name: t('canvas.task.action.retry') }), [people(RUN_OLD, 'completed', '2026-11-01T00:00:00.000001Z'), people(RUN_NEW, 'failed', '2026-11-02T00:00:00.000001Z')]],
  ] as const)('%s warns that the video is not ready when nothing was sent', (_name, button, analyses) => {
    const { onAnalyse } = mount({ analyses, presentedTime: null });
    onAnalyse.mockReturnValue(false);
    fireEvent.click(button());
    expect(onAnalyse).toHaveBeenCalledExactlyOnceWith('people');
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(ui('preparingVideo'));
  });

  it.each([
    ['Re-detect', (): HTMLElement => screen.getByTestId('video-identify-people'), [people(RUN_OLD, 'completed', '2026-11-01T00:00:00.000001Z')]],
    ['Retry', (): HTMLElement => within(controls()).getByRole('button', { name: t('canvas.task.action.retry') }), [people(RUN_OLD, 'completed', '2026-11-01T00:00:00.000001Z'), people(RUN_NEW, 'failed', '2026-11-02T00:00:00.000001Z')]],
  ] as const)('%s says nothing when the identification was sent', (_name, button, analyses) => {
    const { onAnalyse } = mount({ analyses });
    onAnalyse.mockReturnValue(true);
    fireEvent.click(button());
    expect(onAnalyse).toHaveBeenCalledExactlyOnceWith('people');
    expect(toast.warning).not.toHaveBeenCalled();
  });
});
