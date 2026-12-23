// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The appearance section of the properties panel (inner#1693 design 3.1-3.6).
 */

import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';

import { setLocale, t } from '@breatic/shared';

import { TooltipProvider } from '@web/components/ui/tooltip';
import * as sectionModule from '@web/spaces/three-d/SceneLookSection';
import type { SceneFieldDraft } from '@web/spaces/three-d/SceneField';
import { setApart } from '@web/test-utils/own-direction';

const fieldRenders = vi.hoisted(() => new Map<string, number>());
vi.mock('@web/components/ui/input', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/components/ui/input')>();
  const React = await import('react');
  // Counts each box's renders below SceneField, so SceneField's own memo decides whether a box renders.
  const Counted = React.forwardRef<HTMLInputElement, React.ComponentProps<typeof actual.Input>>(function Counted(props, ref) {
    const testId = (props as { 'data-testid'?: string })['data-testid'];
    if (testId) fieldRenders.set(testId, (fieldRenders.get(testId) ?? 0) + 1);
    return React.createElement(actual.Input, { ...props, ref });
  });
  return { ...actual, Input: Counted };
});

const ID = '11111111-1111-4111-8111-111111111111';
const IMAGE = 'https://cdn.example/assets/wood.png';
const PARTS = [
  { key: '0', name: 'Jacket', color: '#ffffff', hasMap: true, unlit: false, line: false, mapRepeat: [3, 4] as [number, number], mapOffset: [0.5, 0] as [number, number], mapRotation: 30 },
  { key: '1', name: null, color: '#5f5f5f', hasMap: false, unlit: false, line: false },
  { key: 'd', name: null, color: '#f4f4f4', hasMap: false, unlit: true, line: false },
];

type Props = {
  objectId: string;
  parts: typeof PARTS | 'loading' | 'failed';
  look: Record<string, Record<string, unknown>>;
  selectedPart: string | null;
  mutable: boolean;
  onSelectPart: (part: string | null) => void;
  onCommand: (command: unknown) => boolean;
  onChoosePicture: (part: string) => void;
  showingPictures?: ReadonlySet<string>;
  uploadPercentOf?: (part: string) => number | null;
  fieldDrafts?: ReadonlyMap<string, SceneFieldDraft>;
  onFieldDraftChange?: (key: string, draft: SceneFieldDraft | undefined) => void;
  gesture?: { begin: () => number; preview: () => boolean; commit: () => void; cancel: () => void; stepKey: () => void };
};

// jsdom clears its focused element before dispatching blur, unlike the browser.
beforeEach(() => { vi.spyOn(document, 'hasFocus').mockReturnValue(true); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); fieldRenders.clear(); });

/**
 * Type a value into a number box and leave it, as the user does.
 * @param testId - The box.
 * @param value - The typed text.
 */
async function enter(testId: string, value: string): Promise<void> {
  const box = screen.getByTestId(testId);
  fireEvent.focus(box);
  fireEvent.change(box, { target: { value } });
  fireEvent.blur(box);
  await act(async () => { await Promise.resolve(); });
}

/**
 * Renders the section.
 * @param props - Overrides.
 * @returns The mocks.
 * @throws {AssertionError} When SceneLookSection is not exported.
 */
