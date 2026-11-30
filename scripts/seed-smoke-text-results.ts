// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/** Seed and inspect only this smoke run's private saved text, never an actual model or charge. */
import { randomUUID } from 'node:crypto';
import { text } from 'node:stream/consumers';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FIXTURE = 'text-result-recovery';

interface Input {
  mode: 'seed' | 'inspect' | 'remove';
  projectId: string;
  ownerEmail: string;
  actorEmail: string;
  runId?: string;
}

/**
 * Accept only explicit smoke identities and one bounded fixture operation.
 * @param value - Parsed stdin.
 * @returns The checked CLI input.
 * @throws {Error} When an identity or operation is outside this fixture contract.
 */
function inputOf(value: unknown): Input {
  if (typeof value !== 'object' || value === null) throw new Error('Expected a smoke fixture object on stdin');
  const input = value as Record<string, unknown>;
  if (!['seed', 'inspect', 'remove'].includes(String(input.mode))) throw new Error('Expected seed, inspect or remove');
  if (typeof input.projectId !== 'string' || !UUID.test(input.projectId)) throw new Error('Expected a smoke Project UUID');
  for (const email of [input.ownerEmail, input.actorEmail]) {
    if (typeof email !== 'string' || !/^[^@\s]+@[^@\s]+\.test$/i.test(email)) throw new Error('Only explicitly owned .test accounts may be used');
  }
  if (input.mode !== 'seed' && (typeof input.runId !== 'string' || !UUID.test(input.runId))) throw new Error('Expected the original fixture run UUID');
  return input as unknown as Input;
}

/**
 * Use setup's configured database and close it after the owned fixture operation.
 * @returns Nothing; prints one JSON answer without credentials.
 * @throws {Error} When ownership, membership, fixture identity or persistence is invalid.
 */
async function main(): Promise<void> {
  const input = inputOf(JSON.parse(await text(process.stdin)) as unknown);
  // Same bootstrap and stdin convention as seed-smoke-account.ts; never open
  // or print the runtime environment file in the test or agent.
  await import('../packages/server/src/bootstrap-config.js');
  const core = await import('../packages/core/dist/index.js');
  try {
    const [owned] = await core.rawPg<Array<{ actor_id: string; access_version: number; member: boolean }>>`
      SELECT actor.id AS actor_id, actor.access_version,
        EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id=p.id AND pm.user_id=actor.id AND pm.deleted_at IS NULL) AS member
      FROM projects p JOIN users owner ON owner.id=p.created_by_user_id
      JOIN users actor ON actor.email=${input.actorEmail}
      WHERE p.id=${input.projectId} AND p.slug LIKE 'smoke-run%'
        AND owner.email=${input.ownerEmail} AND p.deleted_at IS NULL
        AND actor.deleted_at IS NULL AND owner.deleted_at IS NULL`;
    if (!owned) throw new Error('The requested Project is not owned by this smoke account');
    let runId = input.runId;
    let sourceSpaceId: string | undefined;
    let result: string | undefined;
    if (input.mode === 'seed') {
      if (!owned.member) throw new Error('The fixture actor must actually belong to this smoke Project');
      runId = randomUUID(); sourceSpaceId = randomUUID();
      result = `Recovered smoke text ${runId}.`;
      await core.rawPg`INSERT INTO text_tool_runs
        (id,actor_user_id,project_id,space_id,admitted_access_version,tool,options,status,result,known_usage,finished_at)
        VALUES (${runId},${owned.actor_id},${input.projectId},${sourceSpaceId},${owned.access_version},'polish',
          ${core.rawPg.json({ smokeFixture: FIXTURE })},'completed',${result},${core.rawPg.json({ tokens: 23 })},now())`;
    } else {
      const [record] = await core.rawPg`SELECT id FROM text_tool_runs WHERE id=${runId!}
        AND actor_user_id=${owned.actor_id} AND project_id=${input.projectId} AND options->>'smokeFixture'=${FIXTURE}`;
      if (!record) throw new Error('The requested text run is not this account and Project fixture');
      if (input.mode === 'remove') {
        const removed = await core.rawPg`DELETE FROM text_tool_runs WHERE id=${runId!}
          AND actor_user_id=${owned.actor_id} AND project_id=${input.projectId} AND options->>'smokeFixture'=${FIXTURE} RETURNING id`;
        if (removed.length !== 1) throw new Error('The original smoke text fixture was not removed');
        process.stdout.write(`${JSON.stringify({ removed: 1 })}\n`); return;
      }
    }
    const [snapshot] = await core.rawPg`SELECT
      (SELECT count(*)::int FROM text_tool_runs WHERE actor_user_id=${owned.actor_id} AND project_id=${input.projectId} AND deleted_at IS NULL) AS runs,
      (SELECT count(*)::int FROM agent_usage_records WHERE actor_user_id=${owned.actor_id} AND project_id=${input.projectId}) AS usage,
      (SELECT count(*)::int FROM credit_charge_requests WHERE actor_user_id=${owned.actor_id} AND project_id=${input.projectId}) AS charges,
      (SELECT count(*)::int FROM credit_ledger WHERE actor_user_id=${owned.actor_id} AND project_id=${input.projectId}) AS ledger,
      (SELECT coalesce(sum(amount),0)::text FROM credit_ledger WHERE actor_user_id=${owned.actor_id} AND project_id=${input.projectId}) AS amount`;
    process.stdout.write(`${JSON.stringify({ runId, sourceSpaceId, result, actorUserId: owned.actor_id, snapshot })}\n`);
  } finally { await core.closeDb(); }
}

void main().catch((error: unknown) => { console.error(error instanceof Error ? error.message : 'Owned text fixture operation failed'); process.exitCode = 1; });
