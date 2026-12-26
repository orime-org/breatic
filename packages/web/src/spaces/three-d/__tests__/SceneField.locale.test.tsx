// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A field keeps what was typed when it cannot be written, and the interface language may change meanwhile: the draft is
 * read in the language it was written in, never in the one it is seen in (inner#2466).
 */

import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '@breatic/shared';

import { parseDecimal } from '@web/lib/parse-decimal';
import { SceneField, type SceneFieldDraft } from '@web/spaces/three-d/SceneField';

/** The field with a draft kept as the properties panel keeps it. */
interface HarnessProps {
  value: string;
  numeric: boolean;
  kept: SceneFieldDraft | undefined;
  onCommit: (text: string, locale: string) => boolean;
}

/**
 * The field over a draft the test starts with.
 * @param props - The harness's props.
 * @param props.value - The stored value, as the current language writes it.
 * @param props.numeric - Whether it is a number box.
 * @param props.kept - The draft it opens with.
 * @param props.onCommit - Takes the submitted text and its language.
 * @returns The field.
 */
function Harness({ value, numeric, kept, onCommit }: HarnessProps): React.JSX.Element {
  const [draft, setDraft] = React.useState(kept);
  const change = React.useCallback((_key: string, next: SceneFieldDraft | undefined): void => setDraft(next), []);
  return <SceneField label='X' value={value} numeric={numeric} disabled={false} spaceId='scene' draftKey='x' draft={draft} onFieldDraftChange={change} onCommit={onCommit} />;
}

/**
 * Mounts the field with a caller that takes any number of the language it is given.
 * @param props - What the case sets.
 * @returns The caller's spy and the box.
 */
function mount(props: Partial<HarnessProps> = {}): { onCommit: ReturnType<typeof vi.fn<HarnessProps['onCommit']>>; box: HTMLInputElement } {
  const onCommit = vi.fn<HarnessProps['onCommit']>((text, locale) => parseDecimal(text, locale) !== null);
  render(<Harness value='1' numeric kept={undefined} onCommit={onCommit} {...props} />);
  return { onCommit, box: screen.getByRole<HTMLInputElement>('textbox') };
}

/**
 * Enters the box, types when there is something to type, and leaves it.
 * @param box - The box.
 * @param text - What is typed.
 */
async function visit(box: HTMLInputElement, text?: string): Promise<void> {
  fireEvent.focus(box);
  if (text !== undefined) fireEvent.change(box, { target: { value: text } });
  fireEvent.blur(box);
  await act(async () => { await Promise.resolve(); });
}

beforeEach(() => { vi.spyOn(document, 'hasFocus').mockReturnValue(true); });
afterEach(() => vi.restoreAllMocks());

const GERMAN: SceneFieldDraft = { text: '7,5', locale: 'de', failed: true, editing: false };

describe('SceneField across a language change', () => {
  it('shows a kept number as the current language writes it and commits the number it was', async () => {
    const { onCommit, box } = mount({ kept: GERMAN });
    expect(box).toHaveValue('7.5');
    await visit(box);
    expect(onCommit).toHaveBeenCalledOnce();
    expect(parseDecimal(...onCommit.mock.calls[0]!)).toBe(7.5);
  });

  it('commits nothing for a kept draft that is the stored value', async () => {
    const { onCommit, box } = mount({ kept: GERMAN, value: '7.5' });
    await visit(box);
    expect(onCommit).not.toHaveBeenCalled();
    expect(box).toHaveAttribute('aria-invalid', 'false');
  });

  it('never reads a refused text in the next language', async () => {
    const { onCommit, box } = mount();
    await visit(box, '1,920');
    act(() => setLocale('de'));
    expect(box).toHaveValue('1,920');
    // Twice: the first visit refuses it again, and what that keeps is what the second one reads.
    for (const time of ['first', 'second']) {
      await visit(box);
      expect.soft(new Set(onCommit.mock.calls.map((call) => call.join(' in '))), time).toEqual(new Set(['1,920 in en']));
      expect.soft(box, time).toHaveValue('1,920');
      expect.soft(box, time).toHaveAttribute('aria-invalid', 'true');
    }
  });

  it('reads a text edited after the change in the current language', async () => {
    const { onCommit, box } = mount();
    await visit(box, '1,920');
    act(() => setLocale('de'));
    await visit(box, '1,92');
    expect(onCommit).toHaveBeenLastCalledWith('1,92', 'de');
    expect(box).toHaveAttribute('aria-invalid', 'false');
  });

  it('shows a kept name as typed', () => {
    expect(mount({ kept: GERMAN, numeric: false }).box).toHaveValue('7,5');
  });
});
