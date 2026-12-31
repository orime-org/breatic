// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A deployment's pause of new generation (inner#2522). Every admission of new work calls {@link assertOpen} in the
 * transaction that writes that work, under the shared form of one advisory lock; a pause and a resume take its
 * exclusive form. So a pause returns only after every admission that read "not paused" has committed its rows, and
 * every admission after it is refused. The pause is a row, kept through restarts until a resume closes it.
 */
import { and, isNull, sql } from "drizzle-orm";
import { t } from "@breatic/shared";
import { db, type DbTx } from "@core/db/client.js";
import { generationAdmissionPauses } from "@core/db/schema.js";
import { GenerationPausedError, ValidationError } from "@core/app-errors.js";

/** The lock every new admission takes shared and a pause or resume takes exclusive. */
const LOCK_KEY = "generation-admission";

/** At most this many characters name who paused or resumed. */
const OPERATOR_MAX = 128;

/** An open pause. */
export interface GenerationPause {
  pausedAt: Date;
  pausedBy: string;
}

/** What a pause came to. */
export interface PauseAnswer extends GenerationPause {
  paused: true;
  /** Whether a pause was already open, which this call left as it was. */
  alreadyPaused: boolean;
}

/** What a resume came to. */
export interface ResumeAnswer {
  paused: false;
  resumedAt: Date | null;
  resumedBy: string | null;
  /** Whether a pause was open and this call closed it. */
  wasPaused: boolean;
}

/** The open row, if any. */
const OPEN = and(isNull(generationAdmissionPauses.resumedAt), isNull(generationAdmissionPauses.deletedAt));

/**
 * Refuse an operator name that is empty, too long or not plain visible text.
 * @param operator - Who asks.
 * @returns The name as given.
 * @throws {ValidationError} When it is not 1–128 visible characters.
 */
function operatorOf(operator: string): string {
  const visible = /^[^\p{Cc}\p{Cf}\p{Z}]/u.test(operator) && /[^\p{Cc}\p{Cf}\p{Z}]$/u.test(operator) && !/[\p{Cc}\p{Cf}]/u.test(operator);
  if (!visible || [...operator].length > OPERATOR_MAX) throw new ValidationError(t("server.generation.operator_invalid"));
  return operator;
}

/**
 * Read the open pause inside a transaction that already holds the lock.
 * @param tx - The transaction.
 * @returns The open pause, or null.
 * @throws {Error} When the read fails.
 */
async function openIn(tx: DbTx): Promise<GenerationPause | null> {
  const [row] = await tx.select({ pausedAt: generationAdmissionPauses.pausedAt, pausedBy: generationAdmissionPauses.pausedBy })
    .from(generationAdmissionPauses).where(OPEN).limit(1);
  return row ?? null;
}

/**
 * Let new work through only while nothing is paused; call it in the transaction that writes that work.
 * @param tx - The admission transaction; the shared lock is held until it ends.
 * @throws {GenerationPausedError} When a pause is open.
 * @throws {Error} When the lock or the read fails.
 */
export async function assertOpen(tx: DbTx): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${LOCK_KEY}, 0))`);
  if (await openIn(tx) !== null) throw new GenerationPausedError();
}

/**
 * Let new work through only while nothing is paused, for work that writes no row and so opens no transaction of its
 * own (the text tool); call it after the work's account consumer is registered.
 * @throws {GenerationPausedError} When a pause is open.
 * @throws {Error} When the lock or the read fails.
 */
export async function assertOpenNow(): Promise<void> {
  await db.transaction(async (tx) => assertOpen(tx));
}

/**
 * Pause new generation, or leave an open pause as it is.
 * @param operator - Who pauses, as the deployment names itself.
 * @returns The open pause and whether it was already open.
 * @throws {ValidationError} When the operator name is not 1–128 visible characters.
 * @throws {Error} When the lock or the write fails.
 */
export async function pause(operator: string): Promise<PauseAnswer> {
  const pausedBy = operatorOf(operator);
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${LOCK_KEY}, 0))`);
    const open = await openIn(tx);
    if (open !== null) return { paused: true, ...open, alreadyPaused: true };
    const [row] = await tx.insert(generationAdmissionPauses).values({ pausedAt: sql`clock_timestamp()`, pausedBy })
      .returning({ pausedAt: generationAdmissionPauses.pausedAt, pausedBy: generationAdmissionPauses.pausedBy });
    if (!row) throw new Error("Generation pause insertion returned no row");
    return { paused: true, ...row, alreadyPaused: false };
  });
}

/**
 * Resume new generation, or answer that nothing was paused.
 * @param operator - Who resumes.
 * @returns When and by whom the pause closed, or nulls when none was open.
 * @throws {ValidationError} When the operator name is not 1–128 visible characters.
 * @throws {Error} When the lock or the write fails.
 */
export async function resume(operator: string): Promise<ResumeAnswer> {
  const resumedBy = operatorOf(operator);
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${LOCK_KEY}, 0))`);
    const [row] = await tx.update(generationAdmissionPauses).set({ resumedAt: sql`clock_timestamp()`, resumedBy, updatedAt: sql`now()` }).where(OPEN)
      .returning({ resumedAt: generationAdmissionPauses.resumedAt, resumedBy: generationAdmissionPauses.resumedBy });
    return row === undefined
      ? { paused: false, resumedAt: null, resumedBy: null, wasPaused: false }
      : { paused: false, resumedAt: row.resumedAt, resumedBy: row.resumedBy, wasPaused: true };
  });
}

/**
 * Read the open pause without taking the lock, for a status answer.
 * @returns The open pause, or null.
 * @throws {Error} When the read fails.
 */
export async function readPause(): Promise<GenerationPause | null> {
  const [row] = await db.select({ pausedAt: generationAdmissionPauses.pausedAt, pausedBy: generationAdmissionPauses.pausedBy })
    .from(generationAdmissionPauses).where(OPEN).limit(1);
  return row ?? null;
}
