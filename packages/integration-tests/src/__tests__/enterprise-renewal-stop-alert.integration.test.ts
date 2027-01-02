// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The worker's renewal-stop sweep and its alert mail (inner#2537 acceptance
 * 6, 7, 8; design §5.5, §6.2, §6.3, §6.5), from a real enterprise conversion
 * saved by the server to a real SMTP conversation with a local receiver.
 *
 * Each pass of the `enterprise-renewal-stop-sweep` job moves every `pending`
 * task past its `deadline_at` to `needs_reconciliation` with reason
 * `no_receipt` and opens its round's alert; then it mails every open,
 * unmailed alert of a task still in `needs_reconciliation` to
 * `ALERT_EMAIL_TO`. Only `sendMail` answering `sent` records
 * `alert_mailed_at`; a skipped or failed send records `alert_last_error` and
 * is tried again on the next pass; an empty `ALERT_EMAIL_TO` records
 * `recipient_missing`. A round opens one alert and sends at most one mail,
 * and a task confirmed before its mail went out is not mailed. The mail names
 * the conversion key and links `${BACK_OFFICE_URL}/accounts/enterprise?request=<uuid>`, the key without its `bo-`
 * (no link when the address is empty), and never carries the customer's email.
 *
 * Real PostgreSQL and Redis; the server's save and the worker's handler read
 * from source; the SMTP receiver is a loopback socket speaking just enough of
 * RFC 5321 for nodemailer, and it can refuse recipients with a 451.
 */

import { randomUUID } from "node:crypto";
import net from "node:net";
import fc from "fast-check";
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it, vi } from "vitest";
import type * as CoreModule from "@breatic/core";

const logs = vi.hoisted(() => ({ lines: [] as Array<{ level: string; fields: unknown; event: unknown }> }));

vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  generateText: async () => ({ text: "", steps: [], usage: { totalTokens: 0 } }),
  streamText: () => ({
    fullStream: (async function* () {})(),
    text: Promise.resolve(""),
    usage: Promise.resolve({ totalTokens: 0 }),
  }),
  stepCountIs: (_count: number) => () => false,
  tool: (config: Record<string, unknown>) => config,
}));
vi.mock("@breatic/core", async (importOriginal) => {
  const actual = await importOriginal<typeof CoreModule>();
  const record = (level: string) => (fields: unknown, event?: unknown): void => {
    logs.lines.push({ level, fields, event });
  };
  const logger = { info: record("info"), warn: record("warn"), error: record("error"), debug: record("debug"), fatal: record("fatal"), trace: record("trace"), child: () => logger };
  return { ...actual, logger };
});

import { createPgClient, fingerprint, initCore, loadLocales } from "@breatic/core";
import { save } from "@server/modules/enterprise-membership/enterprise-membership.service.js";
import { runEnterpriseRenewalStopSweep } from "@worker/handlers/enterprise-renewal-stop-sweep.js";

const ALERTS_TO = "ops-alerts@example.test";
const BACK_OFFICE = "https://back-office.example.test";

/** One mail the receiver took, or one it refused. */
interface ReceivedMail {
  recipients: string[];
  raw: string;
}

/** The loopback SMTP receiver and what it saw. */
const smtp = {
  server: null as net.Server | null,
  port: 0,
  /** When true, every RCPT is answered 451, so nodemailer's send throws. */
  refuse: false,
  accepted: [] as ReceivedMail[],
  /** Every RCPT address asked for, taken or refused. */
  asked: [] as string[],
};

/**
 * Start a receiver that speaks the minimum of SMTP nodemailer uses, with no AUTH and no STARTTLS offered.
 * @returns Once it listens on a loopback port.
 */
async function startReceiver(): Promise<void> {
  smtp.server = net.createServer((socket) => {
    let buffer = "";
    let inData = false;
    let current: ReceivedMail = { recipients: [], raw: "" };
    socket.write("220 renewal-stop-test ESMTP\r\n");
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      let end: number;
      while ((end = buffer.indexOf("\r\n")) >= 0) {
        const line = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (inData) {
          if (line === ".") {
            inData = false;
            smtp.accepted.push(current);
            current = { recipients: [], raw: "" };
            socket.write("250 2.0.0 queued\r\n");
          } else {
            current.raw += `${line.startsWith("..") ? line.slice(1) : line}\n`;
          }
          continue;
        }
        const verb = line.slice(0, 4).toUpperCase();
        if (verb === "EHLO" || verb === "HELO") socket.write("250 renewal-stop-test\r\n");
        else if (verb === "RCPT") {
          const address = /<([^>]*)>/.exec(line)?.[1] ?? "";
          smtp.asked.push(address);
          if (smtp.refuse) socket.write("451 4.3.0 try again later\r\n");
          else {
            current.recipients.push(address);
            socket.write("250 2.1.5 ok\r\n");
          }
        } else if (verb === "DATA") {
          inData = true;
          socket.write("354 go ahead\r\n");
        } else if (verb === "RSET") {
          current = { recipients: [], raw: "" };
          socket.write("250 2.0.0 ok\r\n");
        } else if (verb === "QUIT") socket.end("221 2.0.0 bye\r\n");
        else socket.write("250 2.0.0 ok\r\n");
      }
    });
    socket.on("error", () => undefined);
  });
  await new Promise<void>((resolve) => smtp.server!.listen(0, "127.0.0.1", resolve));
  smtp.port = (smtp.server.address() as net.AddressInfo).port;
}

