// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * The one place a Durable Object stub is built.
 *
 * The runtime resends a failed Durable Object call on its own, up to five
 * attempts by default. Every caller here already sits under one retry layer
 * (a Workflow step's `STEP_RETRIES`, a source's announcement retries, or the
 * worker service that called the route), and a second layer multiplies the
 * sends (root AGENTS.md#graceful-shutdown), so the platform's is turned off.
 */

/** Stub options with the platform's retries off. */
const NO_PLATFORM_RETRY = { retry: { maxRetries: 0 } } as const;

/**
 * The stub of the object a name addresses.
 * @param namespace - The binding.
 * @param name - The object's name.
 * @returns Its stub.
 */
export function stubNamed<T extends Rpc.DurableObjectBranded | undefined>(
  namespace: DurableObjectNamespace<T>,
  name: string,
): DurableObjectStub<T> {
  return namespace.get(namespace.idFromName(name), NO_PLATFORM_RETRY);
}

/**
 * The stub of the object an id string (from `DurableObjectId.toString()`) addresses.
 * @param namespace - The binding.
 * @param id - The id string.
 * @returns Its stub.
 * @throws {TypeError} When the string is not an id of this namespace.
 */
export function stubWithId<T extends Rpc.DurableObjectBranded | undefined>(
  namespace: DurableObjectNamespace<T>,
  id: string,
): DurableObjectStub<T> {
  return namespace.get(namespace.idFromString(id), NO_PLATFORM_RETRY);
}
