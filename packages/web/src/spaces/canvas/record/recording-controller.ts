// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

/**
 * One opening of the record panel: the microphone, the recorder, the finished
 * take and its upload (inner#1697 design §5, §7).
 *
 * It lives beside the canvas session rather than in the panel, because a Space
 * switched away from loses its effects and a recording goes on there. What
 * ends it is the session's panel slot: another panel, a close, a node deleted,
 * the right to edit lost or the Space's tab closed all end the opening, and
 * the microphone is let go in one place.
 */

import { createStore, type StoreApi } from 'zustand';

import { t } from '@breatic/shared';

import { canvasApi } from '@web/data/api';
import { formatLocalDay } from '@web/lib/format-day';
import { readUserPreferences, writeUserPreference } from '@web/lib/user-preferences-storage';
import { listMicrophones, loadRecorder, micFailureOf, openMicrophone, startRecording, type ActiveRecording, type Microphone, type RecorderLibrary } from '@web/spaces/canvas/record/recorder';
import { initialRecording, recordingHoldOf, stepRecording, type RecordingEvent, type RecordingPhase, type RecordingState } from '@web/spaces/canvas/record/recording-machine';
import { wavTake, type RecordingTake } from '@web/spaces/canvas/record/wav-take';
import { startUploadIntoNode, type UploadTarget } from '@web/spaces/canvas/upload-into-node';
import type { CanvasSessionStore } from '@web/stores/canvas-session';
import { useSpaceOperationsStore } from '@web/stores/space-operations';

/** What the panel shows. */
export interface RecordingView {
  recording: RecordingState;
  /** The open microphone, from when it is allowed until the recording ends. */
  stream: MediaStream | null;
  microphones: Microphone[];
  /** The longest recording in seconds; null until the server has said. */
  maxSeconds: number | null;
  take: RecordingTake | null;
  /** Where the take plays from. */
  url: string | null;
}

/** The node recorded into, and whose settings to start with. */
export interface RecordingPlace extends UploadTarget {
  userId: string | undefined;
}

/** One opening of the record panel. */
export interface RecordingController {
  store: StoreApi<RecordingView>;
  /** Ask for the microphone. Only the first call does anything. */
  start: () => void;
  retry: () => void;
  setMicrophone: (micId: string) => void;
  setDenoise: (on: boolean) => void;
  record: () => void;
  cancel: () => void;
  pause: () => void;
  resume: () => void;
  stop: () => void;
  redo: () => void;
  /** Put the take into the node. */
  use: () => void;
}

/**
 * The name a recording is uploaded under: what it is and when it was taken.
 * @returns The file name.
 */
function recordingFileName(): string {
  const now = new Date();
  const time = now.toTimeString().slice(0, 8).replaceAll(':', '.');
  return `${t('canvas.record.fileName', { stamp: `${formatLocalDay(now.getTime())} ${time}` })}.wav`;
}

/**
 * Let go of a microphone.
 * @param stream - Its stream.
 */
function release(stream: MediaStream | null): void {
  stream?.getTracks().forEach((track) => track.stop());
}

/**
 * Build one opening's controller.
 * @param session - The canvas session whose panel slot it holds.
 * @param place - The node recorded into.
 * @returns The controller.
 */
