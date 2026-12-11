// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0
import { AST_NODE_TYPES, type TSESTree } from "@typescript-eslint/utils";
import { createRule } from "#rules/create-rule";
import { isLoggerLevelAccess } from "#rules/logger-shape";

/**
 * The two ways a logger is constructed here.
 *
 * Not stylistic alternatives: collab builds a named child and worker
 * initialises the shared one. The third idiom — server calling a level on
 * the default logger — is a call on an existing one rather than a
 * construction, so it is recognised through `isLoggerLevelAccess`, imported
 * above from the shared logger shape.
 */
const LOGGER_FACTORY = new Set(["createLogger", "initLogger"]);

/** The call that puts /healthz on the air. */
const HEALTH_SERVER = "startHealthServer";

/** The two process events a service entry handles itself. */
const CRASH_EVENTS = ["uncaughtException", "unhandledRejection"] as const;

/**
 * The event a `process.on("<event>", ...)` call registers for.
 * @param node - A call.
 * @returns The event name, or undefined for any other call.
 */
function processEventOf(node: TSESTree.CallExpression): string | undefined {
  const callee = node.callee;
  if (
    callee.type !== AST_NODE_TYPES.MemberExpression ||
    callee.object.type !== AST_NODE_TYPES.Identifier ||
    callee.object.name !== "process" ||
    callee.property.type !== AST_NODE_TYPES.Identifier ||
    callee.property.name !== "on"
  ) return undefined;
  const event = node.arguments[0];
  return event?.type === AST_NODE_TYPES.Literal && typeof event.value === "string" ? event.value : undefined;
}

/**
 * Long-running services wire a logger and a health endpoint.
 *
 * A service whose logger is never wired fails quietly, which is the worst
 * way to fail: collab ran for a fortnight with dead file logging and the
 * only symptom anybody saw was a stuck "session invalid" banner, turning a
 * recoverable connection fault into an undiagnosable one. A missing
 * /healthz is the same shape of problem — a drifted connection keeps
 * reading as healthy, so nothing replaces the instance.
 *
 * This asserts the wiring exists in source, not that anything is emitted at
 * runtime; that is what smoke tests cover. Stopping a wire from being
 * deleted unnoticed is the whole job, and it is a real and cheap regression
 * class to catch.
 *
 * Requires a CALL, where the guard it replaces matched text. Measured on
 * that guard: a file containing only `import { startHealthServer } from
 * "@breatic/core";` satisfied it — an import is not a wire, and a refactor
 * that removed the call while leaving the import tidy would have passed.
 *
 * A crash is the third wire (inner#2244): an entry that does not handle
 * `uncaughtException` and `unhandledRejection` itself leaves the error to
 * Node or the error-monitoring SDK, which print it to stderr as itself, a
 * query's parameters or a Redis command's arguments included, around the
 * logger that would have redacted them.
 *
 * The other half of this invariant cannot live in a rule. If an entry file
 * is deleted or renamed, no file gets linted and a rule has nothing to say;
 * that the three entries exist is asserted by the repo-wide checks.
 */
export const serviceObservability = createRule<
  [],
  "noLogger" | "noHealthServer" | "noCrashHandler"
>({
  name: "service-observability",
  meta: {
    type: "problem",
    docs: {
      description: "Service entries wire a logger, a health server and crash handlers",
    },
    schema: [],
    messages: {
      noLogger:
        "This service entry never calls a logger. A service whose logging is not wired fails silently — collab ran a fortnight that way and the only symptom was an undiagnosable banner. Call createLogger, initLogger, or a level on the shared logger.",
      noCrashHandler:
        "This service entry does not handle both process.on(\"uncaughtException\") and process.on(\"unhandledRejection\"). Left to Node or the SDK, a crash prints its raw error to stderr, secrets included; log it through the logger and exit.",
      noHealthServer: `This service entry never calls ${HEALTH_SERVER}(). Without /healthz a drifted connection keeps reading as healthy, so nothing replaces the instance.`,
    },
  },
  defaultOptions: [],
  create(context) {
    let hasLogger = false;
    let hasHealthServer = false;
    const crashEvents = new Set<string>();

    return {
      CallExpression(node: TSESTree.CallExpression): void {
        const event = processEventOf(node);
        if (event !== undefined) crashEvents.add(event);
        const callee = node.callee;
        if (callee.type === AST_NODE_TYPES.Identifier) {
          if (LOGGER_FACTORY.has(callee.name)) hasLogger = true;
          if (callee.name === HEALTH_SERVER) hasHealthServer = true;
          return;
        }
        if (
          callee.type === AST_NODE_TYPES.MemberExpression &&
          callee.property.type === AST_NODE_TYPES.Identifier
        ) {
          if (callee.property.name === HEALTH_SERVER) hasHealthServer = true;
          if (isLoggerLevelAccess(callee)) hasLogger = true;
        }
      },

      "Program:exit"(node: TSESTree.Program): void {
        if (!hasLogger) context.report({ node, messageId: "noLogger" });
        if (!hasHealthServer) {
          context.report({ node, messageId: "noHealthServer" });
        }
        if (!CRASH_EVENTS.every((name) => crashEvents.has(name))) {
          context.report({ node, messageId: "noCrashHandler" });
        }
      },
    };
  },
});
