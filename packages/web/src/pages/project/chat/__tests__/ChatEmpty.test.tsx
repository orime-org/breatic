// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { ChatEmpty } from '@web/pages/project/chat/ChatEmpty';
import { useCurrentUserStore } from '@web/stores';

describe('ChatEmpty', () => {
  beforeEach(() => {
    useCurrentUserStore.getState().clear();
  });

  it('renders a generic greeting when no user is signed in', () => {
    render(<ChatEmpty />);
    expect(screen.getByTestId('chat-empty')).toHaveTextContent('Hi!');
  });

  it('personalizes the greeting with the current user name', () => {
    useCurrentUserStore.getState().setUser({
      id: 'u1',
      name: 'Songxiulei',
      email: 'sx@example.com',
      personalStudio: { name: 'Songxiulei', slug: 'songxiulei', avatarUrl: null },
      membershipTier: 'base',
    });
    render(<ChatEmpty />);
    expect(screen.getByTestId('chat-empty')).toHaveTextContent(
      'Hi, Songxiulei!',
    );
  });

  it('says in one line what the agent can do', () => {
    render(<ChatEmpty />);
    expect(screen.getByTestId('chat-empty')).toHaveTextContent(
      'I can find material, write articles and scripts, build generation flows on the canvas, and edit Documents',
    );
  });

  it('offers the five suggestions in order', () => {
    render(<ChatEmpty />);
    const offered = screen
      .getAllByTestId(/^chat-empty-qa-/)
      .map((button) => [button.dataset.testid, button.textContent]);
    expect(offered).toEqual([
      ['chat-empty-qa-find-reference', 'Find cyberpunk-style reference images'],
      ['chat-empty-qa-write-script', 'Write a script for a three-minute short film'],
      ['chat-empty-qa-build-workflow', 'Build a character turnaround on the canvas'],
      ['chat-empty-qa-annotate-document', 'Suggest edits to my Document'],
      ['chat-empty-qa-write-prompt', 'Write a prompt for an illustration'],
    ]);
  });

  it('lets a long suggestion wrap within the panel', () => {
    render(<ChatEmpty />);
    for (const button of screen.getAllByTestId(/^chat-empty-qa-/)) {
      expect(button.className).toContain('whitespace-normal');
      expect(button.className).not.toMatch(/(^|\s)h-\[/);
    }
  });

  it('does not light up a suggestion on hover while it cannot be pressed', () => {
    render(<ChatEmpty frozen />);
    for (const button of screen.getAllByTestId(/^chat-empty-qa-/)) {
      expect(button.className).toContain('hover-enabled:bg-accent');
      expect(button.className).not.toMatch(/(^|\s)hover:/);
    }
  });

  it('balances the lines of what the agent can do', () => {
    render(<ChatEmpty />);
    const line = screen.getByText(/I can find material/);
    expect(line.className).toContain('text-balance');
  });

  // inner#1737 test spec LB-09: the page declares the language, so the line
  // carries no language of its own and still breaks between phrases.
  it('LB-09 breaks the capability line between phrases in the page language', () => {
    render(<ChatEmpty />);
    const line = screen.getByText(/I can find material/);
    expect(line).not.toHaveAttribute('lang');
    expect(line.className).toContain('[word-break:auto-phrase]');
    expect(line.className).toContain('text-balance');
  });

  it('clicking a quick action fires onQuickAction with the label', async () => {
    const user = userEvent.setup();
    const onQuickAction = vi.fn();
    render(<ChatEmpty onQuickAction={onQuickAction} />);
    await user.click(screen.getByTestId('chat-empty-qa-find-reference'));
    expect(onQuickAction).toHaveBeenCalledWith(
      'Find cyberpunk-style reference images',
    );
  });
});

describe('the quick actions while the panel is on its way elsewhere', () => {
  beforeEach(() => {
    useCurrentUserStore.getState().clear();
  });

  it('do nothing, because the composer they write into is frozen', async () => {
    // Besides typing, these are the only way words get into the composer. The
    // composer is held still during a switch, so a click here would put its
    // sentence into the conversation being left, which vanishes when the new
    // one lands.
    const picked = vi.fn();
    render(<ChatEmpty onQuickAction={picked} frozen />);

    await userEvent.click(screen.getByTestId('chat-empty-qa-find-reference'));

    expect(picked).not.toHaveBeenCalled();
  });

  it('work as usual when it is not', async () => {
    const picked = vi.fn();
    render(<ChatEmpty onQuickAction={picked} />);

    await userEvent.click(screen.getByTestId('chat-empty-qa-find-reference'));

    expect(picked).toHaveBeenCalledTimes(1);
  });
});

describe('the empty page of each role (inner#2323)', () => {
  beforeEach(() => {
    useCurrentUserStore.getState().clear();
  });

  it('shows the general line and suggestions for a General Agent, as for one with no role', () => {
    render(<ChatEmpty template='general' />);
    expect(screen.getByTestId('chat-empty')).toHaveTextContent('I can find material');
    expect(screen.getAllByTestId(/^chat-empty-qa-/)).toHaveLength(5);
  });

  it.each([
    [
      'screenwriter',
      'I write the story: structure, characters, dialogue and script format',
      ['Turn this idea into a three-minute short film script', 'Help me sort out this story\'s structure', 'Write a character biography for the lead', 'Make character cards for everyone in the script'],
    ],
    [
      'director',
      'I hold the whole together: style, pacing, performance and what each shot is for',
      ['Set the overall style and pacing for this piece', 'Break the script into scenes and say what each is for', 'How should the actor play this scene', 'Turn the script into shot cards'],
    ],
    [
      'art_director',
      'I set the look: style, palette, places, wardrobe and props',
      ['Give me a few visual directions for this story', 'Make a style sheet: palette, light, materials', 'Make scene cards for the main places', 'Make prop cards for the props in the script'],
    ],
    [
      'storyboard_artist',
      'I break it into shots: shot list, sizes, angles, movement and timing',
      ['Break this script into a shot list', 'Turn the shot list into shot cards', 'Draw the storyboard for scene 1', 'Check whether these shots cut together'],
    ],
    [
      'character',
      'I play a character in your work. Talk the part through with me, ask about my look and the shots I\'m in, or have me make my character card',
      ['Tell me how you read this character', 'Which Space describes your look', 'Make your character card', 'How will you play scene 1'],
    ],
  ] as const)('shows the %s line and its own four suggestions, in order', (role, line, suggestions) => {
    render(<ChatEmpty template={role} />);
    expect(screen.getByTestId('chat-empty')).toHaveTextContent(line);
    expect(screen.getByTestId('chat-empty')).not.toHaveTextContent('I can find material');
    expect(screen.getAllByTestId(/^chat-empty-qa-/).map((b) => b.textContent)).toEqual([...suggestions]);
  });

  it('hands a role\'s suggestion to the composer like any other', async () => {
    const picked = vi.fn();
    render(<ChatEmpty template='character' onQuickAction={picked} />);

    await userEvent.click(screen.getByText('Make your character card'));

    expect(picked).toHaveBeenCalledWith('Make your character card');
  });

  it('keeps the greeting whatever the role', () => {
    render(<ChatEmpty template='director' />);
    expect(screen.getByTestId('chat-empty')).toHaveTextContent('Hi!');
  });
});
