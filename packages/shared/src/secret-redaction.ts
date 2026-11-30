// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Keeping secrets out of every output (inner#2244).
 *
 * Three layers, as GitHub Actions masks, Django's exception reporter filter
 * and Sentry's server-side scrubbing do between them: values this process
 * knows to be secret are replaced wherever they appear (`registerSecret`);
 * fields whose name says they hold a credential are replaced whatever their
 * value (`redactValue`); and text with a credential's shape (a bearer token,
 * a credential header, the password of a connection string) is replaced by
 * pattern (`redactText`). Third-party errors that copy a query's or a
 * command's arguments into themselves (drizzle-orm `DrizzleQueryError`,
 * postgres.js `PostgresError`, ioredis reply errors) lose those fields, and
 * drizzle's parameter segment is removed by value from every message that
 * repeats it, since a joined message has no boundary a pattern could find.
 */

/** What a secret is replaced with. */
const REDACTED = "[Redacted]";

/** Shorter values are common words, not secrets (GitLab's masked-variable minimum). */
const MIN_SECRET_LENGTH = 8;

/** How many registrations hold each secret; it is forgotten when the last one lets go. */
const holders = new Map<string, number>();

/** Every form of every registered secret, by the value it came from. */
const registered = new Map<string, readonly string[]>();

/** Registered forms, longest first; rebuilt on change. */
let forms: readonly string[] | null = null;

/**
 * Lengths of the fixed-shape tokens registered by the thousand (UUID
 * sessions, 43-character handoff codes, 64-character hex tokens). Made of
 * token characters only, they read the same JSON-escaped and URL-encoded, so
 * they are kept in a set and found in one pass over the text.
 */
const SHAPED_LENGTHS = [64, 43, 36] as const;

/** Registered fixed-shape tokens. */
const shaped = new Set<string>();

/** How many characters of a fixed-shape token are checked before the whole token. */
const HEAD_LENGTH = 8;

/** The first characters of each registered fixed-shape token, with how many tokens start that way. */
const shapedHeads = new Map<string, number>();

/**
 * A run of token characters; runs too short for a fixed-shape token are left
 * as they are. Unbounded counted repeats (`{36,}`) overflow V8's regex stack on
 * runs of millions of characters, so the length is checked after matching.
 */
const TOKEN_RUN = /[A-Za-z0-9_-]+/g;

/**
 * Whether a value is a fixed-shape token.
 * @param value - The value.
 * @returns True for one.
 */
function isShaped(value: string): boolean {
  return (SHAPED_LENGTHS as readonly number[]).includes(value.length) && /^[A-Za-z0-9_-]+$/.test(value);
}

/**
 * Register a secret value so every later redaction replaces it, together with
 * its URL-encoded form and the form it takes inside a JSON string.
 * @param value - The secret.
 */
export function registerSecret(value: string): void {
  if (value.length < MIN_SECRET_LENGTH) return;
  const held = holders.get(value) ?? 0;
  holders.set(value, held + 1);
  if (held > 0) return;
  if (isShaped(value)) {
    shaped.add(value);
    const head = value.slice(0, HEAD_LENGTH);
    shapedHeads.set(head, (shapedHeads.get(head) ?? 0) + 1);
    return;
  }
  const variants = new Set([value, JSON.stringify(value).slice(1, -1)]);
  try {
    variants.add(encodeURIComponent(value));
  } catch {
    // An unpaired surrogate has no URL-encoded form; the value itself is still registered.
  }
  registered.set(value, [...variants]);
  forms = null;
}

/**
 * Let go of one registration of a secret, for a value that is no longer held;
 * the secret is forgotten once no registration holds it.
 * @param value - The secret.
 */
export function unregisterSecret(value: string): void {
  const held = holders.get(value);
  if (held === undefined) return;
  if (held > 1) {
    holders.set(value, held - 1);
    return;
  }
  holders.delete(value);
  if (shaped.delete(value)) {
    const head = value.slice(0, HEAD_LENGTH);
    const left = (shapedHeads.get(head) ?? 1) - 1;
    if (left === 0) shapedHeads.delete(head);
    else shapedHeads.set(head, left);
  }
  if (registered.delete(value)) forms = null;
}

