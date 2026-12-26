// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The branded layout every product email is assembled into, and how a
 * catalog message becomes a piece of it.
 *
 * Every sentence comes from `server.mail.*` in the locale catalogs and is
 * rendered in the recipient's language. Markup comes only from the catalog:
 * `<b>`, `<code>`, `<em>` and `<mailto>` are tags there, and every parameter is escaped
 * before it is inserted into the HTML part, so a name carrying `<b>` or `&`
 * shows as those characters. The slogan, the brand name Breatic and proper
 * names (the social networks, the company) stay English; the product's other
 * names read in the recipient's language (inner#2384).
 *
 * The layout is written once in MJML and compiled to client-safe HTML the
 * first time a mail of its shape is sent; each mail then fills in its pieces.
 * Under the card sits the footer the marketing site also carries: a help line,
 * the social links, the about / terms / privacy pages in the recipient's
 * language, the automated-message notice and the copyright.
 */

import mjml2html from "mjml";
import { getMailLayout, runWithLocale, type SendMailOptions } from "@breatic/core";
import { directionOf, isolate, officialSiteLocale, t, tRich } from "@breatic/shared";

const BRAND = "Breatic";
const SLOGAN = "Create Freely. Collaborate Better";
const COMPANY = "Orime, Inc.";
const LEGAL_PAGES = ["about", "terms", "privacy"] as const;

const FONT =
  "-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang SC','Hiragino Sans','Microsoft YaHei','Apple SD Gothic Neo',Helvetica,Arial,sans-serif";
const INK = "#1e1e1e";
const MUTED = "#5f5f5f";
const PAGE = "#f0f0f0";
/** Links under the card, and addresses in it; `nowrap` wraps a link whole. */
const LINK_STYLE = `color:${MUTED};text-decoration:underline;white-space:nowrap;`;
/**
 * Languages that separate words with spaces but whose words a browser breaks
 * between any two characters unless `word-break: keep-all` stops it: Korean.
 * Chinese and Japanese are meant to break there, and the words of the other
 * languages stay whole by default.
 */
const WORD_SPACED_LOCALES: ReadonlySet<string> = new Set(["ko"]);
/** The class every text block carries, so a rule can reach them and nothing else. */
const TEXT_CLASS = "mail-text";

/**
 * Escape HTML-significant chars in user-supplied strings (XSS-safe email body).
 * @param s - The raw user-supplied string to escape.
 * @returns The string with `& < > " '` replaced by their HTML entities.
 */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * An instant as a mail states it: to the minute, in UTC and labelled so, since
 * the recipient's time zone is not known where the mail is written.
 * @param at - The instant, ISO 8601.
 * @param locale - The recipient's language.
 * @returns The date and time.
 */
export function utcInstant(at: string, locale: string): string {
  return `${new Date(at).toLocaleString(locale, { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" })} UTC`;
}

/** One catalog message and its placeholders. */
export interface MailMessage {
  /** A `server.mail.*` key. */
  key: string;
  /** Its placeholders; strings are escaped once in HTML, numbers pass through. */
  params?: Record<string, string | number>;
}

/** What one product email says; {@link renderMail} lays it out. */
export interface MailSpec {
  /** Recipient address. */
  to: string;
  /** The subject line, which is also the heading inside the mail. */
  subject: MailMessage;
  /**
   * The sentences of the body paragraph, in order, joined as written: a
   * language that separates sentences with a space carries it in the catalog.
   */
  body: MailMessage[];
  /**
   * A block the mail composes itself, such as a purchase's line items and the
   * wording the buyer agreed to, shown under the body.
   */
  details?: { html: string; text: string };
  /** The button; absent on a notice with nothing to do. */
  action?: { label: MailMessage; href: string };
  /** The gray line under the button; absent when there is nothing to add. */
  note?: MailMessage;
}

/** A laid-out mail: every product mail carries a plain-text part. */
export type RenderedMail = SendMailOptions & { text: string };

/** The pieces of one mail, rendered in its recipient's language. */
interface RenderedPieces {
  subject: string;
  heading: string;
  bodyHtml: string;
  bodyText: string;
  previewText: string;
  actionLabelHtml: string;
  actionLabelText: string;
  noteHtml: string;
  noteText: string;
  helpHtml: string;
  helpText: string;
  legal: { word: string; url: string }[];
  notice: string;
}

