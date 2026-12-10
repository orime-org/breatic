// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A mention of a Project member inside an annotation (inner#2342).
 *
 * Annotations are stored in two body formats. Document and media annotations hold a BlockNote document, where a
 * mention is an inline `{ type: 'mention', props: { userId, name } }`. Canvas stickies and their replies hold markdown,
 * where a mention is the link `[@name](mention:userId)`: any markdown reader shows it as "@name". The write box works
 * in the markdown form for both, and a BlockNote body is converted on the way in and out. `name` is the name when the
 * mention was written; screens show the member's current name and fall back to it once they have left.
 */

/** Matches a user id: the canonical UUID text form. */
/** What a mentioned user's id looks like. */
export const MENTION_USER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const USER_ID = MENTION_USER_ID;

/**
 * Whether a value is a user id.
 * @param value - The value.
 * @returns True for the canonical UUID text form.
 * @throws {never} Never.
 */
export function isUserId(value: string): boolean {
  return USER_ID.test(value);
}

/**
 * One markdown mention: `[@name](mention:id)`, every ASCII punctuation mark in the name escaped. A name holds no
 * unescaped punctuation, so text typed before a mention (an unclosed `[@`, a trailing backslash) never joins its name.
 */
const MENTION_LINK = /\[@((?:\\[!-/:-@[-`{-~]|[^!-/:-@[-`{-~\\])*)\]\(mention:([0-9a-fA-F-]{36})\)/g;

/** A mention as a BlockNote inline. */
export interface MentionInline {
  type: "mention";
  props: { userId: string; name: string };
}

/**
 * The inline a BlockNote body carries for a mention.
 * @param userId - Who is mentioned.
 * @param name - Their name when it was written.
 * @returns The inline.
 * @throws {never} Never.
 */
export function mentionInline(userId: string, name: string): MentionInline {
  return { type: "mention", props: { userId, name } };
}

/**
 * The markdown a sticky carries for a mention.
 * @param userId - Who is mentioned.
 * @param name - Their name when it was written.
 * @returns The link.
 * @throws {never} Never.
 */
export function mentionMarkdown(userId: string, name: string): string {
  // CommonMark lets any ASCII punctuation be escaped, and a name's brackets, stars or backticks would otherwise be
  // read as markdown inside the link text.
  return `[@${name.replace(/[!-/:-@[-`{-~]/g, (c) => `\\${c}`)}](mention:${userId})`;
}

/**
 * Splits markdown text into its plain runs and its mentions, in order.
 * @param text - The text.
 * @returns The parts.
 * @throws {never} Never.
 */
export function mentionParts(text: string): Array<string | MentionInline> {
  const parts: Array<string | MentionInline> = [];
  let last = 0;
  for (const match of text.matchAll(MENTION_LINK)) {
    const [whole, rawName = "", userId = ""] = match;
    if (!USER_ID.test(userId)) continue;
    const at = match.index;
    if (at > last) parts.push(text.slice(last, at));
    parts.push(mentionInline(userId, rawName.replace(/\\(.)/g, "$1")));
    last = at + whole.length;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

/**
 * Whether a value is a mention inline naming a user id.
 * @param run - The value.
 * @returns Whether it is.
 * @throws {never} Never.
 */
function isMentionInline(run: unknown): run is MentionInline {
  if (typeof run !== "object" || run === null) return false;
  const { type, props } = run as { type?: unknown; props?: unknown };
  if (type !== "mention" || typeof props !== "object" || props === null) return false;
  const { userId, name } = props as { userId?: unknown; name?: unknown };
  return typeof userId === "string" && USER_ID.test(userId) && typeof name === "string";
}

/**
 * The inline runs of a BlockNote body, in order; nothing for anything else.
 * @param body - The body.
 * @returns The runs.
 * @throws {never} Never.
 */
function inlineRuns(body: unknown): unknown[] {
  if (!Array.isArray(body)) return [];
  return body.flatMap((block: unknown) => {
    const content = typeof block === "object" && block !== null ? (block as { content?: unknown }).content : undefined;
    return Array.isArray(content) ? content : [];
  });
}

/**
 * Who a body mentions, once each, in the order first mentioned. Reads both body formats.
 * @param body - A markdown string or a BlockNote body.
 * @returns Their user ids.
 * @throws {never} Never.
 */
export function mentionedUserIds(body: unknown): string[] {
  const parts = typeof body === "string" ? mentionParts(body) : inlineRuns(body);
  const ids = parts.filter(isMentionInline).map((run) => run.props.userId);
  return [...new Set(ids)];
}

/**
 * Who the rewritten body mentions that the old one did not.
 * @param before - The body before the rewrite.
 * @param after - The body after it.
 * @returns Their user ids.
 * @throws {never} Never.
 */
export function newlyMentioned(before: unknown, after: unknown): string[] {
  const had = new Set(mentionedUserIds(before));
  return mentionedUserIds(after).filter((id) => !had.has(id));
}

/**
 * Markdown text with each mention read as "@name", for places that show plain words.
 * @param text - The markdown.
 * @returns The text.
 * @throws {never} Never.
 */
export function mentionPlainText(text: string): string {
  return mentionParts(text)
    .map((part) => (typeof part === "string" ? part : `@${part.props.name}`))
    .join("");
}

/**
 * The BlockNote body a write box's text is stored as: one paragraph, its mentions as inlines.
 * @param text - The write box's text.
 * @returns The body.
 * @throws {never} Never.
 */
export function bodyFromMentionText(text: string): unknown {
  const parts = mentionParts(text);
  const content = (parts.length === 0 ? [""] : parts).map((part) =>
    typeof part === "string" ? { type: "text", text: part, styles: {} } : part,
  );
  return [{ type: "paragraph", content }];
}

/**
 * A BlockNote body as the write box's text, its mentions written as markdown, its blocks one per line.
 * @param body - The body.
 * @returns The text.
 * @throws {never} Never.
 */
export function mentionTextFromBody(body: unknown): string {
  if (!Array.isArray(body)) return "";
  return body
    .map((block: unknown) => {
      const content = typeof block === "object" && block !== null ? (block as { content?: unknown }).content : undefined;
      if (typeof content === "string") return content;
      if (!Array.isArray(content)) return "";
      return content
        .map((run: unknown) => {
          if (isMentionInline(run)) return mentionMarkdown(run.props.userId, run.props.name);
          const text = typeof run === "object" && run !== null ? (run as { text?: unknown }).text : undefined;
          return typeof text === "string" ? text : "";
        })
        .join("");
    })
    .join("\n");
}
