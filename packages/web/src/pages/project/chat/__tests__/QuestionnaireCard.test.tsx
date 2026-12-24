// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The questionnaire card (inner#1542).
 *
 * One to four numbered questions, each answered by clicking its options or
 * writing on its Other line, and one button that sends every answer at once.
 * A question left alone is skipped; a card with nothing answered says so on
 * the press rather than going nowhere.
 */
import { describe, it, expect, vi, afterEach, type Mock } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { getLocale, setLocale, type AskUserQuestion } from '@breatic/shared';

import { ownDirection } from '@web/test-utils/own-direction';
import { pulledApart } from '@web/test-utils/__tests__/one-piece';

const warning = vi.fn();
vi.mock('@web/lib/toast', () => ({ toast: { warning: (...args: unknown[]) => warning(...args), error: vi.fn() } }));

const { QuestionnaireCard } = await import('@web/pages/project/chat/QuestionnaireCard');
const { TooltipProvider } = await import('@web/components/ui/tooltip');
const { QuestionnaireAnswerContext } = await import('@web/pages/project/chat/questionnaire-answer');
const { expectNoA11yViolations } = await import('@web/test-utils/a11y');

const QUESTIONS: AskUserQuestion[] = [
  { header: 'Ratio', question: 'Which ratio?', multiSelect: false, options: [{ label: '16:9', description: 'Wide' }, { label: '9:16' }] },
  { header: 'Elements', question: 'What should appear?', multiSelect: true, options: [{ label: 'People' }, { label: 'City' }] },
  {
    header: 'Style',
    question: 'Which style?',
    multiSelect: false,
    options: [
      { label: 'Film', media: { kind: 'image', url: 'https://cdn.test/film.png' } },
      { label: 'Sea', media: { kind: 'video', url: 'https://cdn.test/sea.mp4', poster: 'https://cdn.test/sea.jpg' } },
      { label: 'Beat', media: { kind: 'audio', url: 'https://cdn.test/beat.mp3' } },
    ],
  },
];

afterEach(() => {
  cleanup();
  warning.mockClear();
});

/**
 * A card waiting for the user.
 * @param onAnswer - Where the answers go.
 * @returns The card's element.
 */
function waitingCard(onAnswer: Mock<() => Promise<void>> = vi.fn(async () => undefined)): HTMLElement {
  render(
    // A picture's hover preview draws a tooltip once the pointer has rested on it.
    <TooltipProvider>
      <QuestionnaireAnswerContext.Provider value={{ answer: onAnswer, busy: false }}>
        <QuestionnaireCard questionnaire={{ toolCallId: 'ask-1', questions: QUESTIONS, state: 'awaiting' }} />
      </QuestionnaireAnswerContext.Provider>
    </TooltipProvider>,
  );
  return screen.getByTestId('questionnaire-card');
}

/**
 * One question's block on the card.
 * @param n - Which, counting from 1.
 * @returns Its element.
 */
function question(n: number): HTMLElement {
  return screen.getAllByTestId('questionnaire-question')[n - 1]!;
}

