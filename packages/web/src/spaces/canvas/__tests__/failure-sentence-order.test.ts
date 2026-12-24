// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * inner#2417: a refused or unfinished generation reads as the existing quoted failures do (lip-sync's): what happened,
 * the model's words, then what to do. The sentences are multilingual, so the expected text is each locale's.
 */

import { afterAll, describe, expect, it } from 'vitest';
import { setLocale, t, type InterfaceLocale } from '@breatic/shared';

const SAID = 'Flagged';

const EXPECTED: Record<InterfaceLocale, { content_blocked: string; generation_failed: string; turn: string; turn_unsaid: string }> = {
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
  ru: {
    content_blocked: 'Это содержимое не прошло модерацию модели. Модель ответила: «Flagged». Измените промпт или файлы и повторите попытку.',
    generation_failed: 'GPT Image не удалось завершить эту генерацию. Модель ответила: «Flagged». Повторите попытку.',
    turn: 'Это содержимое не прошло модерацию модели, поэтому ответ остановлен, и агент больше не будет читать этот запрос. Модель ответила: «Flagged». Переформулируйте его или выберите другую модель и повторите попытку.',
    turn_unsaid: 'Это содержимое не прошло модерацию модели, поэтому ответ остановлен, и агент больше не будет читать этот запрос. Переформулируйте его или выберите другую модель и повторите попытку.',
  },
  uk: {
    content_blocked: 'Цей вміст не пройшов перевірку моделі. Відповідь моделі: «Flagged». Змініть промпт або файли й спробуйте ще раз.',
    generation_failed: 'GPT Image не вдалося завершити цю генерацію. Відповідь моделі: «Flagged». Спробуйте ще раз.',
    turn: 'Цей вміст не пройшов перевірку моделі, тому відповідь зупинено, і агент більше не читатиме цей запит. Відповідь моделі: «Flagged». Переформулюйте його або виберіть іншу модель і спробуйте ще раз.',
    turn_unsaid: 'Цей вміст не пройшов перевірку моделі, тому відповідь зупинено, і агент більше не читатиме цей запит. Переформулюйте його або виберіть іншу модель і спробуйте ще раз.',
  },
  th: {
    content_blocked: 'เนื้อหานี้ไม่ผ่านการตรวจสอบของโมเดล โมเดลแจ้งว่า “Flagged” เปลี่ยนพรอมต์หรือไฟล์แล้วลองอีกครั้ง',
    generation_failed: 'GPT Image สร้างครั้งนี้ไม่สำเร็จ โมเดลแจ้งว่า “Flagged” ลองอีกครั้ง',
    turn: 'เนื้อหานี้ไม่ผ่านการตรวจสอบของโมเดล รอบนี้จึงหยุดลงและเอเจนต์จะไม่อ่านรอบนี้อีก โมเดลแจ้งว่า “Flagged” เปลี่ยนถ้อยคำหรือเปลี่ยนไปใช้โมเดลอื่นแล้วลองอีกครั้ง',
    turn_unsaid: 'เนื้อหานี้ไม่ผ่านการตรวจสอบของโมเดล รอบนี้จึงหยุดลงและเอเจนต์จะไม่อ่านรอบนี้อีก เปลี่ยนถ้อยคำหรือเปลี่ยนไปใช้โมเดลอื่นแล้วลองอีกครั้ง',
  },
  es: {
    content_blocked: 'Este contenido no superó la revisión del modelo. El modelo dijo: “Flagged”. Cambia el prompt o los archivos e inténtalo de nuevo.',
    generation_failed: 'GPT Image no terminó esta generación. El modelo dijo: “Flagged”. Inténtalo de nuevo.',
    turn: 'Este contenido no superó la revisión del modelo, así que la respuesta se detuvo y el agente no volverá a leer este intercambio. El modelo dijo: “Flagged”. Reformúlalo o cambia de modelo e inténtalo de nuevo.',
    turn_unsaid: 'Este contenido no superó la revisión del modelo, así que la respuesta se detuvo y el agente no volverá a leer este intercambio. Reformúlalo o cambia de modelo e inténtalo de nuevo.',
  },
  'pt-BR': {
    content_blocked: 'Este conteúdo não passou na análise do modelo. O modelo disse: “Flagged”. Altere o prompt ou os arquivos e tente novamente.',
    generation_failed: 'GPT Image não concluiu esta geração. O modelo disse: “Flagged”. Tente novamente.',
    turn: 'Este conteúdo não passou na análise do modelo, por isso a resposta parou e o agente não lerá esta rodada novamente. O modelo disse: “Flagged”. Reformule ou troque de modelo e tente novamente.',
    turn_unsaid: 'Este conteúdo não passou na análise do modelo, por isso a resposta parou e o agente não lerá esta rodada novamente. Reformule ou troque de modelo e tente novamente.',
  },
  de: {
    content_blocked: 'Dieser Inhalt hat die Prüfung des Modells nicht bestanden. Das Modell meldet: „Flagged“. Ändere den Prompt oder die Dateien und versuche es erneut.',
    generation_failed: 'GPT Image hat diese Generierung nicht abgeschlossen. Das Modell meldet: „Flagged“. Versuche es erneut.',
    turn: 'Dieser Inhalt hat die Prüfung des Modells nicht bestanden. Diese Runde wurde deshalb gestoppt, und der Agent liest sie nicht noch einmal. Das Modell meldet: „Flagged“. Formuliere es um oder wechsle das Modell und versuche es erneut.',
    turn_unsaid: 'Dieser Inhalt hat die Prüfung des Modells nicht bestanden. Diese Runde wurde deshalb gestoppt, und der Agent liest sie nicht noch einmal. Formuliere es um oder wechsle das Modell und versuche es erneut.',
  },
  fr: {
    content_blocked: 'Ce contenu n’a pas passé l’examen du modèle. Réponse du modèle\u00a0: «\u00a0Flagged\u00a0». Modifiez le prompt ou les fichiers et réessayez.',
    generation_failed: 'GPT Image n’a pas terminé cette génération. Réponse du modèle\u00a0: «\u00a0Flagged\u00a0». Réessayez.',
    turn: 'Ce contenu n’a pas passé l’examen du modèle. La réponse a donc été arrêtée et l’agent ne lira plus cet échange. Réponse du modèle\u00a0: «\u00a0Flagged\u00a0». Reformulez ou changez de modèle, puis réessayez.',
    turn_unsaid: 'Ce contenu n’a pas passé l’examen du modèle. La réponse a donc été arrêtée et l’agent ne lira plus cet échange. Reformulez ou changez de modèle, puis réessayez.',
  },
  ar: {
    content_blocked: 'لم يجتز هذا المحتوى مراجعة النموذج. رد النموذج: «Flagged». يرجى تغيير الموجه أو الملفات ثم إعادة المحاولة.',
    generation_failed: 'لم يكمل GPT Image عملية التوليد هذه. رد النموذج: «Flagged». يرجى إعادة المحاولة.',
    turn: 'لم يجتز هذا المحتوى مراجعة النموذج، فتوقف هذا الرد ولن يقرأ الوكيل هذه الجولة مرة أخرى. رد النموذج: «Flagged». يرجى إعادة الصياغة أو الانتقال إلى نموذج آخر ثم إعادة المحاولة.',
    turn_unsaid: 'لم يجتز هذا المحتوى مراجعة النموذج، فتوقف هذا الرد ولن يقرأ الوكيل هذه الجولة مرة أخرى. يرجى إعادة الصياغة أو الانتقال إلى نموذج آخر ثم إعادة المحاولة.',
  },
  tr: {
    content_blocked: 'Bu içerik modelin denetiminden geçmedi. Model şunu söyledi: "Flagged". İstemi veya dosyaları değiştirip yeniden deneyin.',
    generation_failed: 'GPT Image bu üretimi tamamlayamadı. Model şunu söyledi: "Flagged". Yeniden deneyin.',
    turn: 'Bu içerik modelin denetiminden geçmedi; bu yanıt durduruldu ve Ajan bu turu bir daha okumayacak. Model şunu söyledi: "Flagged". Farklı bir ifade kullanın veya başka bir modele geçip yeniden deneyin.',
    turn_unsaid: 'Bu içerik modelin denetiminden geçmedi; bu yanıt durduruldu ve Ajan bu turu bir daha okumayacak. Farklı bir ifade kullanın veya başka bir modele geçip yeniden deneyin.',
  },
};

afterAll(() => setLocale('en'));

describe('a failed generation in the model\'s words', () => {
  it.each(Object.entries(EXPECTED))('in %s says what happened, the model\'s words, then what to do', (locale, sentences) => {
    setLocale(locale);
    expect(t('canvas.task.failure.content_blocked', { said: SAID })).toBe(sentences.content_blocked);
    expect(t('canvas.task.failure.generation_failed', { said: SAID, model: 'GPT Image' })).toBe(sentences.generation_failed);
    expect(t('chat.error.turnContentBlocked', { said: SAID })).toBe(sentences.turn);
    expect(t('chat.error.turnContentBlocked', { said: 'none' })).toBe(sentences.turn_unsaid);
  });
});