/**
 * Whether a value is registered now.
 * @param value - The value.
 * @returns True while some registration holds it.
 */
export function isRegisteredSecret(value: string): boolean {
  return holders.has(value);
}

/**
 * Forget every registered secret; for tests.
 */
export function clearRegisteredSecrets(): void {
  holders.clear();
  shaped.clear();
  shapedHeads.clear();
  registered.clear();
  forms = null;
}

/** A secret's place in a text: start, and end one past its last character. */
type Span = readonly [number, number];

/**
 * Where the registered secrets are in a text.
 * @param text - The text.
 * @returns The places of every registered form and fixed-shape token.
 */
function registeredSpans(text: string): Span[] {
  forms ??= [...registered.values()].flat().sort((a, b) => b.length - a.length);
  const spans: Span[] = [];
  for (const form of forms) {
    for (let at = text.indexOf(form); at >= 0; at = text.indexOf(form, at + form.length)) spans.push([at, at + form.length]);
  }
  if (shaped.size === 0) return spans;
  const shortest = Math.min(...SHAPED_LENGTHS);
  TOKEN_RUN.lastIndex = 0;
  for (let run = TOKEN_RUN.exec(text); run !== null; run = TOKEN_RUN.exec(text)) {
    const runEnd = run.index + run[0].length;
    for (let at = run.index; at + shortest <= runEnd; ) {
      const length = shapedHeads.has(text.slice(at, at + HEAD_LENGTH))
        ? SHAPED_LENGTHS.find((size) => at + size <= runEnd && shaped.has(text.slice(at, at + size)))
        : undefined;
      if (length === undefined) {
        at += 1;
        continue;
      }
      spans.push([at, at + length]);
      at += length;
    }
  }
  return spans;
}

/**
 * Replace the given places of a text, merging those that overlap or touch,
 * as GitHub Actions' secret masker replaces merged positions and leaves every
 * other character as it was.
 * @param text - The text.
 * @param spans - The places to replace.
 * @returns The text with each merged place replaced.
 */
function replaceSpans(text: string, spans: readonly Span[]): string {
  if (spans.length === 0) return text;
  const sorted = [...spans].sort((a, b) => a[0] - b[0] || b[1] - a[1]);
  let out = "";
  let kept = 0;
  let [start, end] = sorted[0]!;
  for (const [nextStart, nextEnd] of sorted.slice(1)) {
    if (nextStart <= end) {
      end = Math.max(end, nextEnd);
      continue;
    }
    out += text.slice(kept, start) + REDACTED;
    kept = end;
    [start, end] = [nextStart, nextEnd];
  }
  return out + text.slice(kept, start) + REDACTED + text.slice(end);
}

/**
 * Replace every registered secret in a piece of text.
 * @param text - The text.
 * @returns The text with each registered form replaced.
 */
export function redactRegistered(text: string): string {
  return replaceSpans(text, registeredSpans(text));
}

/**
 * Free text is redacted by what is known, never by guessing, as log
 * redaction products do (GitHub Actions masks registered values and fixed
 * formats; Sentry Relay runs only format rules on log and exception
 * messages): registered values, tokens we issue by their prefix, and
 * credentials with a fixed format. Structured fields are redacted by name in
 * `redactValue`.
 */

/** The prefix each kind of token we issue starts with; the redactor replaces any text that carries one. */
export const OWN_TOKEN_PREFIXES = { session: "bsess_", reset: "breset_", share: "bshare_" } as const;

/** Random base64url characters in one of our tokens, before its checksum. */
const OWN_TOKEN_RANDOM_LENGTH = 37;

/** Base64url characters of the checksum that ends one of our tokens. */
const OWN_TOKEN_CHECKSUM_LENGTH = 6;

/** The base64url alphabet, in digit order. */
const BASE64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

/** CRC-32 (IEEE) lookup table. */
const CRC_TABLE = Array.from({ length: 256 }, (_unused, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  return value >>> 0;
});

