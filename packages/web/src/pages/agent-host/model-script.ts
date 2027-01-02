// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Runs the code a local Agent writes to make a model (inner#2488): in a
 * sandboxed frame with an origin of its own and no network, so it reaches
 * neither this page, which is signed in, nor anything outside; and in a worker
 * of that frame, so code that never ends stops with it. Loaded only when a
 * script is brought in, since it carries three.js as text.
 */

import three from '@three-build/three.module.min.js?raw';
import core from '@three-build/three.core.min.js?raw';
import exporter from 'three/addons/exporters/GLTFExporter.js?raw';
import utils from 'three/addons/utils/BufferGeometryUtils.js?raw';

import { ToolRefusal } from '@web/pages/agent-host/space-hold';

/** What a script may import, and what stands for its address until the frame has made one. */
const MODULES = { three: '@@three@@', 'three/addons/utils/BufferGeometryUtils.js': '@@utils@@' };

/** What the worker does; the script's default export makes the model. */
const MAIN = `(async () => {
  try {
    const { default: build } = await import('@@script@@');
    if (typeof build !== 'function') throw new TypeError('the script must have a function as its default export');
    const made = await build();
    if (made?.isObject3D !== true) throw new TypeError('the function must return a three.js object, such as a Group or a Mesh');
    const { GLTFExporter } = await import('@@exporter@@');
    const glb = await new GLTFExporter().parseAsync(made, { binary: true, animations: made.animations });
    postMessage({ glb }, [glb]);
  } catch (error) {
    postMessage({ error: String(error?.stack ?? error).replaceAll('@@script@@', 'script') });
  }
})()`;

/** The frame: makes an address for each text, in order, each naming the ones before it, and runs the last. */
const FRAME = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:"><script>
addEventListener('message', ({ data }) => {
  const made = [];
  for (const [name, text] of data) {
    const whole = made.reduce((so, [token, address]) => so.replaceAll(token, address), text);
    made.push(['@@' + name + '@@', URL.createObjectURL(new Blob([whole], { type: 'text/javascript' }))]);
  }
  // A classic worker: one of modules does not load from a blob here.
  const worker = new Worker(made.at(-1)[1]);
  worker.onerror = (event) => parent.postMessage({ error: event.message }, '*');
  worker.onmessage = (event) => parent.postMessage(event.data, '*');
});
</script>`;

/** An error and its first lines of stack; the rest is ours. */
const ERROR_CHARS = 1000;

/**
 * Point a script's imports at other addresses.
 * @param code - The script.
 * @param addresses - The address for each module it may import.
 * @returns The script with those imports changed.
 */
export function withModules(code: string, addresses: Readonly<Record<string, string>>): string {
  return code.replaceAll(/(\bfrom\s*|\bimport\s*\(?\s*)(["'])([^"'\n]+)\2/gu, (whole, before: string, quote: string, name: string) =>
    (Object.hasOwn(addresses, name) ? `${before}${quote}${addresses[name]}${quote}` : whole));
}

/**
 * Run a script and make a model file of what it returns.
 * @param code - The script.
 * @param timeoutMs - How long it may take.
 * @param signal - Stops it.
 * @returns The model, as GLB.
 * @throws {ToolRefusal} When the code fails, makes no model or takes too long; says why.
 */
export async function runModelScript(code: string, timeoutMs: number, signal: AbortSignal): Promise<ArrayBuffer> {
  signal.throwIfAborted();
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.hidden = true;
  frame.srcdoc = FRAME;
  const done = new AbortController();
  const answer = Promise.withResolvers<{ glb?: unknown; error?: unknown }>();
  window.addEventListener('message', ({ source, data }) => {
    if (source === frame.contentWindow) answer.resolve(data as { glb?: unknown; error?: unknown });
  }, { signal: done.signal });
  signal.addEventListener('abort', () => answer.reject(signal.reason), { signal: done.signal });
  const timer = setTimeout(() => answer.reject(new ToolRefusal(`the script was stopped after ${timeoutMs / 1000} seconds`)), timeoutMs);
  frame.addEventListener('load', () => frame.contentWindow?.postMessage([
    ['core', core], ['three', three.replaceAll('./three.core.min.js', '@@core@@')], ['utils', withModules(utils, MODULES)], ['exporter', withModules(exporter, MODULES)],
    ['script', withModules(code, MODULES)], ['main', MAIN],
  ], '*'), { once: true });
  document.body.append(frame);
  try {
    const { glb, error } = await answer.promise;
    if (glb instanceof ArrayBuffer) return glb;
    throw new ToolRefusal(String(error).slice(0, ERROR_CHARS));
  } finally {
    clearTimeout(timer);
    done.abort();
    // Takes the worker with it.
    frame.remove();
  }
}
