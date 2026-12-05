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
 * One notice per admin ACCOUNT per window (`storage_notice_window_seconds` in `config/limits.yaml`): the ceiling is
 * a sum over every Studio that account administers, so a notice per Studio would name Studios holding hardly
 * anything. The window is `SET key 1 NX EX <window>`, one command, so any number of concurrent refusals claim it
 * once. It means "this account has been told", so a claim whose bell row never landed is given back; a lost Redis
 * claim sends the notice anyway, since a duplicate bell row is a nuisance and silence about a full account is what
 * the notice exists to prevent.
 */

import { env, getRedis } from "@breatic/core";
import { storageNoticeWindowSeconds } from "@domain/config/storage-notice.js";
import { adminMailFacts } from "@domain/auth/studioMembers.repo.js";
import { enqueueMail } from "@domain/mail/mail-queue.js";
import { renderMail, type RenderedMail } from "@domain/mail/mail-shell.js";
import { create as createNotification } from "@domain/notification/notification.repo.js";
import type { StorageFull } from "@domain/asset/storage-full.js";

/** A leg of the notice that failed, named by the log line the application writes for it. */
export interface StorageNoticeFailure {
  event: "storage_notice_window_unavailable" | "storage_notice_failed" | "storage_notice_window_release_failed" | "mail_enqueue_failed";
  err: unknown;
}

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
 * @returns The legs that failed, for the caller to log.
 */
export async function tellAdminStorageFull(full: StorageFull): Promise<StorageNoticeFailure[]> {
  const { adminUserId, studioId, enterprise } = full;
  const failures: StorageNoticeFailure[] = [];
  let held = false;
  try {
    held = (await getRedis().set(noticeKey(adminUserId), 1, "EX", storageNoticeWindowSeconds(), "NX")) === "OK";
    if (!held) return failures;
  } catch (err) {
    failures.push({ event: "storage_notice_window_unavailable", err });
  }
  try {
    await createNotification({ userId: adminUserId, type: "storage.quota_exceeded", payload: { studioId } });
  } catch (err) {
    failures.push({ event: "storage_notice_failed", err });
    // Nobody was told, so the window goes back; only when this call holds it.
    if (held) {
      try {
        await getRedis().del(noticeKey(adminUserId));
      } catch (releaseErr) {
        failures.push({ event: "storage_notice_window_release_failed", err: releaseErr });
      }
    }
    return failures;
  }
  // The bell row is in, so the account has been told and keeps its window whatever happens to the mail.
  try {
    const facts = await adminMailFacts(studioId, adminUserId);
    if (facts !== null) {
      const mail = await buildStorageQuotaExceededMail({ locale: facts.locale, recipientEmail: facts.email, studioName: facts.studioName, enterprise });
      await enqueueMail({ mail, ctx: { userId: adminUserId, subject: "storage_quota_exceeded" } });
    }
  } catch (err) {
    failures.push({ event: "mail_enqueue_failed", err });
  }
  return failures;
}