/**
 * The checksum of a token's prefix and random part: CRC-32 written as six
 * base64url digits, as GitHub and npm end their tokens with a CRC-32, so a
 * token is recognised in any text without looking at what surrounds it.
 * @param text - The prefix and the random part.
 * @returns Six base64url characters.
 */
function ownTokenChecksum(text: string): string {
  let crc = 0xffffffff;
  for (let index = 0; index < text.length; index++) crc = CRC_TABLE[(crc ^ text.charCodeAt(index)) & 0xff]! ^ (crc >>> 8);
  let value = (crc ^ 0xffffffff) >>> 0;
  let digits = "";
  for (let index = 0; index < OWN_TOKEN_CHECKSUM_LENGTH; index++) {
    digits = BASE64URL[value % 64]! + digits;
    value = Math.floor(value / 64);
  }
  return digits;
}

/**
 * One of our tokens: its kind's prefix, 37 random base64url characters and a
 * six-character checksum, 43 characters after the prefix.
 * @param kind - Which kind of token.
 * @param random - 37 random base64url characters.
 * @returns The token.
 * @throws {Error} When the random part is not 37 base64url characters.
 */
export function ownTokenFrom(kind: keyof typeof OWN_TOKEN_PREFIXES, random: string): string {
  if (random.length !== OWN_TOKEN_RANDOM_LENGTH || !/^[A-Za-z0-9_-]+$/.test(random)) {
    throw new Error("a token's random part is 37 base64url characters");
  }
  const head = `${OWN_TOKEN_PREFIXES[kind]}${random}`;
  return head + ownTokenChecksum(head);
}

/** Where a prefix of one of our tokens appears. */
const OWN_TOKEN_PREFIX = new RegExp(Object.values(OWN_TOKEN_PREFIXES).join("|"), "g");

/**
 * Where our tokens whose checksum holds are, wherever they stand.
 * @param text - The text.
 * @returns Their places.
 */
function ownTokenSpans(text: string): Span[] {
  const spans: Span[] = [];
  OWN_TOKEN_PREFIX.lastIndex = 0;
  for (let found = OWN_TOKEN_PREFIX.exec(text); found !== null; found = OWN_TOKEN_PREFIX.exec(text)) {
    const randomStart = found.index + found[0].length;
    const random = text.slice(randomStart, randomStart + OWN_TOKEN_RANDOM_LENGTH);
    const checksumEnd = randomStart + OWN_TOKEN_RANDOM_LENGTH + OWN_TOKEN_CHECKSUM_LENGTH;
    const checksum = text.slice(randomStart + OWN_TOKEN_RANDOM_LENGTH, checksumEnd);
    if (checksum.length === OWN_TOKEN_CHECKSUM_LENGTH && /^[A-Za-z0-9_-]+$/.test(random + checksum)
      && ownTokenChecksum(found[0] + random) === checksum) {
      spans.push([found.index, checksumEnd]);
      OWN_TOKEN_PREFIX.lastIndex = checksumEnd;
    }
  }
  return spans;
}

/** Credentials with a known format, replaced wherever they appear. */
const KNOWN_FORMATS: readonly RegExp[] = [
  // A JSON Web Token: three base64url parts, the first two encoded JSON. It starts only where a run of
  // token characters starts, or a long run would be tried from every position.
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
  // A PEM private key block, with real or escaped line breaks inside.
  /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:(?!-----BEGIN )[\s\S])*?-----END [A-Z ]*PRIVATE KEY-----/g,
  // Vendor keys in their published shapes (Gitleaks rules), with no letter or digit on either side:
  // OpenAI keys carry `T3BlbkFJ`, Anthropic `sk-ant-api03-`/`sk-ant-admin01-` + 93 + `AA`, OpenRouter
  // `sk-or-v1-` + 64 hex, GitHub prefix + 36, fine-grained `github_pat_` + 82, AWS access key ids,
  // Google API keys, Slack bot, user and workspace tokens.
  /(?<![A-Za-z0-9])(?:sk-(?:proj|svcacct|admin)-(?:[A-Za-z0-9_-]{74}|[A-Za-z0-9_-]{58})T3BlbkFJ(?:[A-Za-z0-9_-]{74}|[A-Za-z0-9_-]{58})|sk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}|sk-ant-(?:api03|admin01)-[A-Za-z0-9_-]{93}AA|sk-or-v1-[0-9a-f]{64}|gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{82}|(?:A3T[A-Z0-9]|AKIA|ASIA|ABIA|ACCA)[A-Z2-7]{16}|AIza[A-Za-z0-9_-]{35}|xoxb-[0-9]{10,13}-[0-9]{10,13}[A-Za-z0-9-]{0,255}|xox[pe](?:-[0-9]{10,13}){3}-[A-Za-z0-9-]{28,34}|xox[ar]-(?:[0-9]-)?[A-Za-z0-9]{8,48})(?![A-Za-z0-9])/g,
];

