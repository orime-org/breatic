// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it } from 'vitest';

import { LOCALE_CATALOGS, readPath } from '@web/test-utils/locale-catalogs';

// 生成面板在「这里本该有反馈」时说的每一句话。它们的共同点是：缺哪个语种，
// 那个语种的用户就只剩一片空白或一次静默 —— 而这正是这几句存在的理由。
// 起于 #1950 片6 的两句（`refuseInsertNoPrompt` 和当时叫 `videoPromptNotUsed`
// 的那句），#1966 新增 `catalogOffline` 并把那句改名成 `promptNotUsed`；
// `catalogUnavailable` 更早就有；#1949 又添了执行按钮那句
// `refuseExecuteNoPrompt`；#1951 添了目录里一个可用档都没有那句
// `catalogNoModels`。#1966 当时还加过一句 ✕ 的 `refuseRemoveNoPrompt`，
// #1952 把 ✕ 变成任何状态下都可用之后它没有读者了，连同另外两句移除拒绝语
// 一起删掉；同一片给 `@` 弹层加了 `mentionEmpty`（同时加的 `mentionNoMatch` 已删），
// 并把两句既有的插入拒绝语补进来。数字跟着下面那个数组走，别在这儿写死。
//
// 仓里的 i18n 守卫盯不住这件事：`i18n-no-missing-keys` 只拿英文那份当
// 目录（`SOURCE_CATALOG = "locales/en.json"`），另外四份有没有它不看。
// 五份之间的平价保障是另一件事，还没做（#1873），所以这里自己钉一条。
const NOTICE_KEYS = [
  // What the prompt box's place says when the model takes no prompt; the picture, video and sound panels share it.
  'canvas.generatePanel.promptNotUsed',
  // 点参考轨道上一行插不进去的内容时的三句拒绝语。#1952 之前 ✕ 也有自己的
  // 三句，那之后 ✕ 在任何状态下都可用、没有可拒绝的东西，所以只剩插入这边。
  'canvas.generatePanel.refuseInsertNoPrompt',
  'canvas.generatePanel.refuseInsertModeOff',
  'canvas.generatePanel.refuseInsertTypeUnused',
  // #1949：执行按钮点下去说缺提示词的那句。跟上面三句同族（同命名空间、同
  // `toast.warning` 出口、缺了就完全静默），所以它也归这里管 —— 仓里的
  // `i18n-no-missing-keys` 只读 en.json，另外四份没有别的东西盯着。
  'canvas.generatePanel.refuseExecuteNoPrompt',
  // 面板不展开时弹的三句：取不到目录、离线（#1966）、以及这个模态一个能
  // 服务的档都没有（#1951 —— 零 key 的部署走到的就是这一句）。
  'canvas.generatePanel.catalogUnavailable',
  'canvas.generatePanel.catalogOffline',
  'canvas.generatePanel.catalogNoModels',
  // What a bare `@` shows when this mode can use none of the references
  // (#1952). Missing in a locale, users of it see the raw key.
  'canvas.generatePanel.mentionEmpty',
] as const;

describe.each(NOTICE_KEYS)('%s 五个语种都有', (key) => {
  it.each(LOCALE_CATALOGS)('%s 有这句话且不是空的', (_tag, catalog) => {
    const message = readPath(catalog, key);
    expect(typeof message).toBe('string');
    expect((message as string).trim()).not.toBe('');
  });

  it('四个非英文语种都真的翻过，不是把英文抄过去', () => {
    // 抄英文过去也能让上面那条通过，而用户读到的是一句外语。
    const english = readPath(LOCALE_CATALOGS[0][1], key);
    for (const [tag, catalog] of LOCALE_CATALOGS.slice(1)) {
      expect(readPath(catalog, key), tag).not.toBe(english);
    }
  });
});
