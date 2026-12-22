// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The Agent role templates (inner#2250 design 5.4, 9) live in their own
 * catalogs, `locales/agent-roles/<locale>.json`, so the entry download does
 * not carry every template's long text in every language; one is fetched when a dialog that
 * shows a role opens, as the template style words are
 * (`spaces/canvas/generate/template-style-messages.ts`). Each catalog is a
 * dynamic import of its own, which keeps it out of the entry closure.
 */
import { captureException } from '@sentry/react';
import * as React from 'react';
import { AGENT_ROLE_TEMPLATE_KEYS, getLocale, type AgentRoleTemplateKey, type InterfaceLocale, type Locale } from '@breatic/shared';

import { useTranslation } from '@web/i18n/use-translation';

/** Each template's text in one interface language. */
export type RoleTemplates = Readonly<Record<AgentRoleTemplateKey, string>>;

/** Downloads one locale's role template catalog. */
type RoleCatalogLoader = () => Promise<{ default: unknown }>;

/** One chunk per locale, named `agent-roles-<locale>` by the Vite config. */
const LOADERS: Partial<Record<Locale, RoleCatalogLoader>> = {
  en: () => import('@locales/agent-roles/en.json'),
  'zh-CN': () => import('@locales/agent-roles/zh-CN.json'),
  'zh-TW': () => import('@locales/agent-roles/zh-TW.json'),
  ja: () => import('@locales/agent-roles/ja.json'),
  ko: () => import('@locales/agent-roles/ko.json'),
  es: () => import('@locales/agent-roles/es.json'),
  'pt-BR': () => import('@locales/agent-roles/pt-BR.json'),
  de: () => import('@locales/agent-roles/de.json'),
  fr: () => import('@locales/agent-roles/fr.json'),
  ar: () => import('@locales/agent-roles/ar.json'),
  ru: () => import('@locales/agent-roles/ru.json'),
  uk: () => import('@locales/agent-roles/uk.json'),
  tr: () => import('@locales/agent-roles/tr.json'),
  th: () => import('@locales/agent-roles/th.json'),
} satisfies Record<InterfaceLocale, RoleCatalogLoader>;

/**
 * The templates a catalog holds, or null when one is missing.
 * @param catalog - The parsed catalog.
 * @returns The templates.
 */
function templatesOf(catalog: unknown): RoleTemplates | null {
  const held = (catalog as { chat?: { agent?: { roleTemplate?: Record<string, unknown> } } }).chat?.agent?.roleTemplate;
  if (held === undefined) return null;
  const out: Partial<Record<AgentRoleTemplateKey, string>> = {};
  for (const key of AGENT_ROLE_TEMPLATE_KEYS) {
    const text = held[key];
    if (typeof text !== 'string') return null;
    out[key] = text;
  }
  return out as RoleTemplates;
}

// A failed download stays failed for the life of the page, as the browser
// keeps it in its module map.
const loaded = new Map<Locale, Promise<RoleTemplates | null>>();

/**
 * One locale's role templates, downloaded once.
 * @param locale - The interface language.
 * @returns The templates, or null when they could not be had.
 */
export function loadRoleTemplates(locale: Locale): Promise<RoleTemplates | null> {
  const known = loaded.get(locale);
  if (known !== undefined) return known;
  const load = LOADERS[locale] ?? LOADERS.en!;
  const pending = load().then(
    (catalog) => templatesOf(catalog.default),
    (error: unknown) => {
      captureException(error, { tags: { error_boundary: 'agent-roles-chunk', locale } });
      return null;
    },
  );
  loaded.set(locale, pending);
  return pending;
}

/**
 * The role templates in the current interface language, fetched on mount and
 * again when the language changes.
 * @returns The templates; undefined while they load, null when they could not be had.
 */
export function useRoleTemplates(): RoleTemplates | null | undefined {
  useTranslation();
  const locale = getLocale();
  const [known, setKnown] = React.useState<Readonly<Partial<Record<Locale, RoleTemplates | null>>>>({});
  React.useEffect(() => {
    let live = true;
    void loadRoleTemplates(locale).then((templates) => {
      if (live) setKnown((prev) => ({ ...prev, [locale]: templates }));
    });
    return () => {
      live = false;
    };
  }, [locale]);
  return known[locale];
}
