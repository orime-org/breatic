// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** One part of a page whose code cannot be downloaded (inner#2214). */

import * as React from 'react';
import { captureException } from '@sentry/react';
import { render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

vi.mock('@sentry/react', async (original) => ({ ...(await original<typeof import('@sentry/react')>()), captureException: vi.fn() }));

import { lazyPart } from '@web/lib/lazy-part';

/**
 * What stands in the part's place.
 * @param root0 - The part's own props.
 * @param root0.name - A name.
 * @returns The sentence.
 */
function Missing({ name }: { name: string }): React.JSX.Element {
  return <p>{`${name} is missing`}</p>;
}

afterEach(() => vi.mocked(captureException).mockClear());

it('draws the part once its code arrives, and reports nothing', async () => {
  const Part = lazyPart('chart', async () => ({ default: ({ name }: { name: string }) => <p>{`${name} is here`}</p> }), Missing);
  render(<React.Suspense fallback={null}><Part name='Chart' /></React.Suspense>);
  expect(await screen.findByText('Chart is here')).toBeInTheDocument();
  expect(captureException).not.toHaveBeenCalled();
});

it('stands the replacement in the place of a part that cannot be downloaded, and reports which part and why, once', async () => {
  const gone = new TypeError('Failed to fetch dynamically imported module');
  const Part = lazyPart<{ name: string }>('chart', () => Promise.reject(gone), Missing);
  const page = <React.Suspense fallback={null}><Part name='Chart' /><Part name='Second' /><p>the rest of the page</p></React.Suspense>;
  const { rerender } = render(page);
  expect(await screen.findByText('Chart is missing')).toBeInTheDocument();
  expect(screen.getByText('Second is missing')).toBeInTheDocument();
  expect(screen.getByText('the rest of the page')).toBeInTheDocument();
  rerender(page);
  expect(captureException).toHaveBeenCalledExactlyOnceWith(gone, { tags: { error_boundary: 'part-chunk', part: 'chart' } });
});