/**
 * Decode a quoted-printable text.
 * @param text - The encoded text.
 * @returns Its UTF-8 reading.
 */
function fromQuotedPrintable(text: string): string {
  const bytes = text.replace(/=\n/g, "").replace(/=([0-9A-F]{2})/gi, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return Buffer.from(bytes, "latin1").toString("utf8");
}

/**
 * A received mail's headers and every part's body, decoded, so assertions read its words.
 * @param raw - The DATA the receiver took.
 * @returns Readable text.
 */
function readable(raw: string): string {
  const out: string[] = [];
  const lines = raw.split("\n");
  let encoding = "7bit";
  let inHeaders = true;
  let body: string[] = [];
  const flush = (): void => {
    const joined = body.join("\n");
    out.push(encoding === "base64" ? Buffer.from(joined.replace(/\s+/g, ""), "base64").toString("utf8") : encoding === "quoted-printable" ? fromQuotedPrintable(joined) : joined);
    body = [];
  };
  for (const line of lines) {
    if (line.startsWith("--")) {
      if (!inHeaders) flush();
      inHeaders = true;
      encoding = "7bit";
      continue;
    }
    if (inHeaders) {
      if (line === "") {
        inHeaders = false;
        continue;
      }
      const cte = /^content-transfer-encoding:\s*(\S+)/i.exec(line);
      if (cte) encoding = cte[1]!.toLowerCase();
      out.push(line.replace(/=\?utf-8\?([bq])\?([^?]*)\?=/gi, (_m, kind: string, text: string) =>
        kind.toLowerCase() === "b" ? Buffer.from(text, "base64").toString("utf8") : fromQuotedPrintable(text.replace(/_/g, " "))));
      continue;
    }
    body.push(line);
  }
  if (!inHeaders) flush();
  return out.join("\n");
}

let sql: ReturnType<typeof createPgClient>;

/**
 * Core selling through an unreachable billing service, mailing through the local receiver.
 * @param over - Environment values to change for one case.
 */
function initDeployment(over: Record<string, string> = {}): void {
  initCore({
    ...process.env,
    CHARGING_ENABLED: "true",
    // A selling deployment takes the billing service's calls on the internal listener.
    INTERNAL_API_ENABLED: "true",
    INTERNAL_API_SECRET: "internal-secret-current-0123456789abcdef",
    COMMERCE_API_URL: "http://127.0.0.1:9",
    COMMERCE_API_SECRET: "commerce-secret-current-0123456789abcdef",
    EMAIL_BACKEND: "smtp",
    SMTP_HOST: "127.0.0.1",
    SMTP_PORT: String(smtp.port),
    SMTP_USER: "alerts-sender@example.test",
    SMTP_PASSWORD: "unused",
    ALERT_EMAIL_TO: ALERTS_TO,
    BACK_OFFICE_URL: BACK_OFFICE,
    ...over,
  });
}

beforeAll(async () => {
  await startReceiver();
  initDeployment();
  loadLocales();
  sql = createPgClient(inject("DATABASE_URL"), { name: "enterprise-renewal-stop-alert", max: 4, prepare: false });
});

afterAll(async () => {
  await sql?.end({ timeout: 1 });
  await new Promise<void>((resolve) => (smtp.server ? smtp.server.close(() => resolve()) : resolve()));
  initCore(process.env);
});

beforeEach(() => {
  initDeployment();
  smtp.refuse = false;
  logs.lines.length = 0;
});

/**
 * Convert a fresh Pro account to enterprise through the server's save, opening its renewal stop.
 * @returns The account, its email and the conversion key.
 */
async function converted(): Promise<{ userId: string; email: string; conversionKey: string }> {
  const email = `customer-${randomUUID()}@example.test`;
  const [user] = await sql<{ id: string }[]>`insert into users (email,membership_tier) values (${email},'pro') returning id`;
  const userId = user!.id;
  const conversionKey = `bo-${randomUUID()}`;
  const body = {
    targetTier: "enterprise" as const, expiresAt: "2099-10-26T00:00:00.000Z", entryTimezone: "UTC", contractNumber: "ENT-2537-ALERT",
    limits: { team_studios: 8, projects_per_studio: 500, concurrent_editors: 30, studio_members: 200, project_members: 80, storage_bytes: 0 },
    expectedRevision: null, expectedStoredTier: "pro" as const,
  };
  const result = await save({ userId, key: conversionKey, hash: fingerprint("POST", "/internal/v1/accounts/:userId/enterprise-membership", userId, body), adminId: "admin_7", body });
  expect(result.status).toBe(200);
  if (result.status !== 200) throw new Error("the conversion was not saved");
  expect(result.body.status).toBe("applied");
  return { userId, email, conversionKey };
}

/**
 * Put a task's deadline in the past.
 * @param conversionKey - The conversion.
 */
async function pastDeadline(conversionKey: string): Promise<void> {
  await sql`update enterprise_renewal_stops set deadline_at=now() - interval '1 minute' where conversion_key=${conversionKey}`;
}

/** One task's sweep and alert columns. */
interface AlertRow {
  status: string;
  reason: string | null;
  attempt: number;
  receipt: unknown;
  alert_opened_at: Date | null;
  alert_mailed_at: Date | null;
  alert_last_error: string | null;
}

/**
 * One conversion's task.
 * @param conversionKey - The conversion.
 * @returns Its columns.
 */
async function task(conversionKey: string): Promise<AlertRow> {
  const rows = await sql<AlertRow[]>`
    select status,reason,attempt,receipt,alert_opened_at,alert_mailed_at,alert_last_error from enterprise_renewal_stops where conversion_key=${conversionKey}`;
  expect(rows).toHaveLength(1);
  return rows[0]!;
}

/**
 * The stored-state invariants of design §6.5 over every task.
 * @returns Once every row was checked.
 */
async function expectInvariants(): Promise<void> {
  const rows = await sql<AlertRow[]>`select status,reason,attempt,receipt,alert_opened_at,alert_mailed_at,alert_last_error from enterprise_renewal_stops`;
  for (const row of rows) {
    if (row.status === "needs_reconciliation") {
      expect(row.reason).not.toBeNull();
      expect(row.alert_opened_at).not.toBeNull();
    }
    if (row.status === "confirmed") expect(row.receipt).not.toBeNull();
    if (row.alert_mailed_at !== null) expect(row.alert_opened_at).not.toBeNull();
  }
}

/**
 * The mails the receiver took for one conversion.
 * @param conversionKey - The conversion.
 * @returns Their recipients and readable text.
 */
function mailsFor(conversionKey: string): Array<{ recipients: string[]; text: string }> {
  return smtp.accepted.map((m) => ({ recipients: m.recipients, text: readable(m.raw) })).filter((m) => m.text.includes(conversionKey));
}

/**
 * Whether a log line with this event was written at this level during the case.
 * @param event - The event name.
 * @param level - The level, any when left out.
 * @returns Whether it was.
 */
function logged(event: string, level?: string): boolean {
  return logs.lines.some((l) => l.event === event && (level === undefined || l.level === level));
}

describe("the deadline sweep (acceptance 6)", () => {
  it("moves an overdue pending task to needs_reconciliation for no_receipt, opens its alert and mails it", async () => {
    const { email, conversionKey } = await converted();
    await pastDeadline(conversionKey);

    await runEnterpriseRenewalStopSweep();

    const row = await task(conversionKey);
    expect(row).toMatchObject({ status: "needs_reconciliation", reason: "no_receipt", attempt: 1, alert_last_error: null });
    expect(row.alert_opened_at).not.toBeNull();
    expect(row.alert_mailed_at).not.toBeNull();
    const mails = mailsFor(conversionKey);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.recipients).toEqual([ALERTS_TO]);
    expect(mails[0]!.text).toContain(`${BACK_OFFICE}/accounts/enterprise?request=${conversionKey.slice("bo-".length)}`);
    expect(mails[0]!.text).not.toContain(`request=${conversionKey}`);
    expect(mails[0]!.text).not.toContain(email);
    expect(mails[0]!.text).not.toContain("ENT-2537-ALERT");
    expect(smtp.asked).not.toContain(email);
    expect(logged("renewal_stop_alert_mailed")).toBe(true);
    await expectInvariants();
  });

  it("leaves a task before its deadline alone", async () => {
    const { conversionKey } = await converted();
    await runEnterpriseRenewalStopSweep();
    expect(await task(conversionKey)).toMatchObject({ status: "pending", reason: null, alert_opened_at: null, alert_mailed_at: null });
    expect(mailsFor(conversionKey)).toEqual([]);
  });

  it("mails the alert a failed receipt opened", async () => {
    const { conversionKey } = await converted();
    // The row the receipt endpoint leaves for a current-round failed receipt.
    await sql`update enterprise_renewal_stops set status='needs_reconciliation', reason='billing_failed', alert_opened_at=now(), receipt_at=now(),
      receipt=${sql.json({ version: 1, outcome: "failed", decidedAt: "2027-01-01T13:22:00.000Z", subscriptions: [{ subscriptionId: "sub_1", tier: "pro", result: "failed", reason: "stripe_unavailable" }] })}
      where conversion_key=${conversionKey}`;
    const opened = (await task(conversionKey)).alert_opened_at;
    await runEnterpriseRenewalStopSweep();
    const row = await task(conversionKey);
    expect(row).toMatchObject({ status: "needs_reconciliation", reason: "billing_failed" });
    expect(row.alert_opened_at).toEqual(opened);
    expect(row.alert_mailed_at).not.toBeNull();
    expect(mailsFor(conversionKey)).toHaveLength(1);
  });
});