/**
 * `Bearer <token>` with `authorization` at most 30 characters before it on
 * the same line, as Datadog's Bearer Token Scanner gates on that keyword.
 * The token is RFC 6750's b64token, so it ends at a space, quote, comma or
 * semicolon.
 */
const BEARER_TOKEN = /(?<=authorization[^\r\n]{0,30})\b(bearer[ \t]+)([A-Za-z0-9\-._~+/]+=*)/gi;

/** `Basic <base64>`: replaced when the base64 decodes to `user:password` (RFC 7617). */
const BASIC_CREDENTIALS = /\b([Bb][Aa][Ss][Ii][Cc][ \t]+)([A-Za-z0-9+/]+={0,2})(?![A-Za-z0-9+/=])/g;

/**
 * Whether a base64 string decodes to printable `user:password`.
 * @param value - The base64 text.
 * @returns True for Basic credentials.
 */
function isBasicCredentials(value: string): boolean {
  const bare = value.replace(/=+$/, "");
  if (bare.length < 8 || bare.length % 4 === 1) return false;
  let decoded: string;
  try {
    // Senders often leave the padding off; it is put back before decoding.
    decoded = atob(bare + "=".repeat((4 - (bare.length % 4)) % 4));
  } catch {
    // Not base64.
    return false;
  }
  return decoded.includes(":") && /^[\x20-\x7e]+$/.test(decoded);
}

/**
 * The password of `scheme://user:password@host`; the userinfo ends where the
 * authority does, at `/`, `?` or `#` (RFC 3986 section 3.2). The scheme starts only where
 * a run of scheme characters starts, or a long run of them would be tried from
 * every position and the match would take quadratic time.
 */
