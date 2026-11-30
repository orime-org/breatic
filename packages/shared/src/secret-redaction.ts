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

/**
 * Replace the registered fixed-shape tokens inside a run of token characters,
 * wherever in the run they start.
 * @param run - The run.
 * @returns The run with each registered token replaced.
 */
function redactShapedRun(run: string): string {
  let out = "";
  let kept = 0;
  let at = 0;
  const last = run.length - Math.min(...SHAPED_LENGTHS);
  while (at <= last) {
    const length = shapedHeads.has(run.slice(at, at + HEAD_LENGTH))
      ? SHAPED_LENGTHS.find((size) => at + size <= run.length && shaped.has(run.slice(at, at + size)))
      : undefined;
    if (length === undefined) {
      at += 1;
      continue;
    }
    out += run.slice(kept, at) + REDACTED;
    at += length;
    kept = at;
  }
  return out + run.slice(kept);
}

/**
 * Replace every registered secret in a piece of text.
 * @param text - The text.
 * @returns The text with each registered form replaced.
 */
export function redactRegistered(text: string): string {
  forms ??= [...registered.values()].flat().sort((a, b) => b.length - a.length);
  let out = text;
  for (const form of forms) if (out.includes(form)) out = out.split(form).join(REDACTED);
  return shaped.size === 0 ? out : out.replace(TOKEN_RUN, (run) => (run.length < Math.min(...SHAPED_LENGTHS) ? run : redactShapedRun(run)));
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
 * Replace each of our tokens whose checksum holds, wherever it stands.
 * @param text - The text.
 * @returns The text with our tokens replaced.
 */
function redactOwnTokens(text: string): string {
  let out = "";
  let kept = 0;
  OWN_TOKEN_PREFIX.lastIndex = 0;
  for (let found = OWN_TOKEN_PREFIX.exec(text); found !== null; found = OWN_TOKEN_PREFIX.exec(text)) {
    const randomStart = found.index + found[0].length;
    const random = text.slice(randomStart, randomStart + OWN_TOKEN_RANDOM_LENGTH);
    const checksumEnd = randomStart + OWN_TOKEN_RANDOM_LENGTH + OWN_TOKEN_CHECKSUM_LENGTH;
    const checksum = text.slice(randomStart + OWN_TOKEN_RANDOM_LENGTH, checksumEnd);
    if (checksum.length === OWN_TOKEN_CHECKSUM_LENGTH && /^[A-Za-z0-9_-]+$/.test(random + checksum)
      && ownTokenChecksum(found[0] + random) === checksum) {
      out += text.slice(kept, found.index) + REDACTED;
      kept = checksumEnd;
      OWN_TOKEN_PREFIX.lastIndex = checksumEnd;
    }
  }
  return out + text.slice(kept);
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
 * The password of `scheme://user:password@host`. The scheme starts only where
 * a run of scheme characters starts, or a long run of them would be tried from
 * every position and the match would take quadratic time.
 */
const URL_PASSWORD = /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/[^\s:@/"'\\]*):([^\s@/"'\\]+)@/gi;

/**
 * Redact secrets from a piece of text: registered values, our own tokens,
 * credentials with a known format, bearer and basic credentials and
 * connection-string passwords.
 * @param text - The text.
 * @returns The redacted text.
 */
export function redactText(text: string): string {
  return redactTextAt(text, 0);
}

/**
 * Redact a piece of text, then the text decoded from its percent-encoded and
 * backslash-escaped segments, as Gitleaks (`--max-decode-depth`) and TruffleHog
 * decode before matching.
 * @param text - The text.
 * @param depth - How many decodings produced this text.
 * @returns The redacted text.
 */
function redactTextAt(text: string, depth: number): string {
  let out = redactOwnTokens(redactRegistered(text));
  for (const format of KNOWN_FORMATS) out = out.replace(format, REDACTED);
  out = out.replace(BEARER_TOKEN, `$1${REDACTED}`);
  out = out.replace(BASIC_CREDENTIALS, (whole, scheme: string, value: string) =>
    isBasicCredentials(value) ? `${scheme}${REDACTED}` : whole);
  out = out.replace(URL_PASSWORD, `$1:${REDACTED}@`);
  return depth < MAX_DECODE_DEPTH ? redactEncoded(out, depth) : out;
}

/** How many times encoded text is decoded and matched again (a value encoded twice is still found). */
const MAX_DECODE_DEPTH = 2;

/** Characters that may sit inside an encoded segment besides the escapes themselves. */
const SEGMENT_CHAR = /[A-Za-z0-9._~+/=:?&-]/;

/** Characters a backslash escapes in JSON and JavaScript strings, with what each stands for. */
const BACKSLASH_ESCAPES: Readonly<Record<string, string>> = { n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", '"': '"', "'": "'", "\\": "\\", "/": "/" };

/**
 * Length of the escape starting at a position: a percent escape, a `\u` escape
 * or a one-character backslash escape.
 * @param text - The text.
 * @param at - The position.
 * @returns The escape's length, or 0 when none starts there.
 */
function escapeLength(text: string, at: number): number {
  const char = text[at];
  if (char === "%") return /^[0-9A-Fa-f]{2}$/.test(text.slice(at + 1, at + 3)) ? 3 : 0;
  if (char !== "\\") return 0;
  if (text[at + 1] === "u") return /^[0-9A-Fa-f]{4}$/.test(text.slice(at + 2, at + 6)) ? 6 : 0;
  return text[at + 1] !== undefined && text[at + 1]! in BACKSLASH_ESCAPES ? 2 : 0;
}

/**
 * The encoded segments of a text: runs of URL and token characters that
 * contain at least one escape, found in one linear pass.
 * @param text - The text.
 * @returns Start and end of each segment.
 */
function encodedSegments(text: string): Array<[number, number]> {
  const segments: Array<[number, number]> = [];
  let start = -1;
  let escaped = false;
  for (let at = 0; at <= text.length; ) {
    const escape = at < text.length ? escapeLength(text, at) : 0;
    if (escape > 0 || (at < text.length && SEGMENT_CHAR.test(text[at]!))) {
      if (start < 0) start = at;
      escaped ||= escape > 0;
      at += escape || 1;
      continue;
    }
    if (start >= 0 && escaped) segments.push([start, at]);
    start = -1;
    escaped = false;
    at += 1;
  }
  return segments;
}

/**
 * The text an encoded segment stands for.
 * @param segment - The segment.
 * @returns The decoded text.
 */
function decodeSegment(segment: string): string {
  const unescaped = segment.replace(/\\(?:u([0-9A-Fa-f]{4})|(.))/g, (whole, code: string | undefined, char: string | undefined) =>
    code !== undefined ? String.fromCharCode(parseInt(code, 16)) : (char !== undefined && BACKSLASH_ESCAPES[char]) || whole);
  return unescaped.replace(/(?:%[0-9A-Fa-f]{2})+/g, (run) => {
    try {
      return decodeURIComponent(run);
    } catch {
      // Not UTF-8: each byte stands for itself.
      return run.replace(/%([0-9A-Fa-f]{2})/g, (_whole, hex: string) => String.fromCharCode(parseInt(hex, 16)));
    }
  });
}

/**
 * Encode redacted text the way its segment was encoded, keeping the
 * replacement readable.
 * @param segment - The original segment.
 * @param redacted - The decoded text after redaction.
 * @returns The replacement for the segment.
 */
function reencode(segment: string, redacted: string): string {
  const encoded = segment.includes("%") ? encodeURIComponent(redacted) : JSON.stringify(redacted).slice(1, -1);
  return encoded.split(segment.includes("%") ? encodeURIComponent(REDACTED) : REDACTED).join(REDACTED);
}

/** Separates decoded segments matched in one pass; no rule's match crosses a line break and a NUL. */
const SEGMENT_SEPARATOR = "\n\u0000\n";

/**
 * Redact what the encoded segments of a text stand for, replacing a segment
 * whose decoded text held a secret with that text redacted and encoded again.
 * The decoded segments are matched in one pass.
 * @param text - The text, already redacted as it stands.
 * @param depth - How many decodings produced this text.
 * @returns The text with secrets inside encoded segments replaced.
 */
function redactEncoded(text: string, depth: number): string {
  if (!text.includes("%") && !text.includes("\\")) return text;
  const segments = encodedSegments(text);
  if (segments.length === 0) return text;
  const decoded = segments.map(([start, end]) => decodeSegment(text.slice(start, end)));
  const joined = decoded.join(SEGMENT_SEPARATOR);
  const redactedJoined = redactTextAt(joined, depth + 1);
  if (redactedJoined === joined) return text;
  let redacted = redactedJoined.split(SEGMENT_SEPARATOR);
  if (redacted.length !== decoded.length) redacted = decoded.map((piece) => redactTextAt(piece, depth + 1));
  let out = "";
  let kept = 0;
  segments.forEach(([start, end], index) => {
    if (redacted[index] === decoded[index]) return;
    out += text.slice(kept, start) + reencode(text.slice(start, end), redacted[index]!);
    kept = end;
  });
  return out + text.slice(kept);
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
