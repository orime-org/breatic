// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { render, screen, cleanup } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { INTERFACE_LOCALE_CODES, officialSiteLocale, setLocale, t } from '@breatic/shared';
import { bootstrapLocale } from '@web/i18n/locale-bootstrap';
import NotFoundPage from '../NotFoundPage';

bootstrapLocale();
afterEach(() => { cleanup(); setLocale('en'); });
it.each(INTERFACE_LOCALE_CODES)('renders %s with a localized home link', locale => {
  setLocale(locale);
  render(<NotFoundPage />);
  expect(screen.getByText('404')).toBeVisible();
  expect(screen.getByRole('heading')).toHaveTextContent(t('notFound.heading'));
  expect(screen.getByText(t('notFound.body'))).toBeVisible();
  // The home page is the website's, which has pages in fewer languages.
  const site = officialSiteLocale(locale);
  expect(screen.getByRole('link')).toHaveAttribute('href', site === 'en' ? '/' : `/${site}/`);
});
