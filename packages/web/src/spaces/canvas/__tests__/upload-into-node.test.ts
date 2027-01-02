// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * Uploading a file into an existing canvas node, the picker and Retry path
 * lifted out of `CanvasSpace` so a 3D capture can use it too (#1411 design
 * 5.3): the same gates, marks, reports and toasts; the caller only learns
 * when the bytes are on their way, and the node shows how the upload ends.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as Y from 'yjs';
import type { PoseScene } from '@breatic/shared';

const h = vi.hoisted(() => ({
  toast: { warning: vi.fn(), error: vi.fn(), success: vi.fn(), info: vi.fn() },
  fetchUploadConfig: vi.fn(),
  requestUploadTicket: vi.fn(),
  reportNodeTaskFailure: vi.fn(),
  hashFile: vi.fn(),
  sendFileAndFinish: vi.fn(),
  waitForUploadEnding: vi.fn(),
}));
vi.mock('@web/lib/toast', () => ({ toast: h.toast }));
vi.mock('@web/data/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@web/data/api')>();
  return {
    ...actual,
    assetsApi: { ...actual.assetsApi, fetchUploadConfig: h.fetchUploadConfig, requestUploadTicket: h.requestUploadTicket },
    canvasApi: { ...actual.canvasApi, reportNodeTaskFailure: h.reportNodeTaskFailure },
  };
});
vi.mock('@web/data/upload/hash', () => ({ hashFile: h.hashFile }));
vi.mock('@web/data/upload/finish-upload', async (importOriginal) => ({
  ...await importOriginal<typeof import('@web/data/upload/finish-upload')>(),
  sendFileAndFinish: h.sendFileAndFinish,
}));
vi.mock('@web/data/upload/upload-status', async (importOriginal) => ({
  ...await importOriginal<typeof import('@web/data/upload/upload-status')>(),
  waitForUploadEnding: h.waitForUploadEnding,
}));

import { BytesNotDelivered } from '@web/data/upload/finish-upload';
import { docName, getDoc, _resetForTests } from '@web/data/yjs/manager';
import { clearAllDocSizes, setDocSize, startDocResync } from '@web/data/yjs/doc-size';
import { P_FULL } from '@web/data/yjs/__tests__/helpers/size-v2-fixtures';
import { getRetryUpload } from '@web/spaces/canvas/upload-retry-files';
import { uploadIntoNode } from '@web/spaces/canvas/upload-into-node';
import { ApiException } from '@web/data/api/types';
import { useSpaceOperationsStore } from '@web/stores/space-operations';
import { useUploadMarksStore } from '@web/stores/upload-marks';

const TARGET = { projectId: 'p1', spaceId: 's1', nodeId: 'n1' };
const FILE = new File(['png'], '3D-Room.png', { type: 'image/png' });
const CFG = { maxUploadBytes: 2147483648, clientMaxAttempts: 1, clientRetryBaseDelayMs: 1, uploadIdleTimeoutMs: 60000 };
const TICKET = { uploadId: 'u1', token: 't1', storageKey: 'image/k.png', uploadUrl: 'https://ingest.example.test', kind: 'image', partSize: 5242880, totalParts: 1, taskId: 'task-1' };

/**
 * Put an empty image node on the canvas document.
 * @param locked - Whether it is locked.
 */
function placeNode(locked = false): void {
  const doc = getDoc(docName.canvasSpace(TARGET.projectId, TARGET.spaceId));
  const data = new Y.Map<unknown>();
  data.set('locked', locked);
  const node = new Y.Map<unknown>();
  node.set('type', 'image');
  node.set('data', data);
  doc.getMap('nodesMap').set(TARGET.nodeId, node);
}

const mark = (): unknown => useUploadMarksStore.getState().markOf(TARGET.spaceId, TARGET.nodeId);
const busy = (): boolean => useSpaceOperationsStore.getState().hasOperations(TARGET.spaceId);

