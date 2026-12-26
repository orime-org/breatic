// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * A local Agent (inner#2487): one that runs on its user's own computer, with
 * the program they chose there. The desktop client's page takes its work from
 * the server, sends the run's frames up as they come and says how it ended;
 * these are the shapes the two exchange.
 */
import { z } from "zod";

/** Where an Agent runs. */
export const AGENT_RUNS_ON = ["online", "local"] as const;
export type AgentRunsOn = (typeof AGENT_RUNS_ON)[number];

/** One of the user's computers: the id its client made up on first start, and the name the system gives it. */
export const localComputerSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(1).max(255),
});
export type LocalComputer = z.infer<typeof localComputerSchema>;

/** Why a local run could not go on, as the reply keeps it. */
export const LOCAL_FAILURE_REASONS = ["local_quota", "local_signed_out", "local_folder_missing", "local_no_program", "local_program_failed"] as const;
export type LocalFailureReason = (typeof LOCAL_FAILURE_REASONS)[number];

/** The frame of a program asking to touch a file outside the Project's folder. */
export const LOCAL_ASK_DATA_PART = "data-local-ask";

/** The frame of the user's answer to it, written by the server. */
export const LOCAL_ANSWER_DATA_PART = "data-local-answer";

/** What a user may answer; a program that cannot remember an answer does not offer `always`. */
export const LOCAL_ASK_OPTIONS = ["once", "always", "deny"] as const;
export type LocalAskOption = (typeof LOCAL_ASK_OPTIONS)[number];

/** What a program asks. */
export const localAskSchema = z.object({
  title: z.string().min(1).max(4000),
  options: z.array(z.enum(LOCAL_ASK_OPTIONS)).min(1),
});
export type LocalAsk = z.infer<typeof localAskSchema>;

/** The id of an ask, made up by the client. */
const askIdSchema = z.string().min(1).max(200);

/** One of the user's answers. */
export interface LocalAnswer {
  askId: string;
  option: LocalAskOption;
}

/** Query of `GET /local-agent/events`; the runs the client still works on come as repeated `run`s. */
export const localEventsQuerySchema = z.object({
  computer_id: localComputerSchema.shape.id,
  computer_name: localComputerSchema.shape.name,
  /** The client's own id for this connection. */
  connection: z.string().uuid(),
  run: z.union([z.string().uuid().transform((one) => [one]), z.array(z.string().uuid())]).default([]),
  /** The user changed what may have made runs fail, so what waits after a failure is work again. */
  mended: z.literal("1").optional().transform((said) => said === "1"),
});

/** Body of `POST /local-agent/presence`: the client that listens on a connection is still there. */
export const localPresenceSchema = localEventsQuerySchema.pick({ computer_id: true, connection: true });

/** What the client hears on that stream. */
export type LocalAgentEvent =
  /** Everything before the stream opened is settled. */
  | { type: "ready" }
  /** An Agent on this computer has work to take. */
  | { type: "work"; conversationId: string; projectId: string }
  /** A run on this computer has a stop, an answer or a message to fetch: send its next frames. */
  | { type: "signal"; runId: string };

/** Body of `POST /local-agent/runs`: a computer takes an Agent's waiting work. */
export const localRunTakeSchema = z.object({
  conversation_id: z.string().uuid(),
  computer_id: localComputerSchema.shape.id,
});

/** One message for the program. */
export interface LocalRunMessage {
  id: string;
  /** What the program is told. */
  text: string;
  /** What the user attached, for the client to put in the Project's folder. */
  files: Array<{ name: string; url: string }>;
}

/** Body of `POST /local-agent/runs/:id/messages`: the messages of the run the client has, so one whose answer was lost comes again. */
export const localRunMessagesSchema = z.object({ have: z.array(z.string().uuid()) });

/** One of the server's tools a run is lent, as its program is told of it. */
export interface LocalLentTool {
  name: string;
  description: string;
  /** The JSON schema of its arguments. */
  inputSchema: unknown;
}

/** What taking work answers. */
export type LocalRunTaken =
  | {
    status: "start";
    runId: string;
    /** What the Project is called, which its new folder is named after. */
    projectName: string;
    turnIndex: number;
    messages: LocalRunMessage[];
    /** Who the Agent is and how it works, as it stands now. */
    instructions: string;
    /** What was said before this turn, for a program with no session that holds it; absent on the first turn. */
    history?: string;
    tools: LocalLentTool[];
  }
  | { status: "running" | "idle" };

/** Body of `POST /local-agent/runs/:id/frames`: a run's next batch, numbered from 1. */
export const localRunFramesSchema = z.object({
  seq: z.number().int().positive(),
  chunks: z.array(z.record(z.string(), z.unknown())),
  /** The answers the client has handed to its program. */
  handled: z.array(askIdSchema).default([]),
});

/** What a batch answers, which is how a client learns of anything at all. */
export interface LocalRunState {
  /** The batch the server is missing. */
  next: number;
  /** The user stopped the run. */
  stop: boolean;
  /** The user's answers the program has not been handed. */
  answers: LocalAnswer[];
  /** How many messages wait for the run. */
  waiting: number;
}

/** Body of `POST /local-agent/runs/:id/answers`. */
export const localRunAnswerSchema = z.object({ ask_id: askIdSchema, option: z.enum(LOCAL_ASK_OPTIONS) });

/** Body of `POST /local-agent/runs/:id/finish`. */
export const localRunFinishSchema = z.discriminatedUnion("exit", [
  z.object({ exit: z.literal("completed") }),
  z.object({ exit: z.literal("stopped") }),
  z.object({
    exit: z.literal("failed"),
    reason: z.enum(LOCAL_FAILURE_REASONS),
    /** The program's own words. */
    said: z.string().max(2000).optional(),
    /** The program's name: another may be chosen by the time this is read. */
    program: z.string().max(200).optional(),
  }),
]);

/** Body of `PUT /local-agent/conversations/:id/computer`. */
export const localComputerBodySchema = z.object({ computer: localComputerSchema });