function renderSection(props: Partial<Props> = {}): { onCommand: ReturnType<typeof vi.fn>; onSelectPart: ReturnType<typeof vi.fn>; onChoosePicture: ReturnType<typeof vi.fn> } {
  const Section = (sectionModule as Record<string, unknown>).SceneLookSection as React.ComponentType<Props> | undefined;
  expect(Section, 'SceneLookSection must be exported').toBeDefined();
  const Mounted = Section as React.ComponentType<Props>;
  const onCommand = vi.fn(() => true); const onSelectPart = vi.fn(); const onChoosePicture = vi.fn();
  /** Keeps the number boxes' drafts as the properties panel does. */
  function DraftOwner(): React.JSX.Element {
    const [fieldDrafts, setFieldDrafts] = React.useState<ReadonlyMap<string, SceneFieldDraft>>(new Map());
    const onFieldDraftChange = React.useCallback((key: string, draft: SceneFieldDraft | undefined): void => {
      setFieldDrafts((previous) => {
        const next = new Map(previous);
        if (draft) next.set(key, draft);
        else next.delete(key);
        return next;
      });
    }, []);
    return <Mounted objectId={ID} parts={PARTS} look={{}} selectedPart={null} mutable fieldDrafts={fieldDrafts} onFieldDraftChange={onFieldDraftChange}
      onSelectPart={onSelectPart} onCommand={onCommand} onChoosePicture={onChoosePicture} {...props} />;
  }
  render(<TooltipProvider><DraftOwner /></TooltipProvider>);
  return { onCommand, onSelectPart, onChoosePicture };
}

/** A gesture that would take every press, so a control is disabled only by the section's own rule. */
const OPEN_GESTURE = { begin: () => 1, preview: () => true, commit: () => undefined, cancel: () => undefined, stepKey: () => undefined };

/** Every control of the selected part's settings is unavailable. */
function expectEveryFieldDisabled(): void {
  const fields = screen.getByTestId('scene-look-part-fields');
  const controls = [...fields.querySelectorAll<HTMLElement>('button, input, [role="slider"]')];
  expect(controls.length).toBeGreaterThan(10);
  for (const control of controls) {
    const off = (control as HTMLButtonElement | HTMLInputElement).disabled === true || control.getAttribute('aria-disabled') === 'true'
      || control.hasAttribute('data-disabled');
    expect(off, control.outerHTML.slice(0, 120)).toBe(true);
  }
}

