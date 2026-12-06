// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Telling a Studio's admin that their account's storage is full (#89), from the server's request paths and from the
 * worker, which admits a proposal card's later run steps (inner#2193).
 *
 * The refusal is the promise; the notice makes it actionable, since whoever was refused can neither raise the
 * membership nor delete assets. So nothing here throws: every leg that fails (Redis, the bell insert, the mail) is
 * returned for the caller to log, and the refusal stands.
 *
 * One notice per admin ACCOUNT per window (`quota.notice_window_seconds` in `config/storage.yaml`): the ceiling is
 * a sum over every Studio that account administers, so a notice per Studio would name Studios holding hardly
 * anything. The window is `SET key 1 NX EX <window>`, one command, so any number of concurrent refusals claim it
 * once. It means "this account has been told", so a claim whose bell row never landed is given back; a lost Redis
 * claim sends the notice anyway, since a duplicate bell row is a nuisance and silence about a full account is what
 * the notice exists to prevent.
 */

import { env, getRedis, getStorageConfig } from "@breatic/core";
import { adminMailFacts } from "@domain/auth/studioMembers.repo.js";
import { enqueueMail } from "@domain/mail/mail-queue.js";
import { renderMail, type RenderedMail } from "@domain/mail/mail-shell.js";
import { create as createNotification } from "@domain/notification/notification.repo.js";
import type { StorageFull, StorageWritePurpose } from "@domain/asset/storage-full.js";
import type { LogLine } from "@domain/log-line.js";

/**
 * The key holding one account's notice window: environment, service, entity, id.
 * @param adminUserId - The account.
 * @returns The Redis key.
 */
function noticeKey(adminUserId: string): string {
  return `${env.ENV}:server:storage-notice:${adminUserId}`;
}

/**
 * The storage-full mail. It says the ACCOUNT is full: it may be read hours later by someone who administers several
 * Studios, and the Studio named is only where this refusal happened.
 * @param input - The recipient's language and address, the Studio the refused write was aimed at, and whether the
 *   admin is on an enterprise agreement, whose storage only we can change (inner#1968).
 * @param input.locale - The recipient's language.
 * @param input.recipientEmail - The admin's address.
 * @param input.studioName - The Studio the refused write was aimed at.
 * @param input.enterprise - Whether the admin's effective tier is enterprise.
 * @returns The laid-out mail.
 */
export function buildStorageQuotaExceededMail(input: { locale: string; recipientEmail: string; studioName: string; enterprise: boolean }): Promise<RenderedMail> {
  return renderMail(input.locale, {
    to: input.recipientEmail,
    subject: { key: "server.mail.storage_full.subject" },
    body: [{ key: "server.mail.storage_full.lead", params: { studio: input.studioName } }],
    note: { key: input.enterprise ? "server.mail.storage_full.footer_enterprise" : "server.mail.storage_full.footer" },
  });
}

/**
 * Put a storage-full notice in the admin's bell and mail box, once per window; never throws.
 * @param full - Whose storage is full, as the gate judged it.
 * @returns A line for each leg that failed, for the caller to log.
 */
export async function tellAdminStorageFull(full: StorageFull): Promise<LogLine[]> {
  const { adminUserId, studioId, enterprise } = full;
  const lines: LogLine[] = [];
  /**
   * Record a leg that failed.
   * @param event - Which leg.
   * @param err - Its error.
   */
  const failed = (event: string, err: unknown): void => {
    lines.push({ level: "error", event, fields: { err, adminUserId, studioId } });
  };
  let held = false;
  try {
    held = (await getRedis().set(noticeKey(adminUserId), 1, "EX", getStorageConfig().quota.notice_window_seconds, "NX")) === "OK";
    if (!held) return lines;
  } catch (err) {
    failed("storage_notice_window_unavailable", err);
  }
  try {
    await createNotification({ userId: adminUserId, type: "storage.quota_exceeded", payload: { studioId } });
  } catch (err) {
    failed("storage_notice_failed", err);
    // Nobody was told, so the window goes back; only when this call holds it.
    if (held) {
      try {
        await getRedis().del(noticeKey(adminUserId));
      } catch (releaseErr) {
        failed("storage_notice_window_release_failed", releaseErr);
      }
    }
    return lines;
  }
  // The bell row is in, so the account has been told and keeps its window whatever happens to the mail.
  try {
    const facts = await adminMailFacts(studioId, adminUserId);
    if (facts !== null) {
      const mail = await buildStorageQuotaExceededMail({ locale: facts.locale, recipientEmail: facts.email, studioName: facts.studioName, enterprise });
      await enqueueMail({ mail, ctx: { userId: adminUserId, subject: "storage_quota_exceeded" } });
    }
  } catch (err) {
    failed("mail_enqueue_failed", err);
  }
  return lines;
}

/**
 * A refusal for full storage: tell the admin, and the lines to log for it. Every refusal has its
 * `storage_quota_exceeded` line, unlike the notice, which goes out once per window: the line is for whoever is on
 * call, and silencing it would leave "how often did this gate fire today, and for whom" with no answer after the
 * first hit.
 * @param full - Whose storage is full, as the gate judged it.
 * @param purpose - Upload or generate.
 * @returns The refusal's line, then one for each leg of the notice that failed.
 */
export async function reportStorageFull(full: StorageFull, purpose: StorageWritePurpose): Promise<LogLine[]> {
  const { studioId, adminUserId, storageBytes, usedBytes } = full;
  return [
    { level: "info", event: "storage_quota_exceeded", fields: { studioId, adminUserId, storageBytes, usedBytes, purpose } },
    ...(await tellAdminStorageFull(full)),
  ];
}
