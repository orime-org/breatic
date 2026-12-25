// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What an Agent's avatar draws (inner#2250, design 3 and 9).
 *
 * In order: the uploaded picture; else the chosen emoji; else the default
 * avatar on the Agent's stored colour, carrying the first character of its
 * name, or the generic Agent icon while it has no name. A picture being
 * uploaded is covered by a spinner over whatever is shown now.
 */

import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';

import { setLocale } from '@breatic/shared';
import { AgentAvatar } from '@web/features/agent-profile/AgentAvatar';

/** The avatar's root. */
function avatar(): HTMLElement {
  return screen.getByTestId('agent-avatar');
}

describe('AgentAvatar', () => {
  it('draws the uploaded picture before anything else', () => {
    // jsdom never loads an image; this one reports itself loaded at once.
    vi.stubGlobal('Image', class { complete = true; naturalWidth = 1; src = ''; referrerPolicy = ''; crossOrigin = null; addEventListener(): void {} removeEventListener(): void {} });
    render(<AgentAvatar avatar={{ kind: 'image', url: 'https://cdn.example/a.png' }} name='Writer' color='violet' size='lg' />);

    expect(avatar()).toHaveAttribute('data-kind', 'image');
    const img = avatar().querySelector('img');
    expect(img).not.toBeNull();
    expect(img).toHaveAttribute('src', 'https://cdn.example/a.png');
    expect(avatar()).not.toHaveTextContent('W');
    expect(screen.queryByTestId('avatar-bot')).toBeNull();
  });

  it('keeps the Agent\'s own colour and initial on screen while its picture loads or after it fails', () => {
    render(<AgentAvatar avatar={{ kind: 'image', url: 'https://cdn.example/gone.png' }} name='Writer' color='teal' size='lg' />);

    expect(avatar()).toHaveAttribute('data-kind', 'image');
    expect(avatar().querySelector('img')).toBeNull();
    expect(avatar().textContent).toBe('W');
    expect(avatar().querySelector('[style*="--color-palette-teal"]')).not.toBeNull();
  });

  it('upper-cases the initial and draws it bold, as a member avatar does', () => {
    render(<AgentAvatar avatar={{ kind: 'default' }} name='writer' color='violet' size='lg' />);

    expect(avatar().textContent).toBe('W');
    expect(screen.getByText('W').className).toContain('font-bold');
  });

  it.each([
    ['tr', 'istanbul', 'İ'],
    ['tr', 'ısparta', 'I'],
    ['en', 'istanbul', 'I'],
  ])('upper-cases the initial as the interface language %s does: %s', (locale, name, initial) => {
    setLocale(locale);
    render(<AgentAvatar avatar={{ kind: 'default' }} name={name} color='violet' size='lg' />);

    expect(avatar().textContent).toBe(initial);
  });

  it.each([
    ['sm', 'text-2xs'],
    ['lg', 'text-xl'],
    ['xl', 'text-3xl'],
  ] as const)('draws the initial of a %s avatar on the type step %s', (size, step) => {
    render(<AgentAvatar avatar={{ kind: 'default' }} name='Writer' color='violet' size={size} />);

    expect(screen.getByText('W').className.split(' ')).toContain(step);
  });

  it('draws the emoji when there is no picture', () => {
    render(<AgentAvatar avatar={{ kind: 'emoji', emoji: '🎬' }} name='Writer' color='violet' size='lg' />);

    expect(avatar()).toHaveAttribute('data-kind', 'emoji');
    expect(avatar()).toHaveTextContent('🎬');
    expect(avatar().querySelector('img')).toBeNull();
    expect(avatar()).not.toHaveTextContent('W');
  });

  it('draws the first character of the name on the stored colour by default', () => {
    render(<AgentAvatar avatar={{ kind: 'default' }} name='  Writer' color='teal' size='lg' />);

    expect(avatar()).toHaveAttribute('data-kind', 'initial');
    expect(avatar()).toHaveAttribute('data-color', 'teal');
    expect(avatar().textContent).toBe('W');
    expect(screen.queryByTestId('avatar-bot')).toBeNull();
  });

  it('takes a whole character, not half of a surrogate pair', () => {
    render(<AgentAvatar avatar={{ kind: 'default' }} name='𝒜lpha' color='blue' size='lg' />);

    expect(avatar().textContent).toBe('𝒜');
  });

  it('draws the generic Agent icon on the stored colour while the Agent has no name', () => {
    render(<AgentAvatar avatar={{ kind: 'default' }} name={null} color='orange' size='lg' />);

    expect(avatar()).toHaveAttribute('data-kind', 'generic');
    expect(avatar()).toHaveAttribute('data-color', 'orange');
    expect(within(avatar()).getByTestId('avatar-bot')).toBeInTheDocument();
    expect(avatar().textContent).toBe('');
  });

  it('treats a name of only spaces as no name', () => {
    render(<AgentAvatar avatar={{ kind: 'default' }} name='   ' color='pink' size='lg' />);

    expect(avatar()).toHaveAttribute('data-kind', 'generic');
    expect(within(avatar()).getByTestId('avatar-bot')).toBeInTheDocument();
  });

  it('follows a change of colour, so the stored colour is what is drawn', () => {
    const { rerender } = render(<AgentAvatar avatar={{ kind: 'default' }} name='Writer' color='red' size='lg' />);
    expect(avatar()).toHaveAttribute('data-color', 'red');

    rerender(<AgentAvatar avatar={{ kind: 'default' }} name='Writer' color='green' size='lg' />);
    expect(avatar()).toHaveAttribute('data-color', 'green');
  });

  it('covers what it shows with a spinner while a picture uploads, and only then', () => {
    const { rerender } = render(<AgentAvatar avatar={{ kind: 'emoji', emoji: '🎬' }} name='Writer' color='violet' size='lg' />);
    expect(screen.queryByTestId('avatar-uploading')).toBeNull();

    rerender(<AgentAvatar avatar={{ kind: 'emoji', emoji: '🎬' }} name='Writer' color='violet' size='lg' uploading />);

    expect(within(avatar()).getByTestId('avatar-uploading')).toBeInTheDocument();
    // The emoji stays under the spinner (design 10.1).
    expect(avatar()).toHaveTextContent('🎬');
  });

  it('sizes itself with the avatar token it is given', () => {
    render(<AgentAvatar avatar={{ kind: 'default' }} name='Writer' color='violet' size='sm' />);

    // Inline or as an arbitrary-value class; either way it names the token.
    expect(`${avatar().getAttribute('style') ?? ''} ${avatar().className}`).toContain('--avatar-sm');
  });
});
