// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * An address as error messages name it: origin and path, the query and fragment marked as
 * dropped, as shared's redactUrl writes it; they can carry keys and upload sessions.
 * @param url - The address, or a label that is not one.
 * @returns The address to name.
 */
function named(url: string): string {
  // A label from our own code (an upstream's name, "the model call") is written as given.
  if (!URL.canParse(url)) return url;
  const parsed = new URL(url);
  return `${parsed.origin}${parsed.pathname}${parsed.search !== "" ? "?<redacted>" : ""}${parsed.hash !== "" ? "#<redacted>" : ""}`;
}

/**
 * The request never left this machine: the name did not resolve, or no connection was made
 * (refused, host or network unreachable, connect timeout).
 */
export class NotSent extends Error {
  /**
   * Record what the error carries.
   * @param url - Where it was going.
   * @param cause - The platform error.
   */
  constructor(url: string, cause: unknown) {
    super(`Request to ${named(url)} was not sent`, { cause });
    this.name = "NotSent";
  }
}

/**
 * The request was sent but no complete answer came back: a timeout after connecting, or a
 * reset. Whether the upstream accepted it is unknown.
 */
export class NoAnswer extends Error {
  /**
   * Record what the error carries.
   * @param url - Where it went.
   * @param cause - The platform error.
   */
  constructor(url: string, cause: unknown) {
    super(`Request to ${named(url)} got no answer`, { cause });
    this.name = "NoAnswer";
  }
}

/** How much of a failed body a message or log line carries. */
const SNIPPET_CHARS = 500;

/** Half of a UTF-16 surrogate pair standing alone: with the u flag a well-formed pair is one code point, so only a lone half matches. */
const LONE_SURROGATE = /\p{Cs}/gu;

/**
 * The start of an upstream's answer, storable as it is in a jsonb column or a text field: every NUL, which Postgres
 * refuses, dropped, and every lone surrogate half, one the upstream sent or one the length cut split from its pair,
 * replaced with U+FFFD.
 * @param body - The answer.
 * @returns Its start.
 */
export function snippetOf(body: string): string {
  return body.slice(0, SNIPPET_CHARS).replace(LONE_SURROGATE, "\uFFFD").replaceAll("\u0000", "");
}

/** A response came back with a status the caller treats as a failure. */
export class HttpStatus extends Error {
  readonly status: number;
  /** The whole body, as read; everything that decides from the answer reads it. */
  readonly body: string;
  /** The start of the body, for messages and logs only. */
  readonly bodySnippet: string;
  /** The response headers, when the caller kept them (a Retry-After is read from them). */
  readonly headers?: Headers;

  /**
   * Record what the error carries.
   * @param url - Where it went.
   * @param status - The response status.
   * @param body - The whole body.
   * @param headers - The response headers.
   */
  constructor(url: string, status: number, body: string, headers?: Headers) {
    super(`Request to ${named(url)} answered ${status}`);
    this.name = "HttpStatus";
    this.status = status;
    this.body = body;
    this.bodySnippet = snippetOf(body);
    if (headers !== undefined) this.headers = headers;
  }
}

/** The body was larger than the caller allows. */
export class BodyTooLarge extends Error {
  /**
   * Record what the error carries.
   * @param url - Where it came from.
   * @param limit - The allowed bytes.
   */
  constructor(url: string, limit: number) {
    super(`Response from ${named(url)} is larger than ${limit} bytes`);
    this.name = "BodyTooLarge";
  }
}

/** The caller's signal fired or its deadline passed. */
export class Aborted extends Error {
  /**
   * Record what the error carries.
   * @param url - Where it was going.
   */
  constructor(url: string) {
    super(`Request to ${named(url)} was aborted`);
    this.name = "Aborted";
  }
}
