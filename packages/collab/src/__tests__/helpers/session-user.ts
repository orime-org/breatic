// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { randomUUID } from "node:crypto";
import { adminSql } from "./admin-sql.js";

/**
 * Create an active account for integration sessions admitted by the real kernel.
 * @param userId - The fixture's UUID, or a fresh one.
 * @returns The account id.
 * @throws {Error} When the fixture account cannot be stored.
 */
export async function seedSessionUser(userId: string = randomUUID()): Promise<string> {
  await adminSql`INSERT INTO users (id, email, email_verified)
    VALUES (${userId}, ${`${userId}@collab-session.test`}, true)`;
  return userId;
}
