#!/usr/bin/env node
// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Stands in for Claude Code in the local Agent's case (inner#2487): signed in,
 * and in each turn it makes a Space with the tool it is lent, writes a file in
 * the folder it runs in and says what it was told. Told to wait, it never
 * finishes; told to build a scene, it sets it up, looks at it and takes its last
 * step back (inner#2488), and leaves what the tools said in scene.json and
 * scene.png; told of a lamp, it also makes one with code and keeps the picture,
 * which both go to storage. Told "Make this red", it leaves the message in
 * told.json.
 */

import { writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const args = process.argv.slice(2);
if (args[0] === "auth") {
  console.log('{"loggedIn": true}');
  process.exit();
}

const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const [server] = Object.values(JSON.parse(args[args.indexOf("--mcp-config") + 1]).mcpServers);

/**
 * Call one of the lent tools, as the Model Context Protocol asks.
 * @returns What it answered: its words, and its picture if there is one.
 */
async function call(name, input) {
  const answer = await fetch(server.url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: input } }),
  });
  const { result, error } = await answer.json();
  if (error || result.isError) throw new Error(JSON.stringify(error ?? result.content));
  const { text } = result.content.find(({ type }) => type === "text");
  return { text, picture: result.content.find(({ type }) => type === "image")?.data };
}

/** A lamp, as a program writes one: a post and a shade that glows. */
const LAMP = `
import * as THREE from "three";
export default function lamp() {
  const all = new THREE.Group();
  const post = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.2, 1.5), new THREE.MeshStandardMaterial({ color: "#333333" }));
  post.position.y = 0.75;
  const shade = new THREE.Mesh(new THREE.ConeGeometry(0.4, 0.5, 32), new THREE.MeshStandardMaterial({ color: "#ffcc44", emissive: "#aa7700" }));
  shade.position.y = 1.7;
  all.add(post, shade);
  return all;
}
`;

/**
 * Build a small scene the way a program does.
 * @param withLamp - Whether it also makes a lamp with code and keeps the picture, which needs storage.
 * @returns What came back on the way.
 */
async function buildScene(withLamp) {
  const json = async (name, input) => JSON.parse((await call(name, input)).text);
  const { space_id } = await json("create_space", { type: "3d", name: "Cafe" });
  if (withLamp) writeFileSync("lamp.js", LAMP);
  const lamp = withLamp && await json("import_model", { space_id, path: "lamp.js", name: "Lamp" });
  await call("edit_scene", { space_id, changes: [
    { do: "add", what: "box", as: "table", name: "Table", scale: [1.6, 0.7, 0.8] },
    { do: "look", id: "table", part: "0", color: "#aa3322" },
    ...(lamp ? [{ do: "add", what: "model", model: lamp.model, name: "Lamp", position: [1.5, 0, 0] }] : []),
    { do: "add", what: "figure", as: "guest", name: "Guest", position: [-1.5, 0, 0] },
    { do: "pose", id: "guest", preset: "wave" },
    { do: "add", what: "camera", name: "Wide", position: [0, 1.6, 6], lookAt: [0, 0.9, 0], focalLength: 35 },
  ] });
  const built = await json("read_scene", { space_id });
  const { text: looked, picture } = await call("view_scene", { space_id, camera_id: built.objects.find(({ name }) => name === "Wide").id, keep: withLamp });
  writeFileSync("scene.png", Buffer.from(picture, "base64"));
  await call("edit_scene", { space_id, changes: [{ do: "delete", ids: [built.objects.find(({ name }) => name === "Guest").id] }] });
  await call("undo_last_step", {});
  const after = await json("read_scene", { space_id });
  return { lamp: lamp && lamp.box, kept: /Saved as (\S+)\.$/.exec(looked)?.[1], names: after.objects.map(({ name }) => name) };
}

createInterface({ input: process.stdin }).on("line", async (line) => {
  const { uuid, message } = JSON.parse(line);
  say({ type: "system", subtype: "init", session_id: "stand-in" });
  say({ type: "user", isReplay: true, uuid, message });
  if (JSON.stringify(message).includes("Wait")) return;
  try {
    // What a message told it goes to a file, for the test to read.
    if (JSON.stringify(message).includes("Make this red")) {
      writeFileSync("told.json", JSON.stringify(message));
      say({ type: "result", is_error: false, result: "" });
      return;
    }
    if (JSON.stringify(message).includes("Build a scene")) {
      writeFileSync("scene.json", JSON.stringify(await buildScene(JSON.stringify(message).includes("lamp"))));
      say({ type: "result", is_error: false, result: "" });
      return;
    }
    await call("create_space", { type: "canvas", name: "Night scenes" });
    writeFileSync("notes.txt", "ok");
    say({ type: "stream_event", event: { type: "message_start", message: { id: uuid } } });
    say({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: args.includes("--resume") ? "Carried on." : "The Space is there." } } });
    say({ type: "result", is_error: false, result: "" });
  } catch (error) {
    say({ type: "result", is_error: true, result: String(error) });
  }
});