beforeEach(() => {
  vi.clearAllMocks();
  useUploadMarksStore.setState({ marks: {} });
  h.fetchUploadConfig.mockResolvedValue(CFG);
  h.hashFile.mockResolvedValue('a'.repeat(64));
  h.requestUploadTicket.mockResolvedValue(TICKET);
  h.sendFileAndFinish.mockResolvedValue({ storageKey: TICKET.storageKey });
  h.waitForUploadEnding.mockResolvedValue({ key: TICKET.storageKey, state: 'completed', result: { assetId: 'a1', fileUrl: 'https://cdn/k.png', kind: 'image', width: 2048, height: 1152 } });
  h.reportNodeTaskFailure.mockResolvedValue({});
  placeNode();
});
afterEach(() => { clearAllDocSizes(); _resetForTests(); });

describe('uploadIntoNode', () => {
  it('ends once the bytes are on their way, and holds the leave guard while sending', async () => {
    let busyWhileSending = false;
    h.sendFileAndFinish.mockImplementation(async () => { busyWhileSending = busy(); return { storageKey: TICKET.storageKey }; });
    await expect(uploadIntoNode(TARGET, FILE)).resolves.toBeUndefined();
    expect(h.requestUploadTicket).toHaveBeenCalledWith(expect.objectContaining({ projectId: 'p1', spaceId: 's1', nodeId: 'n1' }), undefined);
    expect(busyWhileSending).toBe(true);
    expect(busy()).toBe(false);
    expect(mark()).toBeUndefined();
  });

  // A file for each of several nodes, dropped at once before this page knows the upload settings (inner#1040).
  it('gives the files of one press one mark, and the next press its own', async () => {
    // Each reads the settings in a request of its own, answered in a task of its own.
    h.fetchUploadConfig.mockImplementation(() => new Promise((resolve) => { setTimeout(() => resolve(CFG), 1); }));
    await Promise.all([uploadIntoNode(TARGET, FILE), uploadIntoNode(TARGET, FILE)]);
    await uploadIntoNode(TARGET, FILE);
    const [a, b, c] = h.requestUploadTicket.mock.calls.map(([params]) => (params as { press?: string }).press);
    expect(a).toEqual(expect.any(String));
    expect(b).toBe(a);
    expect(c).not.toBe(a);
  });

  it('ends once the bytes are sent even while the server has not registered them yet', async () => {
    h.waitForUploadEnding.mockReturnValue(new Promise(() => undefined));
    await expect(uploadIntoNode(TARGET, FILE)).resolves.toBeUndefined();
    expect(busy()).toBe(false);
  });

  it('refuses a locked node with the node-gate warning and sends nothing', async () => {
    placeNode(true);
    await expect(uploadIntoNode(TARGET, FILE)).resolves.toBeUndefined();
    expect(h.toast.warning).toHaveBeenCalledOnce();
    expect(h.requestUploadTicket).not.toHaveBeenCalled();
  });

  it('shows the size-gate warning when the canvas is full, and sends nothing', async () => {
    setDocSize(docName.canvasSpace('p1', 's1'), { type: 'doc:size', seq: 1, ...P_FULL });
    await expect(uploadIntoNode(TARGET, FILE)).resolves.toBeUndefined();
    expect(h.toast.warning).toHaveBeenCalledOnce();
    expect(h.requestUploadTicket).not.toHaveBeenCalled();
  });

  it('shows no toast while the canvas is being rebuilt, when the gate shows none', async () => {
    setDocSize(docName.canvasSpace('p1', 's1'), { type: 'doc:size', seq: 1, ...P_FULL });
    startDocResync(docName.canvasSpace('p1', 's1'));
    await expect(uploadIntoNode(TARGET, FILE)).resolves.toBeUndefined();
    expect(h.toast.warning).not.toHaveBeenCalled();
  });

  it('writes the refusal on the node when a continued mark meets a canvas being rebuilt', async () => {
    setDocSize(docName.canvasSpace('p1', 's1'), { type: 'doc:size', seq: 1, ...P_FULL });
    startDocResync(docName.canvasSpace('p1', 's1'));
    const op = useUploadMarksStore.getState().begin('s1', 'n1', 'upload');
    await expect(uploadIntoNode(TARGET, FILE, { continuing: op })).resolves.toBeUndefined();
    expect(mark()).toMatchObject({ state: 'failed', message: { key: 'spaces.sizeCap.reason' } });
    expect(h.requestUploadTicket).not.toHaveBeenCalled();
  });

  it('says a refusal before the server answered on the node only', async () => {
    h.requestUploadTicket.mockRejectedValue(new Error('403'));
    await expect(uploadIntoNode(TARGET, FILE)).resolves.toBeUndefined();
    expect(mark()).toMatchObject({ state: 'failed' });
    expect(h.toast.error).not.toHaveBeenCalled();
    expect(h.toast.warning).not.toHaveBeenCalled();
  });

  it('says a file over the upload cap on the node only', async () => {
    h.fetchUploadConfig.mockResolvedValue({ ...CFG, maxUploadBytes: 1 });
    await expect(uploadIntoNode(TARGET, FILE)).resolves.toBeUndefined();
    expect(mark()).toMatchObject({ state: 'failed', message: { key: 'canvas.upload.tooLarge' } });
    expect(h.requestUploadTicket).not.toHaveBeenCalled();
  });

  it('reports bytes that never reached the edge to the server and keeps the file for Retry', async () => {
    h.sendFileAndFinish.mockRejectedValue(new BytesNotDelivered(new Error('offline')));
    await expect(uploadIntoNode(TARGET, FILE)).resolves.toBeUndefined();
    expect(h.reportNodeTaskFailure).toHaveBeenCalledWith('task-1');
    expect(getRetryUpload('p1', 's1', 'task-1')?.file).toBe(FILE);
  });

  it('sends the figures of a pose image with its ticket, and keeps them with the file for Retry (inner#1827)', async () => {
    const pose: PoseScene = { v: 1, w: 1024, h: 1024, figures: [{ id: 1, kind: 'dog', facing: 'right', preset: 'stand', build: 1, size: 1, x: 0.5, y: 0.5, bones: { body: [0, 1], neck: [0, 1], head: [0, 1], tail: [0, 1], rF1: [0, 1], rF2: [0, 1], lF1: [0, 1], lF2: [0, 1], rH1: [0, 1], rH2: [0, 1], lH1: [0, 1], lH2: [0, 1] } }] };
    h.sendFileAndFinish.mockRejectedValue(new BytesNotDelivered(new TypeError('offline')));
    await uploadIntoNode(TARGET, FILE, { tag: { pose } });
    expect(h.requestUploadTicket).toHaveBeenCalledWith(expect.objectContaining({ nodeId: 'n1', pose }), undefined);
    expect(getRetryUpload('p1', 's1', 'task-1')).toEqual({ file: FILE, context: { pose } });
  });

  it('toasts a finish the server recorded as failed', async () => {
    h.waitForUploadEnding.mockResolvedValue({ key: TICKET.storageKey, state: 'failed', reason: 'storage_error' });
    await expect(uploadIntoNode(TARGET, FILE)).resolves.toBeUndefined();
    expect(h.toast.error).toHaveBeenCalledOnce();
  });
});

