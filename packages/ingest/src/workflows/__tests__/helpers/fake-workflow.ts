// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: AGPL-3.0-only

/**
 * A stand-in for a Workflows binding (#1532 design 4.6, 4.8).
 *
 * What the routes do with a binding is ours: which id they create, what they
 * pass, how they read a status, which step they restart from and what they
 * answer when the platform refuses. So the route tests replace the binding
 * with this object, which keeps the platform behaviours the design relies on
 * (`platform-workflow.test.ts` checks `get`, restart and terminate against a
 * real binding in workerd):
 * - creating an id that already exists fails with code 10405
 *   ("instance.already_exists");
 * - `get` of an id that does not exist fails ("instance.not_found");
 * - `terminate()` of an errored, terminated or complete instance throws
 *   (workers-api: "If it is errored, terminated or complete, an error will be
 *   thrown").
 *
 * Under the test pool's Workflows, `get` of an unknown id rejects with the
 * message `instance.not_found`, and `terminate()` of an ended instance with
 * `(instance.cannot_terminate) Cannot terminate instance since its on a finite
 * state`; the stand-in carries the code and the name of each.
 */

import { vi } from "vitest";

/** The statuses Workflows reports. */
export type FakeStatus =
  | "queued"
  | "running"
  | "paused"
  | "errored"
  | "terminated"
  | "complete"
  | "waiting"
  | "waitingForPause"
  | "unknown";

/** One instance this stand-in holds. */
export interface FakeInstance {
  id: string;
  params: unknown;
  state: { status: FakeStatus; output?: unknown; error?: { name: string; message: string } };
  restart: ReturnType<typeof vi.fn>;
  terminate: ReturnType<typeof vi.fn>;
  status: () => Promise<{ status: FakeStatus; output?: unknown; error?: { name: string; message: string } }>;
  sendEvent: ReturnType<typeof vi.fn>;
}

/** What one create asked for. */
export interface CreateCall {
  id?: string;
  params?: unknown;
  retention?: unknown;
}

/** A stand-in binding and what reached it. */
export interface FakeWorkflow {
  /** The object to put on `env`. */
  binding: unknown;
  /** Every create, whether through `create` or `createBatch`, in order. */
  created: CreateCall[];
  /** Instances by id. */
  instances: Map<string, FakeInstance>;
  /** When set, the next create rejects with it instead of creating. */
  failNextCreate: Error | null;
  /** When set, every `get` rejects with it, whether or not the id exists. */
  failGet: Error | null;
  /**
   * Put an instance in place as if it had been created earlier.
   * @param id - Its id.
   * @param state - Its status, and its output when complete.
   * @returns The instance.
   */
  seed: (id: string, state: FakeInstance["state"]) => FakeInstance;
}

/**
 * What the platform fails a create with when the id is taken.
 * @returns The error.
 */
export function alreadyExists(): Error {
  return Object.assign(
    new Error("instance.already_exists: (10405) an instance with this id already exists"),
    { code: 10405 },
  );
}

/**
 * What the platform fails a `get` with when there is no such instance.
 * @returns The error.
 */
export function notFound(): Error {
  return new Error("instance.not_found");
}

/**
 * A creation failure that is neither "already exists" nor ours: the rate
 * limit (HTTP 429) or a transient Workflows error.
 * @returns The error.
 */
export function rateLimited(): Error {
  return Object.assign(new Error("Too many requests (429)"), { code: 429 });
}

/**
 * A `get` failure that is not "not found": the platform could not answer.
 * @returns The error.
 */
export function workflowsUnavailable(): Error {
  return new Error("internal error: Workflows is temporarily unavailable");
}

/** Statuses `terminate()` refuses. */
const ENDED: ReadonlySet<FakeStatus> = new Set(["errored", "terminated", "complete"]);

/**
 * A fresh stand-in Workflows binding.
 * @returns The binding and what reached it.
 */
export function fakeWorkflow(): FakeWorkflow {
  const instances = new Map<string, FakeInstance>();
  const created: CreateCall[] = [];
  const fake: FakeWorkflow = {
    binding: null,
    created,
    instances,
    failNextCreate: null,
    failGet: null,
    seed: (id, state) => {
      const instance: FakeInstance = {
        id,
        params: undefined,
        state,
        restart: vi.fn(() => {
          instance.state = { status: "running" };
          return Promise.resolve();
        }),
        terminate: vi.fn(() => {
          if (ENDED.has(instance.state.status)) {
            return Promise.reject(new Error("(instance.cannot_terminate) Cannot terminate instance since its on a finite state"));
          }
          instance.state = { status: "terminated" };
          return Promise.resolve();
        }),
        status: () => Promise.resolve({ ...instance.state }),
        sendEvent: vi.fn(() => Promise.resolve()),
      };
      instances.set(id, instance);
      return instance;
    },
  };

  const createOne = (options: CreateCall): FakeInstance => {
    created.push(options);
    if (fake.failNextCreate !== null) {
      const err = fake.failNextCreate;
      fake.failNextCreate = null;
      throw err;
    }
    const id = options.id ?? crypto.randomUUID();
    if (instances.has(id)) throw alreadyExists();
    const instance = fake.seed(id, { status: "queued" });
    instance.params = options.params;
    return instance;
  };

  fake.binding = {
    create: (options: CreateCall = {}): Promise<FakeInstance> => {
      try {
        return Promise.resolve(createOne(options));
      } catch (err) {
        return Promise.reject(err);
      }
    },
    createBatch: (batch: CreateCall[]): Promise<FakeInstance[]> => {
      try {
        return Promise.resolve(batch.map(createOne));
      } catch (err) {
        return Promise.reject(err);
      }
    },
    get: (id: string): Promise<FakeInstance> => {
      if (fake.failGet !== null) return Promise.reject(fake.failGet);
      const instance = instances.get(id);
      return instance === undefined ? Promise.reject(notFound()) : Promise.resolve(instance);
    },
  };
  return fake;
}

/**
 * The instance id the design derives from a key: the prefix, `_`, and the
 * first 40 hex characters of the key's SHA-256 (design 4.8). Computed here
 * rather than imported so the oracle is independent of the code under test.
 * @param prefix - `up`, `ft`, `pk` or `ai`.
 * @param key - The storage key, or the task id for `ai`.
 * @returns The instance id.
 */
export async function expectedInstanceId(prefix: string, key: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  const hex = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
  return `${prefix}_${hex.slice(0, 40)}`;
}
