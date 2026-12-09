// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2351 — every PDF read in the browser releases pdf.js's document and
 * the worker thread it started, whether the read succeeds or fails; pdf.js
 * keeps both until its loading task is destroyed.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const destroy = vi.fn(() => Promise.resolve());
let opened: Promise<unknown> = Promise.resolve({});

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {},
  getDocument: () => ({ promise: opened, destroy }),
}));

import { withPdf } from '@web/spaces/canvas/text-extract';

beforeEach(() => destroy.mockClear());

describe('withPdf', () => {
  it('releases the document once it is read', async () => {
    opened = Promise.resolve({ numPages: 0 });

    expect(await withPdf(new ArrayBuffer(1), () => Promise.resolve('read'))).toBe('read');
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('releases it when reading its pages fails', async () => {
    opened = Promise.resolve({ numPages: 1 });

    await expect(withPdf(new ArrayBuffer(1), () => Promise.reject(new Error('bad page')))).rejects.toThrow('bad page');
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('releases it when the file cannot be opened (damaged or with a password)', async () => {
    opened = Promise.reject(new Error('PasswordException'));

    await expect(withPdf(new ArrayBuffer(1), () => Promise.resolve('read'))).rejects.toThrow('PasswordException');
    expect(destroy).toHaveBeenCalledTimes(1);
  });
});
