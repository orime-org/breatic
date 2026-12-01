// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Email sender - EMAIL_BACKEND 3-state dispatch.
 *
 * `env.EMAIL_BACKEND` routes `sendMail` to one of three backends:
 *
 *   disabled : no email sent, returns false silently. Self-host
 *              default - pair with recovery-code based password reset
 *              for SMTP-less installs.
 *   console  : nothing delivered; the caller logs the recipient and
 *              subject only, never the body, which carries codes and
 *              links (inner#2244). Returns true.
 *   smtp     : dispatch via nodemailer using SMTP_* env. Returns true
 *              on success; returns false + warns if SMTP_HOST/USER
 *              not configured (legacy fallback preserved).
 *
 * Any SMTP-compatible service works under `smtp` (self-hosted postfix,
 * Resend, SendGrid, AWS SES, Gmail - all expose RFC 5321 SMTP).
 */

import nodemailer from "nodemailer";
import { env } from "@core/config/env.js";
import { getSmtpTimeouts } from "@core/config/mail.js";

let transporter: nodemailer.Transporter | null = null;

/**
 * Lazily build and cache the nodemailer SMTP transporter from `SMTP_*` env.
 * @returns The cached transporter, or `null` when `SMTP_HOST`/`SMTP_USER` are not configured.
 * @throws {Error} When `config/mail.yaml` is missing or malformed.
 */
function getTransporter(): nodemailer.Transporter | null {
  if (transporter) return transporter;

  if (!env.SMTP_HOST || !env.SMTP_USER) {
    return null;
  }

  const timeouts = getSmtpTimeouts();
  transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT,
    secure: env.SMTP_PORT === 465,
    auth: {
      user: env.SMTP_USER,
      pass: env.SMTP_PASSWORD,
    },
    // nodemailer's defaults are two minutes to connect and ten minutes of
    // idle socket; `config/mail.yaml` says why these are shorter.
    dnsTimeout: timeouts.dnsTimeoutMs,
    connectionTimeout: timeouts.connectionTimeoutMs,
    greetingTimeout: timeouts.greetingTimeoutMs,
    socketTimeout: timeouts.socketTimeoutMs,
  });

  return transporter;
}

export interface SendMailOptions {
  to: string;
  subject: string;
  html: string;
  /**
   * Plain-text alternative. Some clients show it, and some spam filters
   * treat its absence as a signal.
   */
  text?: string;
}

/**
 * Discriminated result of {@link sendMail}. Per
 * `AGENTS.md#library-packages-do-not-log`, the library returns
 * status instead of logging - the application caller (server
 * route handler) decides what to log (e.g. info on `sent`,
 * warn on `smtp_not_configured`, recipient and subject on
 * `backend_console`).
 */
export type SendMailResult =
  | { status: "sent" }
  | { status: "backend_console"; to: string; subject: string; html: string }
  | { status: "skipped"; reason: "backend_disabled" }
  | { status: "skipped"; reason: "smtp_not_configured"; to: string; subject: string };

/**
 * Send an email per `env.EMAIL_BACKEND` dispatch.
 * @param options - Recipient address, subject line, and HTML body for the message.
 * @returns A {@link SendMailResult} describing what happened
 *   (sent / console-only / skipped). The application caller is
 *   responsible for logging audit / warning lines based on the
 *   status - see `AGENTS.md#library-packages-do-not-log`.
 */
export async function sendMail(options: SendMailOptions): Promise<SendMailResult> {
  if (env.EMAIL_BACKEND === "disabled") {
    return { status: "skipped", reason: "backend_disabled" };
  }

  if (env.EMAIL_BACKEND === "console") {
    return {
      status: "backend_console",
      to: options.to,
      subject: options.subject,
      html: options.html,
    };
  }

  // smtp path
  const t = getTransporter();
  if (!t) {
    return {
      status: "skipped",
      reason: "smtp_not_configured",
      to: options.to,
      subject: options.subject,
    };
  }

  await t.sendMail({
    from: env.SMTP_FROM || env.SMTP_USER,
    to: options.to,
    subject: options.subject,
    html: options.html,
    ...(options.text === undefined ? {} : { text: options.text }),
  });

  return { status: "sent" };
}

/** What every log line about one mail carries. */
export interface MailLogCtx {
  /** Recipient user id (when known) - joins audit + mail records. */
  userId?: string;
  /** Short tag describing the mail (e.g. "password_reset"). */
  subject: string;
}

/** The log line a {@link SendMailResult} calls for. */
export interface MailLogLine {
  level: "info" | "warn";
  msg: string;
  fields: Record<string, unknown>;
}

/**
 * Map a send result to the log line the caller should write, so sign-up
 * codes, password resets and the worker's notification mail log by one rule. A sent mail is left to the caller's own
 * line, and a disabled backend writes nothing.
 * @param result - What {@link sendMail} returned.
 * @returns The line to write, or null for none.
 */
export function describeMailResult(result: SendMailResult): MailLogLine | null {
  if (result.status === "backend_console") {
    return { level: "info", msg: "[console] email", fields: { to: result.to, subject: result.subject } };
  }
  if (result.status === "skipped" && result.reason === "smtp_not_configured") {
    return { level: "warn", msg: "email_not_sent_smtp_not_configured", fields: { to: result.to } };
  }
  return null;
}
