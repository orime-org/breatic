// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * 给目录测试注入一个想要的 provider key 环境。
 *
 * 存在的理由：#1951 之后目录一律按 provider 可用性过滤，没有例外。CI 跑单测
 * 时一个 provider key 都不设（`.github/workflows/ci.yml` 只给数据库和 Redis），
 * 于是目录在那里是空的 —— 而好几个测试要从真实目录里捞一个模型来验，捞不到
 * 就走「没什么可验的」分支提前退出。那些断言从此在 CI 上不执行，而测试照绿。
 *
 * 所以依赖「目录里有东西」的测试得自己把这个前提说出来，不能指望跑它的那台
 * 机器恰好配了 key。
 */

import { getRawEnvVar, initCore } from "@breatic/core";
import { createProvider } from "@breatic/provider";
import { initProvider } from "../../provider/instance.js";
import { readProviderConfig } from "../../provider/provider-config-loader.js";

import { getModelCatalog, resetModelCatalog } from "../model-catalog.js";

let shippedConfig: ReturnType<typeof readProviderConfig> | undefined;

/** A loopback address nothing listens on: the exclusive gateway's prices are read there and never answered. */
const NO_GATEWAY = "http://127.0.0.1:9/v1";

/** A bucket none of a case's addresses is in: a run's files are asked of it by address, and none is found to be ours. */
const NO_STORE = {
  R2_BUCKET: "test", R2_ACCESS_KEY: "test", R2_SECRET_KEY: "test", R2_S3_ENDPOINT: "http://127.0.0.1:9", UPLOAD_BASE_URL: "https://store.invalid",
};

/**
 * The shipped provider configuration, parsed once per test process: the files do not change during a run, and
 * parsing every yaml again before each case made the catalog suites several times slower. The exclusive gateway in it
 * is the production one, so it is pointed at a loopback port nothing answers: a case with its key reads no price.
 * @returns The configuration `readProviderConfig` reads.
 */
function providerConfig(): ReturnType<typeof readProviderConfig> {
  if (shippedConfig === undefined) {
    const read = readProviderConfig();
    const upstreams = Object.fromEntries(Object.entries(read.upstreams).map(([name, upstream]) => [name, upstream.exclusive === true ? { ...upstream, base_url: NO_GATEWAY } : upstream]));
    shippedConfig = { ...read, upstreams };
  }
  return shippedConfig;
}

/**
 * The key variable of every upstream provider's configuration names, read from that configuration rather than a list
 * written here: an upstream added there would be missed by a written list, and its models would read as unconfigured.
 * @returns Every upstream's `key_env`, once each.
 */
export function allProviderKeyNames(): string[] {
  return [...new Set(Object.values(providerConfig().upstreams).map((upstream) => upstream.key_env))];
}

/**
 * The key variable of every upstream a direct deployment reaches: all of them but the exclusive gateway's, whose key
 * sends every run to the gateway alone (inner#2339). A case about the gateway names its key itself.
 * @returns Every non-exclusive upstream's `key_env`, once each.
 */
export function directProviderKeyNames(): string[] {
  return [...new Set(Object.values(providerConfig().upstreams).filter((upstream) => upstream.exclusive !== true).map((upstream) => upstream.key_env))];
}

/**
 * 只让这些 provider 配着 key，其余全部清空，然后清掉目录缓存。
 *
 * 传空数组就是「一个 key 都没配」。其余环境变量原样保留，因为 core 的 schema
 * 还要校验数据库和 Redis 那些。
 * @param configured - 要保留成非空的 key 名。
 * @param extra - Other variables this case sets, such as `CREDIT_MULTIPLIER`.
 */
export function useEnvWithKeys(configured: readonly string[], extra: Readonly<Record<string, string>> = {}): void {
  const env: Record<string, string | undefined> = { ...process.env, ...NO_STORE, ...extra };
  for (const name of allProviderKeyNames()) {
    env[name] = configured.includes(name) ? "test-key" : "";
  }
  initCore(env);
  rebuildProvider();
  resetModelCatalog();
}

/**
 * This process's provider again, reading the environment just set. Built here and handed over: a test catalog is
 * not one provider's configuration binds, and binding the shipped catalog is provider's own tests' to check.
 */
function rebuildProvider(): void {
  initProvider(createProvider({ config: providerConfig(), keyOf: getRawEnvVar, llmMaxRetries: 0, cleanText: (text) => text }));
}

/**
 * 让每个 provider 都配着 key —— 即「目录里所有模型都可用」。
 *
 * 要从真实目录里捞模型来验的测试用它开场，这样跑在哪台机器上都一样，不受那台
 * 机器配了哪些 key 影响。
 *
 * **它自己验一次**：配上全部 key 之后目录仍然是空的，就当场抛错。不验的话这个
 * 函数只是把前提说出口，而说出口挡不住它失效 —— 调用方那些「捞不到模型就提前
 * 退出」的分支照样静默走掉，断言一句不执行而测试全绿，正是它要关掉的那个洞。
 * @throws {Error} 配齐 key 后目录仍为空（yaml 读取或 key 名解析出了问题）。
 */
export function useFullCatalog(): void {
  const keys = directProviderKeyNames();
  useEnvWithKeys(keys);
  if (getModelCatalog().total === 0) {
    throw new Error(
      `useFullCatalog: 配齐 ${keys.length} 个 provider key 之后目录仍然是空的，` +
        `依赖它的断言会静默不执行。设过的变量：${keys.join(", ")}`,
    );
  }
}

/** 把 core 的配置和目录缓存还回进程自己的环境。 */
export function restoreProcessEnv(): void {
  initCore(process.env);
  rebuildProvider();
  resetModelCatalog();
}