/** The placeholders a message reads to pick its words by, which are never shown. */
const SELECTORS: ReadonlySet<string> = new Set(["role"]);

/**
 * A message's placeholders, each name kept in one piece where it or the
 * language runs right to left.
 * @param message - The key and its placeholders.
 * @param locale - The recipient's language.
 * @returns The placeholders.
 */
function placeholders(message: MailMessage, locale: string): Record<string, string | number> {
  return Object.fromEntries(
    Object.entries(message.params ?? {}).map(([name, value]) => [
      name,
      typeof value === "string" && !SELECTORS.has(name) ? isolate(value, locale) : value,
    ]),
  );
}

/**
 * Render a catalog message as HTML in the current locale.
 * @param message - The key and its placeholders.
 * @param locale - The recipient's language.
 * @returns The HTML fragment.
 */
function toHtml(message: MailMessage, locale: string): string {
  const escaped = Object.fromEntries(
    Object.entries(placeholders(message, locale)).map(([name, value]) => [
      name,
      typeof value === "string" ? escapeHtml(value) : value,
    ]),
  );
  return tRich(message.key, escaped, {
    b: (chunks) => `<strong>${chunks.join("")}</strong>`,
    code: (chunks) =>
      `<code style="font-family:ui-monospace,Menlo,monospace;font-size:13px;background:${PAGE};border-radius:4px;padding:2px 6px;">${chunks.join("")}</code>`,
    em: (chunks) => `<em>${chunks.join("")}</em>`,
    mailto: (chunks) => `<a href="mailto:${chunks.join("")}" style="${LINK_STYLE}">${chunks.join("")}</a>`,
  });
}

/**
 * Render a catalog message as plain text in the current locale.
 * @param message - The key and its placeholders.
 * @param locale - The recipient's language.
 * @returns The text, with the catalog's tags dropped and names as typed.
 */
function toText(message: MailMessage, locale: string): string {
  /**
   * Keep a tag's content and drop the tag.
   * @param chunks - The tag's rendered content.
   * @returns The content as plain text.
   */
  const plain = (chunks: string[]): string => chunks.join("");
  return tRich(message.key, placeholders(message, locale), { b: plain, code: plain, em: plain, mailto: plain });
}

/**
 * Render a link in the footer's muted style.
 * @param label - The link's words, already HTML.
 * @param href - Where it goes.
 * @returns The anchor.
 */
function footerLink(label: string, href: string): string {
  return `<a href="${escapeHtml(href)}" style="${LINK_STYLE}">${label}</a>`;
}

/**
 * Join footer links with a spaced middle dot.
 * @param links - The anchors, in order.
 * @returns One row of HTML.
 */
function dotted(links: string[]): string {
  return links.join(`<span style="padding:0 6px;">·</span>`);
}

/**
 * Render every piece of a mail in its recipient's language.
 * @param locale - The recipient's language; also picks the marketing site's pages.
 * @param spec - What the mail says.
 * @returns The rendered pieces.
 */
function renderPieces(locale: string, spec: MailSpec): RenderedPieces {
  const { siteUrl, siteRootLocale, contactEmail } = getMailLayout();
  const pages = officialSiteLocale(locale);
  const site = pages === siteRootLocale ? siteUrl : `${siteUrl}/${pages}`;
  const manualUrl = `${site}/tutorials/`;
  const heading = t(spec.subject.key, placeholders(spec.subject, locale));
  return {
    subject: `${BRAND} - ${heading}`,
    heading,
    bodyHtml: spec.body.map((message) => toHtml(message, locale)).join(""),
    bodyText: spec.body.map((message) => toText(message, locale)).join(""),
    previewText: spec.body[0] ? toText(spec.body[0], locale) : "",
    actionLabelHtml: spec.action ? toHtml(spec.action.label, locale) : "",
    actionLabelText: spec.action ? toText(spec.action.label, locale) : "",
    noteHtml: spec.note ? toHtml(spec.note, locale) : "",
    noteText: spec.note ? toText(spec.note, locale) : "",
    helpHtml: tRich("server.mail.help", { email: escapeHtml(contactEmail) }, {
      manual: (chunks) => footerLink(chunks.join(""), manualUrl),
      contact: (chunks) => footerLink(chunks.join(""), `mailto:${contactEmail}`),
    }),
    helpText: tRich("server.mail.help", { email: contactEmail }, {
      manual: (chunks) => `${chunks.join("")} (${manualUrl})`,
      contact: (chunks) => chunks.join(""),
    }),
    legal: LEGAL_PAGES.map((page) => ({
      word: t(`server.mail.legal.${page}`),
      url: `${site}/${page}/`,
    })),
    notice: t("server.mail.footer"),
  };
}

