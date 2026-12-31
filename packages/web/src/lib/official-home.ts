// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { officialSiteLocale } from '@breatic/shared';

/** Official brand destination for all deployments; the website selects the language. */
export const OFFICIAL_HOME_URL = 'https://breatic.ai/';

/** The Terms of Service, on the official website (#302). */
export const TERMS_URL = new URL('terms/', OFFICIAL_HOME_URL).href;

/** The Privacy Policy, on the official website (#302). */
export const PRIVACY_URL = new URL('privacy/', OFFICIAL_HOME_URL).href;

/** The promoter program terms an applicant agrees to (inner#1868). */
export const PROMOTER_TERMS_URL = new URL('promoter-terms/', OFFICIAL_HOME_URL).href;

/** The user manual, on the official website. */
export const TUTORIALS_URL = new URL('tutorials/', OFFICIAL_HOME_URL).href;

/**
 * Where the desktop client is downloaded, on the official website (inner#2487):
 * null while there is nothing to download, and a browser then greys local
 * Agents out. Once the page is up this is `new URL('download/', OFFICIAL_HOME_URL).href`,
 * and the Agent's product guide and `docs/USAGE*.md` say so with it (inner#2163).
 */
export const DOWNLOAD_URL: string | null = null;

/** The mailbox users write to for help. */
export const SUPPORT_EMAIL = 'support@breatic.ai';

/** Our accounts elsewhere, in the order a list shows them; the official website's footer links the same ones. */
export const SOCIAL_ACCOUNTS = [
  { name: 'Discord', url: 'https://discord.gg/Yeu6A4aejN' },
  { name: 'X', url: 'https://x.com/breatic_ai' },
  { name: 'YouTube', url: 'https://www.youtube.com/@breatic_ai' },
  { name: 'Instagram', url: 'https://www.instagram.com/breatic_ai' },
  { name: 'GitHub', url: 'https://github.com/orime-org/breatic' },
] as const;

/** Joins our Feishu group: the page it opens starts Feishu, or offers its download. */
export const FEISHU_GROUP_URL =
  'https://applink.feishu.cn/client/chat/chatter/add_by_link?link_token=3acs354a-1c69-4665-9b23-4c91a48301e7&qr_code=true';

/**
 * Read a stable release identifier used by the public changelog pages.
 * Prereleases and custom deployment identifiers use the changelog index.
 * @param value - An untrusted manifest field.
 * @returns The stable identifier, or null when no detail page is defined.
 */
export function readReleaseVersion(value: unknown): string | null {
  return typeof value === 'string' && value.length <= 64 && value === value.trim()
    && /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/.test(value) ? value : null;
}

/**
 * Link to curated updates on the official website without leaving a creative page.
 * @param locale - The active product language.
 * @param releaseVersion - A display version from the same manifest as the target hash.
 * @returns An official localized index or a stable-version detail URL.
 */
export function changelogUrl(locale: string, releaseVersion?: unknown): string {
  const language = officialSiteLocale(locale);
  const prefix = language === 'en' ? '' : `${language}/`;
  const version = readReleaseVersion(releaseVersion);
  return new URL(`${prefix}changelog/${version === null ? '' : `v${version}/`}`, OFFICIAL_HOME_URL).href;
}