// inner#1697 design §5: a recording still in its panel comes back to it when the upload left no file to send again.
describe('onUnkept', () => {
  const NOT_WAV_ENOUGH = { ...CFG, maxUploadBytes: 1 };
  it.each([
    ['the file is over the cap', (): void => { h.fetchUploadConfig.mockResolvedValue(NOT_WAV_ENOUGH); }],
    ['the server refuses it before opening the upload', (): void => { h.requestUploadTicket.mockRejectedValue(new ApiException({ status: 507, message: 'full', fromServer: true })); }],
    ['the browser cannot read it', (): void => { h.hashFile.mockRejectedValue(new Error('worker')); }],
    ['the finish is refused for good', (): void => { h.sendFileAndFinish.mockRejectedValue(new ApiException({ status: 507, message: 'full', fromServer: true })); }],
  ])('is called before the upload settles when %s', async (_name, arrange) => {
    arrange();
    const onUnkept = vi.fn();
    await uploadIntoNode(TARGET, FILE, { onUnkept });
    expect(onUnkept).toHaveBeenCalledOnce();
  });

  it.each([
    ['the upload goes through', (): void => undefined],
    ['the connection drops, which the node can retry', (): void => { h.sendFileAndFinish.mockRejectedValue(new BytesNotDelivered(new Error('offline'))); }],
  ])('is not called when %s', async (_name, arrange) => {
    arrange();
    const onUnkept = vi.fn();
    await uploadIntoNode(TARGET, FILE, { onUnkept });
    expect(onUnkept).not.toHaveBeenCalled();
  });
});
