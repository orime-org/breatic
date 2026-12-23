// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2417: a refused or unfinished generation reads as the existing quoted failures do (lip-sync's): what happened,
 * the model's words, then what to do. The sentences are multilingual, so the expected text is each locale's.
 */

import { afterAll, describe, expect, it } from 'vitest';
import { setLocale, t } from '@breatic/shared';

const SAID = 'Flagged';

const EXPECTED = {
  en: {
    content_blocked: 'This content did not pass the model\'s review. The model said: “Flagged” Change the prompt or the files and try again.',
    generation_failed: 'GPT Image did not finish this generation. The model said: “Flagged” Try again.',
    turn: 'This content did not pass the model\'s review, so this turn stopped and the Agent will not read it again. The model said: “Flagged” Rephrase it or switch to another model and try again.',
    turn_unsaid: 'This content did not pass the model\'s review, so this turn stopped and the Agent will not read it again. Rephrase it or switch to another model and try again.',
  },
  'zh-CN': {
    content_blocked: '内容没有通过模型的审核。模型的原话：「Flagged」。请修改提示词或文件后再试。',
    generation_failed: 'GPT Image 没有完成这次生成。模型的原话：「Flagged」。请再试一次。',
    turn: '内容没有通过模型的审核，这一轮已停止，智能体之后不会再读到这一轮。模型的原话：「Flagged」。请换个说法或换一个模型再试。',
    turn_unsaid: '内容没有通过模型的审核，这一轮已停止，智能体之后不会再读到这一轮。请换个说法或换一个模型再试。',
  },
  'zh-TW': {
    content_blocked: '內容沒有通過模型的審核。模型的原話：「Flagged」。請修改提示詞或檔案後再試。',
    generation_failed: 'GPT Image 沒有完成這次生成。模型的原話：「Flagged」。請再試一次。',
    turn: '內容沒有通過模型的審核，這一輪已停止，智能體之後不會再讀到這一輪。模型的原話：「Flagged」。請換個說法或換一個模型再試。',
    turn_unsaid: '內容沒有通過模型的審核，這一輪已停止，智能體之後不會再讀到這一輪。請換個說法或換一個模型再試。',
  },
  ja: {
    content_blocked: 'この内容はモデルの審査を通過しませんでした。モデルのメッセージ：「Flagged」。プロンプトまたはファイルを変更して、もう一度お試しください。',
    generation_failed: 'GPT Image はこの生成を完了できませんでした。モデルのメッセージ：「Flagged」。もう一度お試しください。',
    turn: 'この内容はモデルの審査を通過しなかったため、このターンは停止しました。エージェントが今後このターンを読むことはありません。モデルのメッセージ：「Flagged」。表現を変えるか、別のモデルに切り替えて、もう一度お試しください。',
    turn_unsaid: 'この内容はモデルの審査を通過しなかったため、このターンは停止しました。エージェントが今後このターンを読むことはありません。表現を変えるか、別のモデルに切り替えて、もう一度お試しください。',
  },
  ko: {
    content_blocked: '이 콘텐츠는 모델의 심사를 통과하지 못했습니다. 모델 메시지: “Flagged”. 프롬프트나 파일을 수정한 후 다시 시도하세요.',
    generation_failed: 'GPT Image이(가) 이번 생성을 완료하지 못했습니다. 모델 메시지: “Flagged”. 다시 시도하세요.',
    turn: '이 콘텐츠가 모델의 심사를 통과하지 못해 이번 턴이 중지되었습니다. 에이전트는 앞으로 이 턴을 읽지 않습니다. 모델 메시지: “Flagged”. 표현을 바꾸거나 다른 모델로 바꾼 후 다시 시도하세요.',
    turn_unsaid: '이 콘텐츠가 모델의 심사를 통과하지 못해 이번 턴이 중지되었습니다. 에이전트는 앞으로 이 턴을 읽지 않습니다. 표현을 바꾸거나 다른 모델로 바꾼 후 다시 시도하세요.',
  },
} as const;

afterAll(() => setLocale('en'));

describe('a failed generation in the model\'s words', () => {
  it.each(Object.entries(EXPECTED))('in %s says what happened, the model\'s words, then what to do', (locale, sentences) => {
    setLocale(locale as Parameters<typeof setLocale>[0]);
    expect(t('canvas.task.failure.content_blocked', { said: SAID })).toBe(sentences.content_blocked);
    expect(t('canvas.task.failure.generation_failed', { said: SAID, model: 'GPT Image' })).toBe(sentences.generation_failed);
    expect(t('chat.error.turnContentBlocked', { said: SAID })).toBe(sentences.turn);
    expect(t('chat.error.turnContentBlocked', { said: 'none' })).toBe(sentences.turn_unsaid);
  });
});