/**
 * Write the MJML source of the layout, with `%%NAME%%` where each mail's
 * pieces go.
 * @param withAction - Whether the card carries a button.
 * @param keepWords - Whether a word stays whole at a line end.
 * @param dir - The direction the recipient's language runs in.
 * @returns The MJML source.
 */
function layoutSource(withAction: boolean, keepWords: boolean, dir: "ltr" | "rtl"): string {
  const [start, end] = dir === "rtl" ? ["right", "left"] : ["left", "right"];
  const button = withAction
    ? `<mj-button href="%%ACTION_URL%%" align="center" padding="0 0 24px" inner-padding="11px 20px"
         background-color="${INK}" color="#ffffff" border-radius="8px" font-size="14px" font-weight="600" line-height="1">%%ACTION_LABEL%%</mj-button>`
    : "";
  const social = dotted(getMailLayout().social.map(({ label, url }) => footerLink(escapeHtml(label), url)));
  /**
   * One centred footer line.
   * @param content - The line's HTML or placeholder.
   * @param top - Space above it, in pixels.
   * @param lineHeight - A row of links wraps onto 24px lines, so a wrapped
   *   link sits the WCAG 2.5.8 target spacing from the one above it.
   * @returns The MJML text element.
   */
  const footerRow = (content: string, top: number, lineHeight = "1.6"): string =>
    `<mj-text align="center" padding="${top}px 24px 0" font-size="12px" line-height="${lineHeight}" color="${MUTED}">${content}</mj-text>`;
  // word-break is inherited, so on each text block it reaches the lists and
  // paragraphs a mail's own block brings.
  const wordBreak = keepWords
    ? `<mj-style inline="inline">.${TEXT_CLASS} div { word-break: keep-all; overflow-wrap: break-word; }</mj-style>`
    : "";
  return `<mjml lang="%%LANG%%" dir="${dir}">
  <mj-head>
    <mj-attributes>
      <mj-all font-family="${FONT}" />
      <mj-section direction="${dir}" />
      <mj-column direction="${dir}" />
      <mj-text align="${start}" padding="0" color="${INK}" css-class="${TEXT_CLASS}" />
    </mj-attributes>
    <mj-style>body { min-height: 100vh; }</mj-style>
    ${wordBreak}
    <mj-preview>%%PREVIEW%%</mj-preview>
  </mj-head>
  <mj-body background-color="${PAGE}" width="600px">
    <mj-section padding="48px 0 24px">
      <mj-column>
        <mj-text padding="0 24px">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
            <td style="vertical-align:middle;width:28px;"><img src="${escapeHtml(getMailLayout().logoUrl)}" width="28" height="28" alt="${BRAND}" style="display:block;border-radius:6px;"></td>
            <td style="vertical-align:middle;padding-${start}:10px;font-size:17px;font-weight:600;line-height:1;color:${INK};white-space:nowrap;">${BRAND}</td>
            <td align="${end}" style="vertical-align:middle;padding-${start}:16px;font-size:13px;line-height:1.4;color:${MUTED};">${SLOGAN}</td>
          </tr></table>
        </mj-text>
      </mj-column>
    </mj-section>
    <mj-section background-color="#ffffff" border="1px solid rgba(30,30,30,0.12)" border-radius="12px" padding="36px 32px">
      <mj-column>
        <mj-text padding="0 0 16px" font-size="20px" font-weight="600" line-height="1.35">%%HEADING%%</mj-text>
        <mj-text padding="0 0 24px" font-size="15px" line-height="1.6">%%BODY%%%%DETAILS%%</mj-text>
        ${button}
        <mj-text font-size="13px" line-height="1.6" color="${MUTED}">%%NOTE%%</mj-text>
      </mj-column>
    </mj-section>
    <mj-section padding="8px 0 56px">
      <mj-column>
        ${footerRow("%%HELP%%", 24)}
        ${footerRow(social, 12, "24px")}
        ${footerRow("%%LEGAL%%", 12, "24px")}
        ${footerRow("%%NOTICE%%", 16)}
        ${footerRow(`<span dir="ltr">© %%YEAR%% ${COMPANY}</span>`, 4)}
      </mj-column>
    </mj-section>
  </mj-body>
</mjml>`;
}