describe('SceneLookSection', () => {
  it('says the parts are loading, and that they cannot be changed when the model failed', () => {
    renderSection({ parts: 'loading' });
    expect(screen.getByTestId('scene-look-loading')).toBeTruthy();
    cleanup();
    renderSection({ parts: 'failed' });
    expect(screen.getByTestId('scene-look-unavailable')).toBeTruthy();
  });

  it('lists one row per part, naming unnamed parts by position and the default part last, with a dot on changed ones', () => {
    renderSection({ look: { 1: { color: '#ff0000' } } });
    const rows = screen.getAllByTestId(/^scene-look-part-/u).map((row) => row.getAttribute('data-testid'));
    expect(rows).toEqual(['scene-look-part-0', 'scene-look-part-1', 'scene-look-part-d']);
    expect(screen.getByTestId('scene-look-part-0').textContent).toContain('Jacket');
    expect(screen.queryByTestId('scene-look-modified-0')).toBeNull();
    expect(screen.getByTestId('scene-look-modified-1')).toBeTruthy();
  });

  it('selects a part by its row and clears it on a second click', () => {
    const { onSelectPart } = renderSection();
    fireEvent.click(screen.getByTestId('scene-look-part-1'));
    expect(onSelectPart).toHaveBeenLastCalledWith('1');
    cleanup();
    const again = renderSection({ selectedPart: '1' });
    fireEvent.click(screen.getByTestId('scene-look-part-1'));
    expect(again.onSelectPart).toHaveBeenLastCalledWith(null);
  });

  it('writes a preset as one look command with its values and leaves colour and picture alone', () => {
    const { onCommand } = renderSection({ selectedPart: '1' });
    fireEvent.click(screen.getByTestId('scene-look-preset-metal'));
    expect(onCommand).toHaveBeenCalledTimes(1);
    expect(onCommand).toHaveBeenCalledWith({ type: 'look', id: ID, part: '1', set: { roughness: 0.15, metalness: 0.5, opacity: 1, transmission: 0 } });
  });

  it('keeps both metal presets half metallic, so a scene lit without an environment shows them grey instead of black', () => {
    const { onCommand } = renderSection({ selectedPart: '1' });
    fireEvent.click(screen.getByTestId('scene-look-preset-brushedMetal'));
    expect(onCommand).toHaveBeenLastCalledWith({ type: 'look', id: ID, part: '1', set: { roughness: 0.45, metalness: 0.5, opacity: 1, transmission: 0 } });
  });

  it('disables finish controls on an unlit part and says why', () => {
    renderSection({ selectedPart: 'd' });
    expect((screen.getByTestId('scene-look-preset-metal') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('scene-look-unlit-note')).toBeTruthy();
  });

  it('offers only colour and opacity on a line or points part and says why', () => {
    const lines = [...PARTS, { key: '2', name: null, color: '#00ff00', hasMap: false, unlit: false, line: true }] as unknown as typeof PARTS;
    const gesture = { begin: () => 1, preview: () => true, commit: vi.fn(), cancel: vi.fn(), stepKey: vi.fn() };
    renderSection({ parts: lines, selectedPart: '2', gesture });
    const off = (testId: string): boolean => screen.getByTestId(testId).hasAttribute('data-disabled');
    for (const testId of ['scene-look-gloss', 'scene-look-metalness', 'scene-look-transmission', 'scene-look-emission-intensity']) expect(off(testId), testId).toBe(true);
    expect(off('scene-look-opacity')).toBe(false);
    expect((screen.getByTestId('scene-look-preset-metal') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('scene-look-choose-image') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByTestId('scene-look-line-note')).toBeTruthy();
  });

  it('disables every control without a note on a locked object or for a Viewer', () => {
    renderSection({ selectedPart: '0', mutable: false, look: { 0: { color: '#ff0000', map: IMAGE } }, showingPictures: new Set([IMAGE]), gesture: OPEN_GESTURE });
    expect(screen.getByTestId('scene-look-remove-image')).toBeTruthy();
    expectEveryFieldDisabled();
    expect((screen.getByTestId('scene-look-reset-all') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByTestId('scene-look-locked-note')).toBeNull();
  });

  it('disables reset all on an object without a look and a part reset on an unchanged part', () => {
    renderSection({ selectedPart: '1' });
    expect((screen.getByTestId('scene-look-reset-all') as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId('scene-look-reset-part') as HTMLButtonElement).disabled).toBe(true);
  });

  it('removes a user picture with its tiling, and turns the model picture off with none', () => {
    const user = renderSection({ selectedPart: '0', look: { 0: { map: IMAGE, mapRepeat: [2, 2] } } });
    fireEvent.click(screen.getByTestId('scene-look-remove-image'));
    expect(user.onCommand).toHaveBeenCalledWith({ type: 'look', id: ID, part: '0', set: { map: null, mapRepeat: null, mapOffset: null, mapRotation: null } });
    cleanup();
    const own = renderSection({ selectedPart: '0' });
    fireEvent.click(screen.getByTestId('scene-look-remove-image'));
    expect(own.onCommand).toHaveBeenCalledWith({ type: 'look', id: ID, part: '0', set: { map: 'none' } });
  });

  it('offers no remove on a part without any picture and asks for a picture instead', () => {
    const { onChoosePicture } = renderSection({ selectedPart: '1' });
    expect(screen.queryByTestId('scene-look-remove-image')).toBeNull();
    fireEvent.click(screen.getByTestId('scene-look-choose-image'));
    expect(onChoosePicture).toHaveBeenCalledWith('1');
  });

  it('resets a part by clearing every field it stores, picture tiling and glow included, in one command', () => {
    const { onCommand } = renderSection({ selectedPart: '0',
      look: { 0: { color: '#112233', map: IMAGE, mapRepeat: [2, 2], emissive: '#ff0000' }, 1: { roughness: 0.3 } } });
    fireEvent.click(screen.getByTestId('scene-look-reset-part'));
    expect(onCommand).toHaveBeenCalledTimes(1);
    expect(onCommand).toHaveBeenCalledWith({ type: 'look', id: ID, part: '0', set: { color: null, map: null, mapRepeat: null, emissive: null } });
  });

  it('resets every part with one null-part command', () => {
    const { onCommand } = renderSection({ look: { 1: { color: '#ff0000' } } });
    fireEvent.click(screen.getByTestId('scene-look-reset-all'));
    expect(onCommand).toHaveBeenCalledWith({ type: 'look', id: ID, part: null, set: {} });
  });

  it('starts the own picture\'s tiling, offset and rotation from the model and keeps the other axis when one box changes', async () => {
    const { onCommand } = renderSection({ selectedPart: '0' });
    expect((screen.getByTestId('scene-look-repeat-0') as HTMLInputElement).value).toBe('3');
    expect((screen.getByTestId('scene-look-repeat-1') as HTMLInputElement).value).toBe('4');
    expect((screen.getByTestId('scene-look-offset-0') as HTMLInputElement).value).toBe('0.5');
    await enter('scene-look-repeat-0', '2');
    expect(onCommand).toHaveBeenCalledWith({ type: 'look', id: ID, part: '0', set: { mapRepeat: [2, 4] } });
  });

  it('changes one axis of a mirrored model picture and takes a mirrored count', async () => {
    const mirrored = [{ ...PARTS[0]!, mapRepeat: [-1, 1] as [number, number], mapOffset: [60, 0] as [number, number] }, ...PARTS.slice(1)] as typeof PARTS;
    const { onCommand } = renderSection({ selectedPart: '0', parts: mirrored });
    expect((screen.getByTestId('scene-look-repeat-0') as HTMLInputElement).value).toBe('-1');
    await enter('scene-look-repeat-1', '2');
    expect(onCommand).toHaveBeenLastCalledWith({ type: 'look', id: ID, part: '0', set: { mapRepeat: [-1, 2] } });
    await enter('scene-look-repeat-0', '-0.001');
    expect((onCommand.mock.lastCall?.[0] as { set: { mapRepeat: number[] } }).set.mapRepeat[0]).toBe(-0.001);
    await enter('scene-look-offset-1', '80');
    expect(onCommand).toHaveBeenLastCalledWith({ type: 'look', id: ID, part: '0', set: { mapOffset: [60, 80] } });
  });

  it.each([
    ['a count nearer 0 than the smallest', 'scene-look-repeat-0', '-0.00001'],
    ['a count past the largest', 'scene-look-repeat-0', '20000'],
    ['a count of 0', 'scene-look-repeat-1', '0'],
    ['an offset past 100', 'scene-look-offset-0', '101'],
    ['text that is not a number', 'scene-look-offset-1', 'abc'],
  ])('keeps %s in its box and says it was not applied', async (_name, testId, value) => {
    const { onCommand } = renderSection({ selectedPart: '0' });
    await enter(testId, value);
    expect(onCommand).not.toHaveBeenCalled();
    expect((screen.getByTestId(testId) as HTMLInputElement).value).toBe(value);
    expect(screen.getByText(t('spaces.threeD.valueFailed'))).toBeTruthy();
  });

  it('takes a decimal comma for the tiling and the offset in German (inner#2466)', async () => {
    setLocale('de');
    const { onCommand } = renderSection({ selectedPart: '0' });
    await enter('scene-look-repeat-0', '2,5');
    expect(onCommand).toHaveBeenLastCalledWith({ type: 'look', id: ID, part: '0', set: { mapRepeat: [2.5, 4] } });
    await enter('scene-look-offset-1', '-0,25');
    expect(onCommand).toHaveBeenLastCalledWith({ type: 'look', id: ID, part: '0', set: { mapOffset: [0.5, -0.25] } });
    expect(screen.queryByText(t('spaces.threeD.valueFailed'))).toBeNull();
  });

  it('writes no count refused in English when the box is only visited in German (inner#2466)', async () => {
    const { onCommand } = renderSection({ selectedPart: '0' });
    await enter('scene-look-repeat-0', '1,920');
    act(() => setLocale('de'));
    const box = screen.getByTestId('scene-look-repeat-0');
    fireEvent.focus(box);
    fireEvent.keyDown(box, { key: 'Enter' });
    expect(onCommand).not.toHaveBeenCalled();
    expect(box).toHaveValue('1,920');
  });

  it('keeps a typed count in its box and says it was not applied when the Space refuses the write', async () => {
    const { onCommand } = renderSection({ selectedPart: '0' });
    onCommand.mockReturnValue(false);
    await enter('scene-look-repeat-0', '2');
    expect(onCommand).toHaveBeenCalledWith({ type: 'look', id: ID, part: '0', set: { mapRepeat: [2, 4] } });
    expect((screen.getByTestId('scene-look-repeat-0') as HTMLInputElement).value).toBe('2');
    expect(screen.getByText(t('spaces.threeD.valueFailed'))).toBeTruthy();
  });

  it('shows a part whose material number is past the look format as one that cannot be changed', () => {
    const far = [...PARTS, { key: '12000', name: 'Far', color: '#808080', hasMap: false, unlit: false, line: false }] as unknown as typeof PARTS;
    renderSection({ parts: far, selectedPart: '12000', gesture: OPEN_GESTURE });
    expect(screen.getByText(t('spaces.threeD.look.partNotEditable'))).toBeTruthy();
    expectEveryFieldDisabled();
  });

  it('keeps a tiling value being typed when the picture of the part changes under it', () => {
    const Section = sectionModule.SceneLookSection as unknown as React.ComponentType<Props>;
    let showLook: (look: Props['look']) => void = () => undefined;
    /** The section over a look the test changes, keeping drafts as the properties panel does. */
    function Harness(): React.JSX.Element {
      const [look, setLook] = React.useState<Props['look']>({});
      showLook = setLook;
      const [fieldDrafts, setFieldDrafts] = React.useState<ReadonlyMap<string, SceneFieldDraft>>(new Map());
      const onFieldDraftChange = React.useCallback((key: string, draft: SceneFieldDraft | undefined): void => {
        setFieldDrafts((previous) => { const next = new Map(previous); if (draft) next.set(key, draft); else next.delete(key); return next; });
      }, []);
      return <Section objectId={ID} parts={PARTS} look={look} selectedPart='0' mutable fieldDrafts={fieldDrafts} onFieldDraftChange={onFieldDraftChange}
        onSelectPart={vi.fn()} onCommand={vi.fn(() => true)} onChoosePicture={vi.fn()} showingPictures={new Set([IMAGE])} />;
    }
    render(<TooltipProvider><Harness /></TooltipProvider>);
    const box = screen.getByTestId('scene-look-repeat-0') as HTMLInputElement;
    fireEvent.focus(box);
    fireEvent.change(box, { target: { value: '5' } });
    // A collaborator puts a picture on the part while the value is being typed.
    act(() => { showLook({ 0: { map: IMAGE } }); });
    expect(screen.getByTestId('scene-look-repeat-0')).toBe(box);
    expect(box.value).toBe('5');
  });

  it('leaves the tiling and offset boxes alone when only the upload percent of the section changes', () => {
    const Section = sectionModule.SceneLookSection as unknown as React.ComponentType<Props>;
    const onCommand = vi.fn(() => true);
    const stable = { objectId: ID, parts: PARTS, look: {}, selectedPart: '0', mutable: true, fieldDrafts: new Map(), onFieldDraftChange: vi.fn(),
      onSelectPart: vi.fn(), onCommand, onChoosePicture: vi.fn() };
    const view = render(<TooltipProvider><Section {...stable} uploadPercentOf={() => null} /></TooltipProvider>);
    const before = fieldRenders.get('scene-look-repeat-0');
    expect(before).toBeGreaterThan(0);
    expect(fieldRenders.get('scene-look-offset-1')).toBeGreaterThan(0);
    view.rerender(<TooltipProvider><Section {...stable} uploadPercentOf={() => null} /></TooltipProvider>);
    expect(fieldRenders.get('scene-look-repeat-0')).toBe(before);
  });

  it('shows a stored user picture\'s part at white only while the scene shows the picture, and in the model colour otherwise', () => {
    const swatch = (): HTMLElement => screen.getByTestId('scene-look-part-1').querySelector('span') as HTMLElement;
    renderSection({ look: { 1: { map: IMAGE } }, showingPictures: new Set() });
    expect(swatch().style.backgroundColor).toBe('rgb(95, 95, 95)');
    cleanup();
    renderSection({ look: { 1: { map: IMAGE } }, showingPictures: new Set([IMAGE]) });
    expect(swatch().style.backgroundColor).toBe('rgb(255, 255, 255)');
  });

  it('shows the model\'s own picture on the part row and in the picture field until it is replaced or turned off', () => {
    const own = [{ ...PARTS[0]!, thumbnail: 'data:image/png;base64,own' }, ...PARTS.slice(1)] as typeof PARTS;
    renderSection({ selectedPart: '0', parts: own });
    const swatch = screen.getByTestId('scene-look-part-0').querySelector('span') as HTMLElement;
    expect(swatch.style.backgroundImage).toContain('data:image/png;base64,own');
    expect(screen.getByTestId('scene-look-part-fields').querySelector('img')?.getAttribute('src')).toBe('data:image/png;base64,own');
    cleanup();
    renderSection({ selectedPart: '0', parts: own, look: { 0: { map: 'none' } } });
    expect((screen.getByTestId('scene-look-part-0').querySelector('span') as HTMLElement).style.backgroundImage).toBe('');
    expect(screen.getByTestId('scene-look-part-fields').querySelector('img')).toBeNull();
  });

  it('shows a stored user picture on the part row only while the scene shows it, and the part\'s own picture otherwise', () => {
    const own = [{ ...PARTS[0]!, thumbnail: 'data:image/png;base64,own' }, ...PARTS.slice(1)] as typeof PARTS;
    const swatch = (): HTMLElement => screen.getByTestId('scene-look-part-0').querySelector('span') as HTMLElement;
    renderSection({ parts: own, look: { 0: { map: IMAGE } }, showingPictures: new Set() });
    expect(swatch().style.backgroundImage).toContain('data:image/png;base64,own');
    cleanup();
    renderSection({ parts: own, look: { 0: { map: IMAGE } }, showingPictures: new Set([IMAGE]) });
    // A part stores its picture's address and shows it as it is (inner#2171).
    expect(swatch().style.backgroundImage).toContain(IMAGE);
  });

  it('starts a user picture\'s tiling at one', () => {
    renderSection({ selectedPart: '0', look: { 0: { map: IMAGE } } });
    expect((screen.getByTestId('scene-look-repeat-0') as HTMLInputElement).value).toBe('1');
    expect((screen.getByTestId('scene-look-offset-0') as HTMLInputElement).value).toBe('0');
  });

  it('shows each slider value with two decimals and the glow intensity on its own row', () => {
    renderSection({ selectedPart: '1', gesture: OPEN_GESTURE, parts: [PARTS[0]!, { ...PARTS[1]!, metalness: 1, roughness: 0.15, emissiveIntensity: 2 }, PARTS[2]!] as typeof PARTS });
    const value = (testId: string): string | null | undefined => screen.getByTestId(testId).parentElement?.lastElementChild?.textContent;
    expect(value('scene-look-gloss')).toBe('0.85');
    expect(value('scene-look-metalness')).toBe('1.00');
    expect(value('scene-look-transmission')).toBe('0.00');
    expect(value('scene-look-emission-intensity')).toBe('2.00');
    expect(screen.getByText(t('spaces.threeD.look.emissionIntensity'))).toBeTruthy();
  });

  it('writes the slider values and opens the tiling boxes as German does (inner#2466)', () => {
    setLocale('de');
    const parts = [{ ...PARTS[0]!, metalness: 1, roughness: 0.15, mapRepeat: [2.34567, 4] }, ...PARTS.slice(1)] as unknown as typeof PARTS;
    renderSection({ selectedPart: '0', gesture: OPEN_GESTURE, parts });
    const value = (testId: string): string | null | undefined => screen.getByTestId(testId).parentElement?.lastElementChild?.textContent;
    expect.soft(['scene-look-gloss', 'scene-look-metalness', 'scene-look-transmission', 'scene-look-rotation'].map(value)).toEqual(['0,85', '1,00', '0,00', '30°']);
    // The box holds the count as stored, however fine, so leaving it untouched moves nothing.
    expect.soft(['scene-look-repeat-0', 'scene-look-repeat-1', 'scene-look-offset-0'].map((id) => screen.getByTestId<HTMLInputElement>(id).value)).toEqual(['2,34567', '4', '0,5']);
  });

  it('writes the colour and glow values beside their swatches', () => {
    renderSection({ selectedPart: '1', gesture: OPEN_GESTURE, look: { 1: { color: '#3a7bd5' } } });
    const fields = screen.getByTestId('scene-look-part-fields');
    expect(fields.textContent).toContain('#3A7BD5');
    expect(fields.textContent).toContain('#000000');
  });

  it('shows a waiting upload as a placeholder with its percent and that it is uploading', () => {
    renderSection({ selectedPart: '1', uploadPercentOf: (part) => (part === '1' ? 100 : null) });
    expect(screen.getByTestId('scene-look-uploading').textContent).toBe('100%');
    expect(screen.getByTestId('scene-look-uploading').parentElement?.textContent).toContain(t('spaces.threeD.taskList.running'));
  });

  it.each([['tr', '%40'], ['de', '40 %']])('writes an upload\'s percent as %s writes one, on its row and in its fields (inner#2466)', (locale, text) => {
    setLocale(locale);
    renderSection({ selectedPart: '1', uploadPercentOf: (part) => (part === '1' ? 40 : null) });
    for (const id of ['scene-look-upload-1', 'scene-look-uploading']) expect.soft(screen.getByTestId(id).textContent!.replace(/[\u00a0\u202f]/u, ' '), id).toBe(text);
  });

  it('tints the part row\'s picture with the part\'s colour, as the scene does', () => {
    const own = [{ ...PARTS[0]!, thumbnail: 'data:image/png;base64,own' }, ...PARTS.slice(1)] as typeof PARTS;
    renderSection({ parts: own, look: { 0: { color: '#3a7bd5' } } });
    const swatch = screen.getByTestId('scene-look-part-0').querySelector('span') as HTMLElement;
    expect(swatch.style.backgroundImage).toContain('data:image/png;base64,own');
    expect(swatch.style.backgroundColor).toBe('rgb(58, 123, 213)');
    expect(swatch.style.backgroundBlendMode).toBe('multiply');
  });

  it('shows a running upload on its part row while no part is expanded', () => {
    renderSection({ uploadPercentOf: (part) => (part === '1' ? 40 : null) });
    expect(screen.getByTestId('scene-look-upload-1').textContent).toBe('40%');
    expect(screen.queryByTestId('scene-look-upload-0')).toBeNull();
  });

  it('sets a slider\'s reading apart, minus sign and unit included (inner#2466)', () => {
    renderSection({ selectedPart: '0', look: { 0: { mapRotation: -30 } } });
    expect(setApart(screen.getByTestId('scene-look-rotation').parentElement!)).toEqual(['-30°']);
  });
});