function createRecordingController(session: CanvasSessionStore, place: RecordingPlace): RecordingController {
  const { userId, ...target } = place;
  const { spaceId, nodeId } = target;
  const { panelSession } = session.getState();
  const saved = readUserPreferences(userId);
  const store = createStore<RecordingView>(() => ({
    recording: initialRecording({ micId: saved.recordingMicId, denoise: saved.recordingDenoise }),
    stream: null,
    microphones: [],
    maxSeconds: null,
    take: null,
    url: null,
  }));
  /** Which ask for the microphone is the current one; an answer to an earlier one is let go. */
  let asked = 0;
  /** The name the microphone was last opened again for; null once the open one has the name the list gives it. */
  let followed: string | null = null;
  /** Set once the panel has it, which is before anything can be recorded. */
  let library: RecorderLibrary | null = null;
  let recorder: ActiveRecording | null = null;
  let countdown: ReturnType<typeof setInterval> | undefined;
  let leave: (() => void) | null = null;

  /**
   * Where the recording stands.
   * @returns The phase.
   */
  const phase = (): RecordingPhase => store.getState().recording.phase;

  /**
   * Take an event, and do what the phase it leads to calls for.
   * @param event - The event.
   */
  const dispatch = (event: RecordingEvent): void => {
    const before = store.getState().recording;
    const after = stepRecording(before, event);
    if (after === before) return;
    store.setState({ recording: after });
    // Asked for again while it is still opening, the microphone is opened anew.
    if (after.phase !== before.phase || after.phase === 'requesting') enter(before.phase, after.phase);
  };

  /**
   * The microphone went away by itself.
   * @returns Nothing.
   */
  const onEnded = (): void => dispatch({ type: 'unplug' });

  /**
   * Take the open microphone off the panel.
   * @returns Its stream, for the caller to let go.
   */
  const detachMicrophone = (): MediaStream | null => {
    const { stream } = store.getState();
    stream?.getAudioTracks().forEach((track) => track.removeEventListener('ended', onEnded));
    if (stream !== null) store.setState({ stream: null });
    return stream;
  };

  /**
   * Read which microphones there are; without an answer the list stays as it was.
   * Chrome keeps the entry of the system's default under one id and renames it when the
   * default moves, while the open microphone stays the old one under its own name: until
   * recording starts it is opened again, once for each new name, as another browser may
   * never give the two the same name.
   */
  const readMicrophones = (): void => {
    void listMicrophones().then((microphones) => {
      store.setState({ microphones });
      const { stream, recording: { micId } } = store.getState();
      const open = stream?.getAudioTracks()[0]?.label;
      const name = microphones.find((microphone) => microphone.id === micId)?.label;
      if (phase() !== 'ready' || micId === null || !open || !name) return;
      if (open === name) followed = null;
      else if (name !== followed) {
        followed = name;
        dispatch({ type: 'device', micId });
      }
    }, () => undefined);
  };

  /** Read how long a recording may run; without an answer it is asked again when the user starts one. */
  const readLimit = (): void => {
    void canvasApi.fetchLimits().then((limits) => store.setState({ maxSeconds: limits.audioRecordingMaxSeconds ?? null }), () => undefined);
  };

  /** Open the microphone the state names, and load what records it. */
  const askForMicrophone = async (): Promise<void> => {
    release(detachMicrophone());
    asked += 1;
    const mine = asked;
    const { micId, denoise } = store.getState().recording;
    /**
     * Whether this ask is still the one waited for.
     * @returns True while it is.
     */
    const current = (): boolean => mine === asked && phase() === 'requesting';
    const loading = loadRecorder();
    // Its failure is read once the microphone has answered.
    loading.catch(() => undefined);
    try {
      const stream = await openMicrophone({ micId, denoise });
      if (!current()) {
        release(stream);
        return;
      }
      const [track] = stream.getAudioTracks();
      track?.addEventListener('ended', onEnded);
      store.setState({ stream });
      library = await loading;
      if (!current()) return;
      dispatch({ type: 'granted', micId: track?.getSettings().deviceId ?? micId });
    } catch (err) {
      if (!current()) return;
      console.warn('recording could not be set up', err);
      dispatch({ type: 'failed', reason: store.getState().stream === null ? micFailureOf(err) : 'unloaded' });
    }
  };

  /** Start the recorder on the open microphone. */
  const beginRecorder = (): void => {
    const { stream } = store.getState();
    if (stream === null || library === null) return;
    try {
      recorder = startRecording(library, stream, {
        onElapsed: (elapsed) => dispatch({ type: 'tick', elapsed, max: store.getState().maxSeconds }),
        onBroken: () => dispatch({ type: 'broken' }),
      });
    } catch (err) {
      console.warn('recorder could not start', err);
      dispatch({ type: 'broken' });
    }
  };

  /** Stop the recorder and let go of the microphone, whatever it recorded. */
  const abandon = (): void => {
    void recorder?.stop().catch(() => undefined);
    recorder = null;
    release(detachMicrophone());
  };

  /** Stop the recorder, let go of the microphone and make the file. */
  const finish = async (): Promise<void> => {
    const mine = recorder;
    const stream = detachMicrophone();
    const chunks = await mine?.stop().catch(() => undefined);
    release(stream);
    const take = await wavTake(chunks ?? [], recordingFileName());
    // Recorded again, or closed, before the file was made.
    if (recorder !== mine || phase() !== 'review') return;
    recorder = null;
    if (take.duration === 0) dispatch({ type: 'broken' });
    else store.setState({ take, url: URL.createObjectURL(take.file) });
  };

  /** Forget the finished take. */
  const dropTake = (): void => {
    const { url } = store.getState();
    if (url === null) return;
    URL.revokeObjectURL(url);
    store.setState({ take: null, url: null });
  };

  /** Upload the take into the node; the panel closes once it is on its way. */
  const send = (): void => {
    const { take } = store.getState();
    let kept = true;
    const work = take === null ? undefined : startUploadIntoNode(target, take.file, { modality: 'audio', onUnkept: () => { kept = false; } });
    if (work === undefined) {
      dispatch({ type: 'refused' });
      return;
    }
    void work.then(() => dispatch({ type: kept ? 'sent' : 'refused' }), () => dispatch({ type: 'refused' }));
  };

  /**
   * Do what a phase calls for.
   * @param from - The phase before.
   * @param to - The phase entered.
   */
  function enter(from: RecordingPhase, to: RecordingPhase): void {
    const hold = recordingHoldOf(to);
    session.getState().setRecordingHold(hold);
    // The node counts as busy, so it is not deleted and the user is asked before leaving.
    const held = hold !== 'none';
    if (held !== (recordingHoldOf(from) !== 'none')) useSpaceOperationsStore.getState()[held ? 'register' : 'unregister'](spaceId, nodeId);
    clearInterval(countdown);
    if (to === 'requesting') {
      recorder = null;
      dropTake();
      void askForMicrophone();
    } else if (to === 'blocked' || to === 'ready') {
      // The list is offered in both, and the browser gives the names once one was allowed.
      readMicrophones();
      if (to === 'blocked') abandon();
    } else if (to === 'countdown') countdown = setInterval(() => dispatch({ type: 'second' }), 1000);
    else if (to === 'recording' && from === 'countdown') beginRecorder();
    else if (to === 'recording') recorder?.resume();
    else if (to === 'paused') recorder?.pause();
    else if (to === 'review' && from !== 'using') void finish();
    else if (to === 'using') send();
    else if (to === 'closed') {
      abandon();
      dropTake();
      leave?.();
      // Another panel opened in its place stays.
      if (session.getState().panelSession === panelSession) session.getState().forceClosePanel();
    }
  }

  return {
    store,
    start: () => {
      if (leave !== null) return;
      const devices = navigator.mediaDevices as MediaDevices | undefined;
      devices?.addEventListener('devicechange', readMicrophones);
      const unsubscribe = session.subscribe((s) => {
        if (s.panelSession !== panelSession) dispatch({ type: 'gone' });
      });
      leave = () => {
        unsubscribe();
        devices?.removeEventListener('devicechange', readMicrophones);
      };
      readLimit();
      void askForMicrophone();
    },
    retry: () => dispatch({ type: 'retry' }),
    setMicrophone: (micId) => {
      writeUserPreference(userId, { recordingMicId: micId });
      dispatch({ type: 'device', micId });
    },
    setDenoise: (on) => {
      writeUserPreference(userId, { recordingDenoise: on });
      dispatch({ type: 'denoise', on });
    },
    record: () => {
      if (store.getState().maxSeconds === null) readLimit();
      dispatch({ type: 'record' });
    },
    cancel: () => dispatch({ type: 'cancel' }),
    pause: () => dispatch({ type: 'pause' }),
    resume: () => dispatch({ type: 'resume' }),
    stop: () => dispatch({ type: 'stop' }),
    redo: () => dispatch({ type: 'redo' }),
    use: () => {
      if (store.getState().take !== null) dispatch({ type: 'use' });
    },
  };
}

/** The controller of each canvas's latest opening of the record panel. */
const CONTROLLERS = new WeakMap<CanvasSessionStore, { panelSession: number; controller: RecordingController }>();

/**
 * The controller of the record panel open on a canvas now: one for as long as
 * it stays open, however often the panel is drawn.
 * @param session - The canvas's session, with the record panel open.
 * @param place - The node recorded into.
 * @returns The controller.
 */
export function recordingControllerOf(session: CanvasSessionStore, place: RecordingPlace): RecordingController {
  const { panelSession } = session.getState();
  const held = CONTROLLERS.get(session);
  if (held?.panelSession === panelSession) return held.controller;
  const controller = createRecordingController(session, place);
  CONTROLLERS.set(session, { panelSession, controller });
  return controller;
}