const URL_PASSWORD = /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/[^\s:@/?#"'\\]*):([^\s@/?#"'\\]+)@/gi;

/**
 * Where the secrets in a text are, by every rule: registered values, our own
 * tokens, credentials with a known format, bearer and basic credentials and
 * connection-string passwords.
 * @param text - The text.
 * @returns The places of the secrets.
 */
function secretSpans(text: string): Span[] {
  const spans = [...registeredSpans(text), ...ownTokenSpans(text)];
  for (const format of KNOWN_FORMATS) for (const match of text.matchAll(format)) spans.push([match.index, match.index + match[0].length]);
  for (const match of text.matchAll(BEARER_TOKEN)) {
    const end = match.index + match[0].length;
    spans.push([end - match[2]!.length, end]);
  }
  for (const match of text.matchAll(BASIC_CREDENTIALS)) {
    if (!isBasicCredentials(match[2]!)) continue;
    const end = match.index + match[0].length;
    spans.push([end - match[2]!.length, end]);
  }
  for (const match of text.matchAll(URL_PASSWORD)) {
    const start = match.index + match[1]!.length + 1;
    spans.push([start, start + match[2]!.length]);
  }
  return spans;
}

/** How many times encoded text is decoded and matched again (a value encoded twice is still found). */
const MAX_DECODE_DEPTH = 2;

/** Characters a backslash escapes in JSON and JavaScript strings, with what each stands for. */
const BACKSLASH_ESCAPES: Readonly<Record<string, string>> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", '"': '"', "'": "'", "\\": "\\", "/": "/" };

/**
 * A text decoded in place, with where each of its characters came from: the
 * character at `i` was decoded from `source[starts[i]]` up to `source[starts[i + 1]]`.
 */
interface DecodedView {
  readonly text: string;
  readonly starts: Uint32Array;
}

/**
 * The range a UTF-8 sequence's second byte must fall in, by its first byte,
 * and how many bytes the sequence has (RFC 3629, WHATWG Encoding).
 * @param lead - The first byte.
 * @returns Length and second-byte range, or undefined for a byte that starts no sequence.
 */
function utf8Lead(lead: number): { size: number; low: number; high: number } | undefined {
  if (lead >= 0xc2 && lead <= 0xdf) return { size: 2, low: 0x80, high: 0xbf };
  if (lead === 0xe0) return { size: 3, low: 0xa0, high: 0xbf };
  if (lead === 0xed) return { size: 3, low: 0x80, high: 0x9f };
  if (lead >= 0xe1 && lead <= 0xef) return { size: 3, low: 0x80, high: 0xbf };
  if (lead === 0xf0) return { size: 4, low: 0x90, high: 0xbf };
  if (lead === 0xf4) return { size: 4, low: 0x80, high: 0x8f };
  if (lead >= 0xf1 && lead <= 0xf3) return { size: 4, low: 0x80, high: 0xbf };
  return undefined;
}

/** Which escapes a decoded reading undoes. */
interface DecodeKinds {
  readonly percent: boolean;
  readonly backslash: boolean;
  readonly plus: boolean;
}

/**
 * Decode the percent escapes and backslash escapes of a text in place, as
 * Gitleaks and TruffleHog decode before matching; `kinds` says which escapes to undo and whether a `+`
 * is a space as in form encoding (URLSearchParams). Every other character is
 * kept as it is.
 * @param source - The text.
 * @param kinds - Which escapes this reading undoes.
 * @returns The decoded text and where each character came from, or undefined when nothing was decoded.
 */
function decodeInPlace(source: string, kinds: DecodeKinds): DecodedView | undefined {
  const units = new Uint16Array(source.length);
  const starts = new Uint32Array(source.length + 1);
  let length = 0;
  let changed = false;
  /**
   * The value of a hexadecimal digit.
   * @param at - Its position.
   * @returns 0 to 15, or -1 for no digit.
   */
  const hexDigit = (at: number): number => {
    const code = source.charCodeAt(at);
    if (code >= 48 && code <= 57) return code - 48;
    if (code >= 65 && code <= 70) return code - 55;
    return code >= 97 && code <= 102 ? code - 87 : -1;
  };
  /**
   * The byte a percent escape stands for.
   * @param at - The position of the `%`.
   * @returns The byte, or -1 when no escape starts there.
   */
  const byteAt = (at: number): number => {
    if (source.charCodeAt(at) !== 37) return -1;
    const high = hexDigit(at + 1);
    const low = hexDigit(at + 2);
    return high < 0 || low < 0 ? -1 : high * 16 + low;
  };
  /**
   * Append decoded characters that came from one source position.
   * @param text - The decoded characters.
   * @param from - Where in the source they start.
   */
  const emit = (text: string, from: number): void => {
    for (let unit = 0; unit < text.length; unit++) {
      units[length] = text.charCodeAt(unit);
      starts[length] = from;
      length += 1;
    }
  };
  for (let at = 0; at < source.length; ) {
    const code = source.charCodeAt(at);
    const byte = kinds.percent ? byteAt(at) : -1;
    if (byte >= 0) {
      const lead = utf8Lead(byte);
      let point = -1;
      if (lead !== undefined) {
        let value = byte & (lead.size === 2 ? 0x1f : lead.size === 3 ? 0x0f : 0x07);
        for (let next = 1; next < lead.size; next++) {
          const continuation = byteAt(at + 3 * next);
          const [low, high] = next === 1 ? [lead.low, lead.high] : [0x80, 0xbf];
          if (continuation < low || continuation > high) {
            value = -1;
            break;
          }
          value = value * 64 + (continuation & 0x3f);
        }
        point = value;
      }
      emit(point >= 0 ? String.fromCodePoint(point) : String.fromCharCode(byte), at);
      at += point >= 0 ? 3 * lead!.size : 3;
      changed = true;
      continue;
    }
    if (kinds.backslash && code === 92 && source.charCodeAt(at + 1) === 117) {
      const value = [2, 3, 4, 5].reduce((sum, offset) => (sum < 0 || hexDigit(at + offset) < 0 ? -1 : sum * 16 + hexDigit(at + offset)), 0);
      if (value >= 0) {
        emit(String.fromCharCode(value), at);
        at += 6;
        changed = true;
        continue;
      }
    }
    const escaped = kinds.backslash && code === 92 ? BACKSLASH_ESCAPES[source[at + 1] ?? ""] : undefined;
    if (escaped !== undefined) {
      emit(escaped, at);
      at += 2;
      changed = true;
      continue;
    }
    units[length] = kinds.plus && code === 43 ? 32 : code;
    starts[length] = at;
    length += 1;
    changed ||= kinds.plus && code === 43;
    at += 1;
  }
  if (!changed) return undefined;
  starts[length] = source.length;
  let text = "";
  for (let from = 0; from < length; from += 8192) text += String.fromCharCode(...units.subarray(from, Math.min(length, from + 8192)));
  return { text, starts: starts.slice(0, length + 1) };
}

/**
 * The texts an encoded text stands for, each with where its characters came
 * from in the original text, up to `MAX_DECODE_DEPTH` levels.
 * @param text - The original text.
 * @returns The decoded views.
 */
function decodedViews(text: string): DecodedView[] {
  const views: DecodedView[] = [];
  const seen = new Set<string>([text]);
  let level: DecodedView[] = [{ text, starts: Uint32Array.from({ length: text.length + 1 }, (_unused, index) => index) }];
  for (let depth = 0; depth < MAX_DECODE_DEPTH && level.length > 0; depth++) {
    const next: DecodedView[] = [];
    for (const view of level) {
      if (!/[%\\+]/.test(view.text)) continue;
      const plus = view.text.includes("+");
      // Each kind of escape alone and both together, as Gitleaks runs its decoders one at a time, so a
      // secret holding a literal escape of one kind is found under the other; '+' read as a space too.
      const readings: DecodeKinds[] = [
        { percent: true, backslash: false, plus: false },
        { percent: false, backslash: true, plus: false },
        { percent: true, backslash: true, plus: false },
        ...(plus ? [{ percent: true, backslash: false, plus: true }, { percent: true, backslash: true, plus: true }] : []),
      ];
      for (const kinds of readings) {
        const decoded = decodeInPlace(view.text, kinds);
        if (decoded === undefined || seen.has(decoded.text)) continue;
        seen.add(decoded.text);
        next.push({ text: decoded.text, starts: decoded.starts.map((start) => view.starts[start]!) });
      }
    }
    views.push(...next);
    level = next;
  }
  return views;
}

/**
 * Redact secrets from a piece of text: every rule reports where its secrets
 * are, in the text and in what its percent and backslash escapes stand for
 * (mapped back to the original characters), and only those places are
 * replaced.
 * @param text - The text.
 * @returns The redacted text.
 */
export function redactText(text: string): string {
  const spans = secretSpans(text);
  if (/[%\\+]/.test(text)) {
    for (const view of decodedViews(text)) {
      for (const [start, end] of secretSpans(view.text)) {
        let last = end;
        while (last < view.text.length && view.starts[last] === view.starts[end - 1]) last += 1;
        spans.push([view.starts[start]!, view.starts[last]!]);
      }
    }
  }
  return replaceSpans(text, spans);
}

/**
 * The parameter segment a drizzle-orm `DrizzleQueryError` appends to its message
 * (drizzle-orm 0.45.2 errors.js: `Failed query: ${query}\nparams: ${params}`),
 * read from the error or from the record a serializer made of it, whose
 * message may go on with its causes' messages.
 * @param value - Anything.
 * @returns The exact segment, or undefined when the value is not such an error.
 */
function drizzleParamsSegment(value: unknown): string | undefined {
  if (!(value instanceof Error) && !isPlainRecord(value)) return undefined;
  const { query, params, message } = value as { query?: unknown; params?: unknown; message?: unknown };
  if (typeof query !== "string" || !Array.isArray(params) || typeof message !== "string") return undefined;
  let segment: string;
  try {
    segment = `\nparams: ${String(params)}`;
  } catch {
    // A parameter that cannot become text cannot appear in the message either.
    return undefined;
  }
  return message.includes(segment) ? segment : undefined;
}

/**
 * Every drizzle parameter segment anywhere in a value, longest first.
 * @param value - The value about to be redacted.
 * @returns The segments.
 */
function drizzleSegmentsIn(value: unknown): string[] {
  const found = new Set<string>();
  const seen = new WeakSet<object>();
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const next = stack.pop();
    if (typeof next !== "object" || next === null || seen.has(next)) continue;
    seen.add(next);
    const segment = drizzleParamsSegment(next);
    if (segment !== undefined && segment !== "\nparams: ") found.add(segment);
    if (Array.isArray(next)) stack.push(...next);
    else if (next instanceof Error) {
      // Own names include the non-enumerable `cause`, `errors` and `stack` as well.
      for (const key of Object.getOwnPropertyNames(next)) stack.push((next as unknown as Record<string, unknown>)[key]);
    } else if (isPlainRecord(next)) stack.push(...Object.values(next));
  }
  return [...found].sort((a, b) => b.length - a.length);
}

