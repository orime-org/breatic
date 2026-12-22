// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2417: a refused or unfinished generation reads as the existing quoted failures do (lip-sync's): what happened,
 * the model's words, then what to do. The sentences are multilingual, so the expected text is each locale's.
 */

import { afterAll, describe, expect, it } from 'vitest';
import { setLocale, t, type InterfaceLocale } from '@breatic/shared';

const SAID = 'Flagged';

const EXPECTED: Record<InterfaceLocale, { content_blocked: string; generation_failed: string }> = {
  en: {
    content_blocked: 'This content did not pass the model\'s review. The model said: “Flagged” Change the prompt or the files and try again.',
    generation_failed: 'GPT Image did not finish this generation. The model said: “Flagged” Try again.',
  },
  'zh-CN': {
    content_blocked: '内容没有通过模型的审核。模型的原话：「Flagged」。请修改提示词或文件后再试。',
    generation_failed: 'GPT Image 没有完成这次生成。模型的原话：「Flagged」。请再试一次。',
  },
  'zh-TW': {
    content_blocked: '內容沒有通過模型的審核。模型的原話：「Flagged」。請修改提示詞或檔案後再試。',
    generation_failed: 'GPT Image 沒有完成這次生成。模型的原話：「Flagged」。請再試一次。',
  },
  ja: {
    content_blocked: 'この内容はモデルの審査を通過しませんでした。モデルのメッセージ：「Flagged」。プロンプトまたはファイルを変更して、もう一度お試しください。',
    generation_failed: 'GPT Image はこの生成を完了できませんでした。モデルのメッセージ：「Flagged」。もう一度お試しください。',
  },
  ko: {
    content_blocked: '이 콘텐츠는 모델의 심사를 통과하지 못했습니다. 모델 메시지: “Flagged”. 프롬프트나 파일을 수정한 후 다시 시도하세요.',
    generation_failed: 'GPT Image이(가) 이번 생성을 완료하지 못했습니다. 모델 메시지: “Flagged”. 다시 시도하세요.',
  },
  ru: {
    content_blocked: 'Это содержимое не прошло модерацию модели. Модель ответила: «Flagged». Измените промпт или файлы и повторите попытку.',
    generation_failed: 'GPT Image не удалось завершить эту генерацию. Модель ответила: «Flagged». Повторите попытку.',
  },
  uk: {
    content_blocked: 'Цей вміст не пройшов перевірку моделі. Відповідь моделі: «Flagged». Змініть промпт або файли й спробуйте ще раз.',
    generation_failed: 'GPT Image не вдалося завершити цю генерацію. Відповідь моделі: «Flagged». Спробуйте ще раз.',
  },
  th: {
    content_blocked: 'เนื้อหานี้ไม่ผ่านการตรวจสอบของโมเดล โมเดลแจ้งว่า “Flagged” เปลี่ยนพรอมต์หรือไฟล์แล้วลองอีกครั้ง',
    generation_failed: 'GPT Image สร้างครั้งนี้ไม่สำเร็จ โมเดลแจ้งว่า “Flagged” ลองอีกครั้ง',
  },
};

afterAll(() => setLocale('en'));

describe('a failed generation in the model\'s words', () => {
  it.each(Object.entries(EXPECTED))('in %s says what happened, the model\'s words, then what to do', (locale, sentences) => {
    setLocale(locale);
    expect(t('canvas.task.failure.content_blocked', { said: SAID })).toBe(sentences.content_blocked);
    expect(t('canvas.task.failure.generation_failed', { said: SAID, model: 'GPT Image' })).toBe(sentences.generation_failed);
  });
});