describe("the alert mail (acceptance 7, 8)", () => {
  it("opens one alert and sends one mail per round, however many passes run", async () => {
    const { conversionKey } = await converted();
    await pastDeadline(conversionKey);
    await runEnterpriseRenewalStopSweep();
    const first = await task(conversionKey);
    await runEnterpriseRenewalStopSweep();
    await runEnterpriseRenewalStopSweep();
    const later = await task(conversionKey);
    expect(later.alert_opened_at).toEqual(first.alert_opened_at);
    expect(later.alert_mailed_at).toEqual(first.alert_mailed_at);
    expect(mailsFor(conversionKey)).toHaveLength(1);
  });

  it("records a skipped send and mails on the next pass once mail works", async () => {
    const { conversionKey } = await converted();
    await pastDeadline(conversionKey);
    initDeployment({ EMAIL_BACKEND: "disabled" });
    await runEnterpriseRenewalStopSweep();
    const skipped = await task(conversionKey);
    expect(skipped).toMatchObject({ status: "needs_reconciliation", alert_mailed_at: null, alert_last_error: "backend_disabled" });
    expect(logged("renewal_stop_alert_mail_failed")).toBe(true);
    expect(mailsFor(conversionKey)).toEqual([]);

    initDeployment();
    await runEnterpriseRenewalStopSweep();
    const sent = await task(conversionKey);
    expect(sent.alert_opened_at).toEqual(skipped.alert_opened_at);
    expect(sent.alert_mailed_at).not.toBeNull();
    expect(sent.alert_last_error).toBeNull();
    expect(mailsFor(conversionKey)).toHaveLength(1);
  });

  it("records a send the SMTP server refused and mails on the next pass", async () => {
    const { conversionKey } = await converted();
    await pastDeadline(conversionKey);
    smtp.refuse = true;
    await runEnterpriseRenewalStopSweep();
    const refused = await task(conversionKey);
    expect(refused.alert_mailed_at).toBeNull();
    expect(refused.alert_last_error).toEqual(expect.any(String));
    expect(refused.alert_last_error).not.toBe("");
    expect(smtp.asked).toContain(ALERTS_TO);
    expect(mailsFor(conversionKey)).toEqual([]);

    smtp.refuse = false;
    await runEnterpriseRenewalStopSweep();
    const sent = await task(conversionKey);
    expect(sent.alert_mailed_at).not.toBeNull();
    expect(sent.alert_last_error).toBeNull();
    expect(mailsFor(conversionKey)).toHaveLength(1);
  });

  it("does not mail a task confirmed before its alert went out", async () => {
    const { conversionKey } = await converted();
    await pastDeadline(conversionKey);
    initDeployment({ EMAIL_BACKEND: "disabled" });
    await runEnterpriseRenewalStopSweep();
    // The late receipt confirmed it (the row the receipt endpoint leaves).
    await sql`update enterprise_renewal_stops set status='confirmed', reason=null, receipt_at=now(),
      receipt=${sql.json({ version: 1, outcome: "no_action", decidedAt: "2027-01-01T13:21:00.000Z", subscriptions: [] })}
      where conversion_key=${conversionKey}`;
    initDeployment();
    await runEnterpriseRenewalStopSweep();
    expect((await task(conversionKey)).alert_mailed_at).toBeNull();
    expect(mailsFor(conversionKey)).toEqual([]);
  });

  it("records recipient_missing and logs an error while ALERT_EMAIL_TO is empty", async () => {
    const { conversionKey } = await converted();
    await pastDeadline(conversionKey);
    initDeployment({ ALERT_EMAIL_TO: "" });
    const askedBefore = smtp.asked.length;
    await runEnterpriseRenewalStopSweep();
    expect(await task(conversionKey)).toMatchObject({ status: "needs_reconciliation", alert_mailed_at: null, alert_last_error: "recipient_missing" });
    expect(smtp.asked.length).toBe(askedBefore);
    expect(logs.lines.some((l) => l.level === "error")).toBe(true);
  });

  it("writes the alert in Chinese with the conversion time in UTC and Beijing time (design 5.5)", async () => {
    const { conversionKey } = await converted();
    await pastDeadline(conversionKey);
    await runEnterpriseRenewalStopSweep();
    const [mail] = mailsFor(conversionKey);
    // A long header is folded onto continuation lines that start with a space.
    expect(mail!.text.replace(/\n /g, "")).toContain(`Subject: 企业版转版：原订阅续费待核对（${conversionKey}）`);
    expect(mail!.text).toContain("截止时间前收款服务没有发送回执。");
    expect(mail!.text).toMatch(/企业版生效时间：\d{4}-\d{2}-\d{2}T[^（]+（UTC），[^（]+（北京时间）/);
  });

  it("skips an alert another sweep is sending, and sends it once that sweep lets go", async () => {
    const { conversionKey } = await converted();
    await pastDeadline(conversionKey);
    initDeployment({ EMAIL_BACKEND: "disabled" });
    await runEnterpriseRenewalStopSweep();
    initDeployment();
    await sql.begin(async (held) => {
      await held`select 1 from enterprise_renewal_stops where conversion_key=${conversionKey} for update`;
      await runEnterpriseRenewalStopSweep();
      expect(mailsFor(conversionKey)).toEqual([]);
    });
    await runEnterpriseRenewalStopSweep();
    expect(mailsFor(conversionKey)).toHaveLength(1);
  });

  it("logs one error per sweep for every alert waiting on a recipient", async () => {
    const a = await converted();
    const b = await converted();
    await pastDeadline(a.conversionKey);
    await pastDeadline(b.conversionKey);
    initDeployment({ ALERT_EMAIL_TO: "" });
    await runEnterpriseRenewalStopSweep();
    expect(logs.lines.filter((l) => l.level === "error")).toHaveLength(1);
    expect(logged("renewal_stop_alert_recipient_missing", "error")).toBe(true);
    for (const { conversionKey } of [a, b]) expect((await task(conversionKey)).alert_last_error).toBe("recipient_missing");
  });

  it("names the conversion without a link while BACK_OFFICE_URL is empty", async () => {
    const { conversionKey } = await converted();
    await pastDeadline(conversionKey);
    initDeployment({ BACK_OFFICE_URL: "" });
    await runEnterpriseRenewalStopSweep();
    const mails = mailsFor(conversionKey);
    expect(mails).toHaveLength(1);
    expect(mails[0]!.text).not.toContain("/accounts/enterprise?request=");
  });

  it("holds: across passes with mail sent, skipped or refused, a round mails once, only after a sent pass, to the alert address only", async () => {
    const transport = fc.constantFrom("sent", "skipped", "refused");
    await fc.assert(fc.asyncProperty(fc.array(transport, { minLength: 1, maxLength: 4 }), async (passes) => {
      const { email, conversionKey } = await converted();
      await pastDeadline(conversionKey);
      let opened: Date | null = null;
      let mailed = false;
      for (const pass of passes) {
        initDeployment(pass === "skipped" ? { EMAIL_BACKEND: "disabled" } : {});
        smtp.refuse = pass === "refused";
        await runEnterpriseRenewalStopSweep();
        const row = await task(conversionKey);
        opened ??= row.alert_opened_at;
        expect(row.alert_opened_at).toEqual(opened);
        if (pass === "sent") mailed = true;
        expect(row.alert_mailed_at !== null).toBe(mailed);
        if (mailed) expect(row.alert_last_error).toBeNull();
        else expect(row.alert_last_error).toEqual(pass === "skipped" ? "backend_disabled" : expect.any(String));
        await expectInvariants();
      }
      smtp.refuse = false;
      const mails = mailsFor(conversionKey);
      expect(mails).toHaveLength(mailed ? 1 : 0);
      for (const m of mails) expect(m.recipients).toEqual([ALERTS_TO]);
      expect(smtp.asked).not.toContain(email);
    }), { numRuns: 6 });
  });
});