/**
 * Remove drizzle parameter segments from a piece of text, then redact it.
 * @param text - The text.
 * @param segments - The segments to remove.
 * @returns The redacted text.
 */
function redactWith(text: string, segments: readonly string[]): string {
  let out = text;
  for (const segment of segments) if (out.includes(segment)) out = out.split(segment).join(`\nparams: ${REDACTED}`);
  return redactText(out);
}

/**
 * Redact secrets from an error's message, for an output that takes text only.
 * @param err - What was thrown.
 * @returns The redacted message.
 */
export function redactErrorText(err: unknown): string {
  if (!(err instanceof Error)) return redactText(String(err));
  return redactWith(err.message, drizzleSegmentsIn(err));
}

/** Words that, as the last word of a field's name, say the field holds a credential. */
const SECRET_LAST_WORDS = new Set([
  "pass", "passwd", "password", "passphrase", "secret", "token", "auth", "authorization",
  "cookie", "cookies", "credential", "credentials", "signature", "session", "verifier", "nonce",
  "apikey", "secrets",
]);

/** Pairs of last words that say the same (`apiKey`, `x-api-key`, `privateKey`). */
const SECRET_LAST_PAIRS = new Set(["api key", "private key", "access key", "secret key", "signing key"]);

/**
 * Whether a field's name says it holds a credential. Only the last word of
 * the name counts, so `sessionToken` does and `tokenCount`, `input_tokens` or
 * `authorName` do not.
 * @param name - The field name.
 * @returns True for a credential name.
 */