const compiled = new Map<string, Promise<string>>();

/**
 * Compile the layout once per shape: with or without a button, with or
 * without words kept whole, and in either direction.
 * @param withAction - Whether the card carries a button.
 * @param keepWords - Whether a word stays whole at a line end.
 * @param dir - The direction the recipient's language runs in.
 * @returns The layout's HTML, with `%%NAME%%` placeholders left in it.
 * @throws {Error} When the MJML source does not validate.
 */
function layoutHtml(withAction: boolean, keepWords: boolean, dir: "ltr" | "rtl"): Promise<string> {
  const shape = `${withAction}:${keepWords}:${dir}`;
  let html = compiled.get(shape);
  if (!html) {
    html = mjml2html(layoutSource(withAction, keepWords, dir), { validationLevel: "strict" }).then(
      (result) => result.html,
    );
    compiled.set(shape, html);
  }
  return html;
}

/**
 * Put each mail's pieces into the layout's placeholders.
 * @param layout - The compiled layout.
 * @param values - HTML for each placeholder, already escaped.
 * @returns The finished HTML.
 * @throws {Error} When the layout names a placeholder no value was given for.
 */
function fillLayout(layout: string, values: Record<string, string>): string {
  return layout.replace(/%%([A-Z_]+)%%/g, (_, name: string) => {
    const value = values[name];
    if (value === undefined) throw new Error(`mail layout placeholder ${name} has no value`);
    return value;
  });
}

/**
 * Write the plain-text part: the same pieces, in the same order.
 * @param pieces - The rendered pieces.
 * @param details - The mail's own block, when it has one.
 * @param href - The button's link, when there is one.
 * @param year - The copyright year.
 * @returns The text part.
 */
function plainText(
  pieces: RenderedPieces,
  details: string | undefined,
  href: string | undefined,
  year: number,
): string {
  const links = [...getMailLayout().social.map(({ label, url }) => ({ word: label, url })), ...pieces.legal]
    .map(({ word, url }) => `${word}: ${url}`)
    .join("\n");
  return [
    pieces.heading,
    pieces.bodyText,
    details ?? null,
    href === undefined ? null : `${pieces.actionLabelText}\n${href}`,
    pieces.noteText === "" ? null : pieces.noteText,
    `--\n${pieces.helpText}`,
    links,
    `${pieces.notice}\n© ${year} ${COMPANY}`,
  ]
    .filter((block): block is string => block !== null)
    .join("\n\n");
}

/**
 * Lay out one product email in its recipient's language.
 * @param locale - The recipient's language.
 * @param spec - What the mail says.
 * @returns `SendMailOptions` (to / subject / html / text) for `sendMail`.
 * @throws {Error} When the layout does not compile.
 */
export async function renderMail(locale: string, spec: MailSpec): Promise<RenderedMail> {
  const pieces = runWithLocale(locale, () => renderPieces(locale, spec));
  const href = spec.action?.href;
  const year = new Date().getUTCFullYear();
  const layout = await layoutHtml(href !== undefined, WORD_SPACED_LOCALES.has(locale), directionOf(locale));
  return {
    to: spec.to,
    subject: pieces.subject,
    html: fillLayout(layout, {
      LANG: escapeHtml(locale),
      HEADING: escapeHtml(pieces.heading),
      PREVIEW: escapeHtml(pieces.previewText),
      BODY: pieces.bodyHtml,
      ACTION_URL: escapeHtml(href ?? ""),
      ACTION_LABEL: pieces.actionLabelHtml,
      NOTE: pieces.noteHtml,
      DETAILS: spec.details?.html ?? "",
      HELP: pieces.helpHtml,
      LEGAL: dotted(pieces.legal.map(({ word, url }) => footerLink(escapeHtml(word), url))),
      NOTICE: escapeHtml(pieces.notice),
      YEAR: String(year),
    }),
    text: plainText(pieces, spec.details?.text, href, year),
  };
}
