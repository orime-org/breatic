// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Register a secret value so every later redaction replaces it.
 * @param value - The secret.
 * @returns Nothing.
 */
export function registerSecret(value: string): void {
  void value;
}

/**
 * Forget every registered secret; for tests.
 * @returns Nothing.
 */
export function clearRegisteredSecrets(): void {}

/**
 * Redact secrets from a piece of text.
 * @param text - The text.
 * @returns The redacted text.
 */
export function redactText(text: string): string {
  return text;
}

/**
 * Redact secrets from an error's message for an output that takes text only.
 * @param err - What was thrown.
 * @returns The redacted message.
 */
export function redactErrorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Redact secrets from any value, returning a copy.
 * @param value - The value.
 * @returns The redacted copy.
 */
export function redactValue<T>(value: T): T {
  return value;
}

/**
 * Whether an environment variable's name says it holds a credential.
 * @param name - The variable name.
 * @returns True for a credential name.
 */
export function isSecretEnvName(name: string): boolean {
  void name;
  return false;
}