function isSecretFieldName(name: string): boolean {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 0);
  const last = words.at(-1);
  if (last === undefined) return false;
  return SECRET_LAST_WORDS.has(last) || SECRET_LAST_PAIRS.has(words.slice(-2).join(" "));
}

/**
 * Whether a value is a plain record (an object literal or one with no prototype).
 * @param value - Anything.
 * @returns True for a plain record.
 */
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** A SQLSTATE code, as postgres.js copies it onto its errors. */
const SQLSTATE = /^[0-9A-Z]{5}$/;

/**
 * Fields a known third-party error copies a query's or command's arguments into.
 * @param record - The error, or the plain record a serializer made of one.
 * @returns The field names to drop.
 */
function argumentFieldsOf(record: Record<string, unknown>): ReadonlySet<string> {
  const drop = new Set<string>();
  // drizzle-orm DrizzleQueryError: the query's parameters.
  if (typeof record.query === "string" && Array.isArray(record.params)) drop.add("params");
  // postgres.js PostgresError: `detail` and `where` repeat the values a constraint or a statement saw.
  const isPostgres =
    record.name === "PostgresError" ||
    record.type === "PostgresError" ||
    (typeof record.severity === "string" && typeof record.code === "string" && SQLSTATE.test(record.code));
  if (isPostgres) {
    drop.add("detail");
    drop.add("where");
  }
  return drop;
}

