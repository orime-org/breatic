// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * What the desktop client's preload exposes to the web app as
 * `window.breaticDesktop` (inner#2041). The preload implements it and the web app
 * calls it, so both sides read this one declaration.
 */

import type { LocalAskOption, LocalComputer, LocalFailureReason, LocalLentTool } from "@shared/schemas/local-agent.js";

/** The code the browser handed back, with the verifier the client kept. */
export interface BrowserSignInResult {
  code: string;
  verifier: string;
}

/** One download in the client's list for this run. */
export type DesktopDownload =
  | { id: string; name: string; state: "progressing"; received: number; total: number }
  | { id: string; name: string; state: "completed"; folder: string }
  | { id: string; name: string; state: "failed" }
  /** Finished, but its file was moved or deleted since (found when the user asked to show it). */
  | { id: string; name: string; state: "missing" };

/** This run's downloads, newest first, and whether the Downloads panel is open. */
export interface DesktopDownloadList {
  open: boolean;
  items: DesktopDownload[];
}

/** What a program does on the computer, in the kinds the chat names. */
export type LocalToolKind = "command" | "write" | "read" | "web" | "plan" | "other";

/** What the program of a run does, whichever program it is (inner#2487). */
export type LocalRunEvent =
  /** More of a piece of the reply or of its thinking. */
  | { kind: "text" | "thinking"; block: string; text: string }
  /** It uses a tool of its own: a command, the files it touches, a web address. */
  | { kind: "tool"; id: string; tool: LocalToolKind; detail: string }
  | { kind: "tool_end"; id: string; output: string; failed: boolean }
  /** It asks to touch something outside the Project's folder or to run a command, and waits. */
  | { kind: "ask"; id: string; title: string; options: LocalAskOption[] }
  /** It calls a tool it is lent, and waits. */
  | { kind: "call"; id: string; name: string; input: unknown }
  /** It gave the call up. */
  | { kind: "call_gone"; id: string }
  | { kind: "done" }
  /** `program` is the name of the program that ran it, if one was chosen. */
  | { kind: "failed"; reason: LocalFailureReason; said?: string; program?: string };

/** A program that can run local Agents. */
export interface DesktopAgentProgram {
  id: string;
  name: string;
  /** The address of its mark, a drawing in one colour. */
  icon?: string;
  /** Whether it is on this computer. */
  found: boolean;
}

/** How a program stands on this computer. */
export type DesktopProgramState =
  | { state: "missing" }
  /** It is here, in a version that does not keep to the Project's folder. */
  | { state: "outdated" }
  /** `percent` of the download, when its size is known. */
  | { state: "installing"; percent: number | null }
  /** `methods` are the ways it offers; none when there is just the one. */
  | { state: "signed_out"; methods: Array<{ id: string; name: string }> }
  | { state: "signing_in" }
  | { state: "ready" }
  /** Linux lacks what it needs; `command` mends that. */
  | { state: "needs_packages"; command: string }
  /** `step` is what to try again, `method` the way to sign in that was picked. */
  | { state: "failed"; said: string; step: "install" | "sign_in"; method?: string };

/** Where the local Agents of a Project work on this computer. */
export interface DesktopProjectFolder {
  path: string;
  /** The path as the user reads it, their home folder written short. */
  shown: string;
  /** It was moved or deleted since. */
  missing: boolean;
  /** False while the Project has none: `path` is where it will be made. */
  made: boolean;
}

/** A Project of the signed-in user, whose folder this computer keeps. */
export interface DesktopProject {
  userId: string;
  projectId: string;
  name: string;
}

/** What the app's pages may do about local Agents on this computer. */
export interface DesktopLocalAgents {
  computer(): Promise<LocalComputer>;
  programs(): Promise<DesktopAgentProgram[]>;
  programState(id: string): Promise<DesktopProgramState>;
  /** Install a program or sign in to it; how it goes is read with `programState`. */
  prepare(id: string, step: "install" | "sign_in", method?: string): Promise<void>;
  cancelPreparing(id: string): Promise<void>;
  /** The program all local Agents on this computer run with. */
  chosen(): Promise<{ id: string; name: string } | null>;
  choose(id: string): Promise<void>;
  /** Hear that any of the above changed, with the program when it is how one stands; returns the unsubscribe. */
  onChanged(listener: (program?: string) => void): () => void;
  /** A Project's folder. */
  folder(project: DesktopProject): Promise<DesktopProjectFolder>;
  /** Make the folder the Project gets by itself; one that has a folder keeps it. */
  makeFolder(project: DesktopProject): Promise<void>;
  /** Show the folder, made now when there is none yet; false when it is missing. */
  openFolder(project: DesktopProject): Promise<boolean>;
  /** Have the user pick the folder in the system's dialog. */
  chooseFolder(project: DesktopProject): Promise<"chosen" | "refused" | "canceled">;
  /** Copy files the user picked or dropped into the folder; answers with their paths in it. */
  giveFiles(project: DesktopProject, files: File[]): Promise<string[]>;
  /** Who is signed in; the hidden page that runs local Agents is open while someone is. */
  signedIn(userId: string | null): Promise<void>;
}

/** A turn for the program of a local Agent. */
export interface LocalRunStart {
  runId: string;
  conversationId: string;
  turnIndex: number;
  project: DesktopProject;
  instructions: string;
  text: string;
  history?: string;
  tools: LocalLentTool[];
}

/** What a call of one of our tools came to, as its program reads it. */
export interface LocalToolResult {
  text: string;
  error?: boolean;
  /** A PNG to look at beside the words, in base64. */
  png?: string;
}

/** What only the hidden page that runs local Agents may do. */
export interface DesktopAgentHost {
  /** The page has loaded: what an earlier one left running is ended. */
  ready(): Promise<void>;
  /** Start a program on a turn; answers whether it can be told more while it works. */
  start(run: LocalRunStart): Promise<{ hears: boolean }>;
  /** Tell a program more; false when it is too late. */
  say(runId: string, text: string): Promise<boolean>;
  stop(runId: string): Promise<void>;
  answer(runId: string, askId: string, option: LocalAskOption): Promise<void>;
  toolResult(runId: string, callId: string, result: LocalToolResult): Promise<void>;
  /** Put a file the user attached elsewhere into the Project's folder, a piece at a time; the last answers with its path in it. */
  giveBytes(project: DesktopProject, file: { id: string; name: string; last: boolean }, bytes: Uint8Array | null): Promise<string | null>;
  /** Put a file of the Project's folder into a file input of the page; false when the path is not one. */
  fillFileInput(runId: string, path: string, inputId: string): Promise<boolean>;
  onEvent(listener: (runId: string, event: LocalRunEvent) => void): () => void;
}

/** The desktop client's bridge; absent in a browser. */
export interface DesktopBridge {
  /** `process.platform` of the machine the client runs on. */
  readonly platform: string;
  /** The name the client goes by on this machine, a partner build's own; absent from an older client. */
  readonly productName?: string;
  /** Open the system browser on `/desktop/sign-in`, carrying the referral code when there is one. */
  signInWithBrowser(referralCode: string | null): Promise<void>;
  /** Forget the sign-in waiting for the browser; a code that arrives later is ignored. */
  cancelBrowserSignIn(): Promise<void>;
  /** Whether a sign-in started in this client is still waiting for the browser. */
  isBrowserSignInPending(): Promise<boolean>;
  /** Take the result that has arrived, once; null when none has. */
  takeBrowserSignInResult(): Promise<BrowserSignInResult | null>;
  /** Hear that a result has arrived; returns the unsubscribe. */
  onBrowserSignInResult(listener: () => void): () => void;
  /** This run's downloads and whether the Downloads panel is open. */
  listDownloads(): Promise<DesktopDownloadList>;
  /** Hear that the download list changed (the notice carries nothing; read it again); returns the unsubscribe. */
  onDownloadsChanged(listener: () => void): () => void;
  /** Close the Downloads panel: finished rows go, running ones stay. */
  dismissDownloads(): Promise<void>;
  /** Show a finished download's file in its folder, or mark its row as moved or deleted when the file is gone. */
  revealDownload(id: string): Promise<void>;
  /** Local Agents (inner#2487); absent from an older client. */
  readonly localAgents?: DesktopLocalAgents;
  /** Refused outside the hidden page that runs local Agents. */
  readonly agentHost?: DesktopAgentHost;
}

/**
 * A reverse domain name (RFC 8252 §7.1): lower case, at least one dot. A
 * website can register a protocol handler only for `web+…` schemes and the
 * browsers' safelists, and none of those has a dot.
 */
const REVERSE_DOMAIN = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/;

/**
 * Whether a scheme may carry a desktop sign-in code: one no website can claim.
 * The server's deployment setting and the brand a client is built for both
 * pass through this rule (inner#2041, design §8.3).
 * @param scheme - The scheme, without `://`.
 * @returns True for a reverse domain name.
 */
export function isDesktopAppScheme(scheme: string): boolean {
  return REVERSE_DOMAIN.test(scheme);
}

/**
 * The address the browser page opens to hand a code to a desktop build.
 * @param scheme - The build's scheme, a reverse domain name.
 * @returns `{scheme}://sign-in`.
 */
function desktopSignInLink(scheme: string): string {
  return `${scheme}://sign-in`;
}

/** 32 bytes in base64url without padding (43 characters): a SHA-256 challenge or a one-time handoff code. */
export const BASE64URL_32_BYTES = /^[A-Za-z0-9_-]{43}$/;

/**
 * The link the browser page opens to hand a code back to a desktop build.
 * @param scheme - The build's scheme.
 * @param code - The one-time code.
 * @param challenge - The challenge the build sent, so it can match its own sign-in.
 * @returns The link.
 */
export function desktopSignInReturn(scheme: string, code: string, challenge: string): string {
  return `${desktopSignInLink(scheme)}?${new URLSearchParams({ code, challenge }).toString()}`;
}

/**
 * Read a sign-in return link on a build's scheme.
 * @param link - The link as the system delivered it.
 * @param scheme - The build's scheme.
 * @returns The code and challenge, or null when it is not a well-formed return link on that scheme.
 */
export function parseDesktopSignInReturn(link: string, scheme: string): { code: string; challenge: string } | null {
  const base = desktopSignInLink(scheme);
  if (!link.startsWith(`${base}?`)) return null;
  const params = new URLSearchParams(link.slice(base.length + 1));
  const code = params.get("code");
  const challenge = params.get("challenge");
  if (!code || !challenge || !BASE64URL_32_BYTES.test(code) || !BASE64URL_32_BYTES.test(challenge)) return null;
  return { code, challenge };
}
