// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { render, screen, cleanup } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { INTERFACE_LOCALE_CODES, setLocale, t } from '@breatic/shared';
import { bootstrapLocale } from '@web/i18n/locale-bootstrap';
import NotFoundPage from '../NotFoundPage';

/** The website's home page for each of its 14 languages: English at the root, every other under /<code>/. */
const WEBSITE_HOME: Record<string, string> = {
  en: '/', 'zh-CN': '/zh-CN/', 'zh-TW': '/zh-TW/', ja: '/ja/', ko: '/ko/', es: '/es/', 'pt-BR': '/pt-BR/',
  de: '/de/', fr: '/fr/', ar: '/ar/', ru: '/ru/', uk: '/uk/', tr: '/tr/', th: '/th/',
};

bootstrapLocale();
afterEach(() => { cleanup(); setLocale('en'); });
it.each(INTERFACE_LOCALE_CODES)('renders %s with a localized home link', locale => {
  setLocale(locale);
  render(<NotFoundPage />);
  expect(screen.getByText('404')).toBeVisible();
  expect(screen.getByRole('heading')).toHaveTextContent(t('notFound.heading'));
  expect(screen.getByText(t('notFound.body'))).toBeVisible();
  // A language missing from the website table fails the link assertion.
  expect(screen.getByRole('link')).toHaveAttribute('href', WEBSITE_HOME[locale] ?? 'missing from the website table');
});