/**
 * Redact secrets from any value, returning a copy: strings by text, fields by
 * name, the argument fields of known third-party errors dropped, errors kept
 * as errors of the same kind. Its input is left unchanged.
 * @param value - The value.
 * @param origin - The error the value was made from, when that is not inside
 *   it (an error-monitoring event carries its exception as text only), whose
 *   drizzle parameter segments are removed from the value's text as well.
 * @returns The redacted copy.
 */
export function redactValue<T>(value: T, origin?: unknown): T {
  const segments = [...new Set([...drizzleSegmentsIn(value), ...drizzleSegmentsIn(origin)])].sort((a, b) => b.length - a.length);
  const copies = new WeakMap<object, unknown>();

  /**
   * Copy one value.
   * @param input - The value.
   * @returns Its redacted copy.
   */
  function copy(input: unknown): unknown {
    if (typeof input === "string") return redactWith(input, segments);
    if (typeof input !== "object" || input === null) return input;
    const done = copies.get(input);
    if (done !== undefined) return done;
    if (Array.isArray(input)) {
      const out: unknown[] = [];
      copies.set(input, out);
      for (const item of input) out.push(copy(item));
      return out;
    }
    if (input instanceof Error) {
      const out = Object.create(Object.getPrototypeOf(input) as object) as Record<string, unknown>;
      copies.set(input, out);
      const source = input as unknown as Record<string, unknown>;
      const keys = new Set(Object.getOwnPropertyNames(input));
      copyFields(source, out, keys);
      return out;
    }
    if (!isPlainRecord(input)) return input;
    const out: Record<string, unknown> = {};
    copies.set(input, out);
    copyFields(input, out, new Set(Object.keys(input)));
    return out;
  }

  /**
   * Copy the named fields of one record into another.
   * @param source - The record read.
   * @param out - The record written.
   * @param keys - The fields to copy.
   */
  function copyFields(source: Record<string, unknown>, out: Record<string, unknown>, keys: ReadonlySet<string>): void {
    const drop = argumentFieldsOf(source);
    for (const key of keys) {
      if (drop.has(key)) continue;
      const field = source[key];
      let next: unknown;
      if (isSecretFieldName(key)) next = REDACTED;
      else if (key === "command" && isPlainRecord(field) && Array.isArray(field.args)) {
        // ioredis reply errors: the command's name tells what failed, its arguments carry keys and values.
        const { args: _args, ...rest } = field;
        next = copy(rest);
      } else next = copy(field);
      Object.defineProperty(out, key, { value: next, writable: true, enumerable: true, configurable: true });
    }
  }

  return copy(value) as T;
}

/**
 * Take the secrets out of a thrown value before it is handed on, keeping the
 * same error object so whoever reads it next still sees its kind and fields.
 * `message` and `stack` are defined on the object itself, which also works for
 * an error whose prototype has only getters for them (`DOMException`); an
 * error that cannot be changed is replaced by a plain one with its name.
 * @param thrown - What was thrown.
 * @returns The same error redacted, a replacement for a frozen one, or a redacted copy of anything else.
 */
export function redactErrorInPlace(thrown: unknown): unknown {
  if (typeof thrown === "string") return redactText(thrown);
  if (!(thrown instanceof Error)) return redactValue(thrown);
  const segments = drizzleSegmentsIn(thrown);
  const message = redactWith(thrown.message, segments);
  const stack = thrown.stack === undefined ? undefined : redactWith(thrown.stack, segments);
  try {
    Object.defineProperty(thrown, "message", { value: message, writable: true, configurable: true });
    if (stack !== undefined) Object.defineProperty(thrown, "stack", { value: stack, writable: true, configurable: true });
    return thrown;
  } catch {
    // A frozen or sealed error keeps its words; a plain error with its name goes in its place.
    return Object.assign(new Error(message), { name: thrown.name, stack });
  }
}