describe('a card waiting for the user', () => {
  it('numbers its questions from 1 in front of each label', () => {
    waitingCard();
    expect(screen.getAllByTestId('questionnaire-question-label').map((el) => el.textContent)).toEqual([
      '1. Ratio',
      '2. Elements',
      '3. Style',
    ]);
  });

  it('picks one option on a single-choice question, moves the pick, and lets go of it on a second click', async () => {
    const user = userEvent.setup();
    waitingCard();
    const [wide, tall] = within(question(1)).getAllByRole('radio');
    await user.click(wide!);
    expect(wide).toHaveAttribute('data-state', 'checked');
    await user.click(tall!);
    expect(wide).toHaveAttribute('data-state', 'unchecked');
    expect(tall).toHaveAttribute('data-state', 'checked');
    await user.click(tall!);
    expect(tall).toHaveAttribute('data-state', 'unchecked');
  });

  it('keeps a single-choice question to one answer: writing on Other clears the pick, and a pick clears Other', async () => {
    const user = userEvent.setup();
    waitingCard();
    const [wide] = within(question(1)).getAllByRole('radio');
    const other = within(question(1)).getByRole('textbox');
    await user.click(wide!);
    await user.type(other, '4:3');
    expect(wide).toHaveAttribute('data-state', 'unchecked');
    await user.click(wide!);
    expect(other).toHaveValue('');
  });

  it('takes several options and words together on a question that takes several', async () => {
    const user = userEvent.setup();
    waitingCard();
    const [people, city] = within(question(2)).getAllByRole('checkbox');
    await user.click(people!);
    await user.click(city!);
    await user.type(within(question(2)).getByRole('textbox'), 'A dog');
    expect(people).toHaveAttribute('data-state', 'checked');
    expect(city).toHaveAttribute('data-state', 'checked');
    expect(within(question(2)).getByRole('textbox')).toHaveValue('A dog');
  });

  it('shows options that carry media as tiles: the picture, the cover of a clip, a sound by its name', async () => {
    waitingCard();
    const tiles = within(question(3)).getAllByTestId('questionnaire-tile');
    expect(tiles.map((t) => t.querySelector('img')?.getAttribute('src') ?? null)).toEqual([
      'https://cdn.test/film.png',
      'https://cdn.test/sea.jpg',
      null,
    ]);
    expect(tiles[2]).toHaveTextContent('Beat');
  });

  it('marks a picked tile with the same check in front of its name a text option has, a click on the picture picking it', async () => {
    const user = userEvent.setup();
    waitingCard();
    const tiles = within(question(3)).getAllByTestId('questionnaire-tile');
    const radios = within(question(3)).getAllByRole('radio');
    expect(radios).toHaveLength(3);
    await user.click(tiles[1]!.querySelector('img')!);
    expect(radios[1]).toHaveAttribute('data-state', 'checked');
    await user.click(tiles[0]!);
    expect(radios[0]).toHaveAttribute('data-state', 'checked');
    expect(radios[1]).toHaveAttribute('data-state', 'unchecked');
    await user.click(radios[0]!);
    expect(radios[0]).toHaveAttribute('data-state', 'unchecked');
  });

  it('marks tiles on a question that takes several with check boxes', async () => {
    const user = userEvent.setup();
    const several: AskUserQuestion = { ...QUESTIONS[2]!, multiSelect: true };
    render(<QuestionnaireCard questionnaire={{ toolCallId: 'ask-1', questions: [several], state: 'awaiting' }} />);
    const tiles = screen.getAllByTestId('questionnaire-tile');
    await user.click(tiles[0]!);
    await user.click(tiles[2]!);
    expect(screen.getAllByRole('checkbox').map((box) => box.getAttribute('data-state'))).toEqual(['checked', 'unchecked', 'checked']);
  });

  // `dir` on the words would put a short Latin label at the far end of a right-to-left row (inner#2466).
  it('keeps an option\'s words beside its control whichever way they read', () => {
    waitingCard();
    const label = screen.getByText('16:9');
    expect(label.parentElement).toHaveClass('items-start');
    for (const words of [label, screen.getByText('Wide')]) expect(words).toHaveClass('max-w-full');
    expect(screen.getByText('Film')).not.toHaveClass('flex-1');
  });

  it('picks a text option from anywhere in its box, not only from its words', async () => {
    const user = userEvent.setup();
    waitingCard();
    const [, tall] = within(question(1)).getAllByTestId('questionnaire-option');
    await user.click(tall!);
    expect(within(question(1)).getAllByRole('radio')[1]).toHaveAttribute('data-state', 'checked');
  });

  it('marks a picked option and a picked tile as picked, the rest not', async () => {
    const user = userEvent.setup();
    waitingCard();
    await user.click(within(question(2)).getAllByTestId('questionnaire-option')[0]!);
    await user.click(within(question(3)).getAllByTestId('questionnaire-tile')[1]!);
    expect(within(question(2)).getAllByTestId('questionnaire-option').map((o) => o.dataset.picked)).toEqual(['true', 'false']);
    expect(within(question(3)).getAllByTestId('questionnaire-tile').map((o) => o.dataset.picked)).toEqual(['false', 'true', 'false']);
  });

  it('asks a question with no options for the user\'s own words, and one with options for anything else', () => {
    render(
      <QuestionnaireAnswerContext.Provider value={{ answer: vi.fn(), busy: false }}>
        <QuestionnaireCard
          questionnaire={{ toolCallId: 'ask-1', questions: [QUESTIONS[0]!, { header: 'Product', question: 'What is it?', multiSelect: false, options: [] }], state: 'awaiting' }}
        />
      </QuestionnaireAnswerContext.Provider>,
    );
    expect(within(question(1)).getByRole('textbox')).toHaveAttribute('placeholder', 'Other…');
    expect(within(question(2)).getByRole('textbox')).toHaveAttribute('placeholder', 'Write your answer…');
  });

  it('says to answer at least one question when nothing is answered, and sends nothing', async () => {
    const user = userEvent.setup();
    const onAnswer = vi.fn(async () => undefined);
    waitingCard(onAnswer);
    const submit = screen.getByTestId('questionnaire-submit');
    expect(submit).toHaveAttribute('aria-disabled', 'true');
    await user.click(submit);
    expect(warning).toHaveBeenCalledTimes(1);
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('sends every answered question at once, leaving the skipped ones out, and waits on the press', async () => {
    const user = userEvent.setup();
    let finish = (): void => undefined;
    const onAnswer = vi.fn(() => new Promise<void>((resolve) => { finish = resolve; }));
    waitingCard(onAnswer);
    await user.click(within(question(1)).getAllByRole('radio')[1]!);
    await user.type(within(question(2)).getByRole('textbox'), '  A dog  ');
    await user.click(screen.getByTestId('questionnaire-submit'));

    expect(onAnswer).toHaveBeenCalledWith('ask-1', [
      { index: 0, selected: ['9:16'] },
      { index: 1, selected: [], other: 'A dog' },
    ]);
    expect(screen.getByTestId('questionnaire-submit')).toHaveAttribute('aria-busy', 'true');
    finish();
  });

  it('waits on a turn the conversation is already running, and sends nothing meanwhile', async () => {
    const user = userEvent.setup();
    const onAnswer = vi.fn(async () => undefined);
    render(
      <QuestionnaireAnswerContext.Provider value={{ answer: onAnswer, busy: true }}>
        <QuestionnaireCard questionnaire={{ toolCallId: 'ask-1', questions: QUESTIONS, state: 'awaiting' }} />
      </QuestionnaireAnswerContext.Provider>,
    );
    await user.click(within(question(1)).getAllByRole('radio')[1]!);
    const submit = screen.getByTestId('questionnaire-submit');
    expect(submit).toHaveAttribute('aria-busy', 'true');
    await user.click(submit);
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it('carries the hint that a reply in the box will do', () => {
    waitingCard();
    expect(screen.getByTestId('questionnaire-hint')).toBeInTheDocument();
  });

  it('has no accessibility violations', async () => {
    waitingCard();
    await expectNoA11yViolations(document.body);
  });
});

describe('model text on the card', () => {
  it('wraps a long word in the question and in an option description', () => {
    const long = `https://example.com/${'a'.repeat(120)}`;
    render(
      <QuestionnaireCard
        questionnaire={{
          toolCallId: 'ask-1',
          questions: [{ header: 'Ref', question: long, multiSelect: false, options: [{ label: 'A', description: `${long}-d` }, { label: 'B' }] }],
          state: 'awaiting',
        }}
      />,
    );
    expect(screen.getByText(long)).toHaveClass('break-words');
    expect(screen.getByText(`${long}-d`)).toHaveClass('break-words');
  });
});

describe('a card already answered', () => {
  it('reads as each question with its answer, a skipped one marked as such', () => {
    render(
      <QuestionnaireCard
        questionnaire={{
          toolCallId: 'ask-1',
          questions: QUESTIONS,
          state: 'answered',
          answers: [
            { index: 0, selected: ['9:16'] },
            { index: 1, selected: ['People', 'City'], other: 'A dog' },
          ],
        }}
      />,
    );
    const rows = screen.getAllByTestId('questionnaire-summary-row');
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringContaining('1. Ratio'),
      expect.stringContaining('2. Elements'),
      expect.stringContaining('3. Style'),
    ]);
    expect(rows[0]).toHaveTextContent('9:16');
    expect(rows[1]).toHaveTextContent('People');
    expect(rows[1]).toHaveTextContent('A dog');
    expect(within(rows[2]!).getByTestId('questionnaire-skipped')).toBeInTheDocument();
    expect(screen.queryByTestId('questionnaire-submit')).toBeNull();
  });

  it('says above the summary that these are the user\'s answers', () => {
    render(
      <QuestionnaireCard questionnaire={{ toolCallId: 'ask-1', questions: QUESTIONS, state: 'answered', answers: [{ index: 0, selected: ['9:16'] }] }} />,
    );
    expect(screen.getByTestId('questionnaire-summary-title')).toHaveTextContent('Your answers');
  });

  it('joins several answers to one question as a list in the user\'s language', () => {
    render(
      <QuestionnaireCard
        questionnaire={{
          toolCallId: 'ask-1',
          questions: QUESTIONS,
          state: 'answered',
          answers: [{ index: 1, selected: ['People', 'City'], other: 'A dog' }],
        }}
      />,
    );
    const joined = new Intl.ListFormat(getLocale(), { type: 'conjunction' }).format(['People', 'City', 'A dog']);

    expect(screen.getByTestId('questionnaire-answer')).toHaveTextContent(joined);
  });

  it('keeps an answer beside its label whichever way it reads (inner#2466)', () => {
    render(<QuestionnaireCard questionnaire={{ toolCallId: 'ask-1', questions: QUESTIONS, state: 'answered', answers: [{ index: 0, selected: ['16:9'], other: '' }] }} />);
    expect(screen.getByTestId('questionnaire-answer')).toHaveClass('justify-self-start', 'max-w-full');
  });

  it('lets a long answer with no spaces wrap inside the card', () => {
    render(
      <QuestionnaireCard
        questionnaire={{
          toolCallId: 'ask-1',
          questions: QUESTIONS,
          state: 'answered',
          answers: [{ index: 0, selected: [], other: `https://example.com/${'a'.repeat(200)}` }],
        }}
      />,
    );

    expect(screen.getByTestId('questionnaire-answer')).toHaveClass('min-w-0', 'break-words');
  });
});

describe('a card the user replied to in the chat', () => {
  it('is one line until opened, then the questions read-only, and closes again', async () => {
    const user = userEvent.setup();
    render(<QuestionnaireCard questionnaire={{ toolCallId: 'ask-1', questions: QUESTIONS, state: 'replied' }} />);
    const toggle = screen.getByTestId('questionnaire-replied-toggle');
    expect(screen.queryByTestId('questionnaire-readonly')).toBeNull();
    await user.click(toggle);
    const list = screen.getByTestId('questionnaire-readonly');
    expect(within(list).getAllByTestId('questionnaire-question-label').map((el) => el.textContent)).toEqual([
      '1. Ratio',
      '2. Elements',
      '3. Style',
    ]);
    expect(within(list).getAllByTestId('questionnaire-readonly-options')[0]).toHaveTextContent('16:9 · 9:16');
    expect(within(list).queryByRole('radio')).toBeNull();
    expect(within(list).queryByRole('textbox')).toBeNull();
    expect(screen.queryByTestId('questionnaire-submit')).toBeNull();
    await user.click(toggle);
    expect(screen.queryByTestId('questionnaire-readonly')).toBeNull();
  });
});

// The Agent answers in the language of the user's message, whatever the interface speaks, so a card's words may run the other way.
describe('the direction of a card\'s words (inner#2466)', () => {
  const ARABIC: AskUserQuestion[] = [
    { header: 'النسبة', question: 'ما النسبة المطلوبة؟', multiSelect: true, options: [{ label: 'عريضة', description: 'للشاشات الكبيرة' }, { label: 'What is Sora 2?', description: 'A model.' }] },
    { header: 'النمط', question: 'أي نمط؟', multiSelect: false, options: [{ label: 'بحر.', media: { kind: 'audio', url: 'https://cdn.test/sea.mp3' } }] },
  ];
  /**
   * Draw a card of these questions.
   * @param state - Where it stands.
   * @param answers - What was given, once answered.
   */
  const draw = (state: 'awaiting' | 'answered' | 'replied', answers?: { index: number; selected: string[]; other?: string }[]): void => {
    render(<QuestionnaireCard questionnaire={{ toolCallId: 'ask-1', questions: ARABIC, state, ...(answers ? { answers } : {}) }} />);
  };

  it.each([
    ['a question\'s label', '1. النسبة'],
    ['a question', 'ما النسبة المطلوبة؟'],
    ['an option', 'عريضة'],
    ['an option\'s description', 'للشاشات الكبيرة'],
    ['an option in the other direction', 'What is Sora 2?'],
    ['a media tile\'s name', 'بحر.'],
  ])('%s follows its own words', (_, words) => {
    draw('awaiting');
    expect(ownDirection(screen.getByTestId('questionnaire-card'), words)).toEqual({ dir: 'auto', from: words });
  });

  it.each(['en', 'ar'])('an answer follows its own words (%s)', (locale) => {
    setLocale(locale);
    draw('answered', [{ index: 0, selected: ['What is Sora 2?'] }, { index: 1, selected: ['بحر.'] }]);
    for (const words of ['What is Sora 2?', 'بحر.']) {
      expect.soft(ownDirection(screen.getByTestId('questionnaire-card'), words)).toEqual({ dir: 'auto', from: words });
    }
  });

  it('several answers stay one line in Arabic, each in one piece', () => {
    setLocale('ar');
    draw('answered', [{ index: 0, selected: ['عريضة', 'What is Sora 2?'], other: '4:3' }]);
    expect(pulledApart(screen.getByTestId('questionnaire-answer'), ['عريضة', 'What is Sora 2?', '4:3'])).toEqual([]);
  });

  it('the options of a question replied to in the chat are one line in Arabic, each in one piece', async () => {
    setLocale('ar');
    draw('replied');
    await userEvent.click(screen.getByTestId('questionnaire-replied-toggle'));
    expect(pulledApart(screen.getAllByTestId('questionnaire-readonly-options')[0]!, ['عريضة', 'What is Sora 2?'])).toEqual([]);
  });
});
