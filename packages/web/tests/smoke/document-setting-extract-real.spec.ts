// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * The extract tool's items reach the browser one by one with the real model
 * (inner#2142 design 5.4).
 *
 * The panel shows each character, scene or prop as soon as it is complete,
 * which only works if the model streams its structured output and the SDK's
 * element stream hands each item over as it closes. Unit tests run a model
 * double that sends everything at once; only the real model and route show
 * whether the items arrive apart or all together at the end.
 */
import { expect } from 'playwright/test';
import { test } from '../helpers/slot';
import { openSmokeProject, smokeProjectId } from '../helpers/project';

/** A script with five characters, each in at least two scenes. */
const SCRIPT = [
  '# Scene 1. School gate, morning',
  'Lin Xia, seventeen, in a grey school uniform, waits by the gate. Old Zhou, the janitor with a grey beard, sweeps leaves.',
  'Chen Ming runs up, late again, his tie loose.',
  '# Scene 2. Classroom, day',
  'Teacher Wang, strict and tall, writes on the board. Lin Xia passes a note to Chen Ming.',
  'Su Yan, the class monitor with round glasses, catches it and frowns.',
  '# Scene 3. Rooftop, dusk',
  'Lin Xia and Su Yan argue about the note. Old Zhou comes up to lock the door and sends them down.',
  '# Scene 4. Office, night',
  'Teacher Wang reads the note under a desk lamp. Chen Ming knocks and asks for it back.',
  '# Scene 5. School gate, next morning',
  'Su Yan gives Lin Xia her umbrella in the rain. Old Zhou watches them go.',
].join('\n\n');

/** How far apart the first and the last item must arrive to count as streamed. */
const SPREAD_MS = 500;

test('extract streams its items to the browser one by one @needs-model', async ({ page }) => {
  test.setTimeout(180_000);
  await openSmokeProject(page);
  const projectId = smokeProjectId();

  const result = await page.evaluate(
    async ({ body }) => {
      const res = await fetch('/api/v1/mini-tools/text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(body),
      });
      const reader = res.body!.getReader();
      const decoder = new TextDecoder();
      const started = performance.now();
      const items: { at: number; read: number }[] = [];
      const events: string[] = [];
      let buffer = '';
      let read = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        read += 1;
        buffer += decoder.decode(value, { stream: true });
        let end = buffer.indexOf('\n\n');
        while (end >= 0) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const name = /^event: (.+)$/m.exec(frame)?.[1] ?? '';
          events.push(name);
          if (name === 'item') items.push({ at: performance.now() - started, read });
          end = buffer.indexOf('\n\n');
        }
      }
      return { status: res.status, events, items };
    },
    { body: { tool: 'extract', kind: 'character', document: SCRIPT, existing: [], project_id: projectId } },
  );

  expect(result.status).toBe(200);
  expect(result.events.at(-1)).toBe('done');
  expect(result.items.length).toBeGreaterThanOrEqual(4);
  // Streamed: the items come in more than one read, and the last well after the first.
  expect(new Set(result.items.map((item) => item.read)).size).toBeGreaterThan(1);
  expect(result.items.at(-1)!.at - result.items[0].at).toBeGreaterThan(SPREAD_MS);
});
