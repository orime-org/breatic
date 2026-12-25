// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import * as React from 'react';
import * as Y from 'yjs';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setLocale, t, SCENE_FORMAT_VERSION, type SceneObject } from '@breatic/shared';
import { TooltipProvider } from '@web/components/ui/tooltip';
import { applySceneCommand, readSceneDocument } from '@web/data/yjs/scene-document';
import { SceneSession } from '@web/data/yjs/scene-session';
import { SceneInspector } from '@web/spaces/three-d/SceneInspector';
import { SceneDirectorFields } from '@web/spaces/three-d/SceneDirectorFields';
import { SceneLookPanel } from '@web/spaces/three-d/SceneLookPanel';
import { SceneField } from '@web/spaces/three-d/SceneField';
import { setApart } from '@web/test-utils/own-direction';

const NAME = 'project-p1/3d-s1';
const ID = '00000000-0000-4000-8000-000000000001';
const POSE = { position: [0, 1, 4], rotation: [0, 0, 0, 1], scale: [1, 1, 1], locked: false };
const owners: Array<{ doc: Y.Doc; session: SceneSession }> = [];

afterEach(() => { cleanup(); for (const owner of owners.splice(0)) { owner.session.destroy(); owner.doc.destroy(); } });

/**
 * The real inspector on one selected record.
 * @param record - A camera or light.
 */
function show(record: Record<string, unknown>): void {
  const doc = new Y.Doc(); doc.getMap('scene').set('formatVersion', SCENE_FORMAT_VERSION);
  if (!applySceneCommand(doc, { type: 'create', objects: [{ id: ID, ...POSE, ...record } as unknown as SceneObject] }, Symbol('fixture'), true, NAME, { maxLights: 16 }).ok) {
    throw new Error('fixture create refused');
  }
  const session = new SceneSession(doc, NAME);
  session.setEnvironment({ readOnly: false, connected: true, hasEverSynced: true, writeAccess: 'granted', refused: false, awareness: null });
  session.select(ID, false);
  owners.push({ doc, session });
  render(<TooltipProvider><SceneInspector DirectorFields={SceneDirectorFields} LookPanel={SceneLookPanel} spaceId='scene' session={session} snapshot={session.getSnapshot()} namedPeers={[]} Field={SceneField}
    fieldDrafts={new Map()} onFieldDraftChange={() => undefined} readObjects={() => readSceneDocument(doc).objects}
    skeletonStates={new Map()} jointMode={false} onJointModeChange={() => undefined} /></TooltipProvider>);
}

const legends = (): string[] => screen.queryAllByRole('group').map((group) => group.querySelector('legend')?.textContent ?? '');

describe('properties of a camera or a light (inner#1694 design 3.2)', () => {
  it('shows a camera\'s position, rotation, lens and frame, without scale', () => {
    show({ name: 'Camera 1', model: { kind: 'camera' }, number: 1, focalLength: 50, frame: '16:9' });
    expect(legends()).toEqual([t('spaces.threeD.position'), t('spaces.threeD.rotation')]);
    expect(screen.getByText(t('spaces.threeD.focalLength'))).toBeInTheDocument();
    expect(screen.getByText(t('spaces.threeD.frame'))).toBeInTheDocument();
  });

  it('sets each focal length in the list apart with its unit (inner#2466)', async () => {
    // By itself on an Arabic line, `50 mm` is drawn as `mm 50`.
    show({ name: 'Camera 1', model: { kind: 'camera' }, number: 1, focalLength: 50, frame: '16:9' });
    await userEvent.setup().click(screen.getByRole('combobox', { name: t('spaces.threeD.focalLength') }));
    const lengths = (await screen.findAllByRole('option')).filter((option) => /\d/.test(option.textContent ?? ''));
    expect(lengths.length).toBeGreaterThan(1);
    for (const option of lengths) expect.soft(setApart(option)).toEqual([option.textContent]);
  });

  it('shows a point light\'s position and light fields, without rotation or scale', () => {
    show({ name: 'Light 1', model: { kind: 'light', type: 'point' }, number: 1, color: '#ffffff', intensity: 40, castShadow: true });
    expect(legends()).toEqual([t('spaces.threeD.position')]);
    expect(screen.getByText(t('spaces.threeD.intensity'))).toBeInTheDocument();
    expect(screen.queryByText(t('spaces.threeD.angle'))).toBeNull();
  });

  // inner#2466: what a box opens with has to be what it reads.
  it.each([['en', '35.5'], ['de', '35,5']])('opens a camera\'s focal length as %s writes it', (locale, length) => {
    setLocale(locale);
    show({ name: 'Camera 1', model: { kind: 'camera' }, number: 1, focalLength: 35.5, frame: '16:9' });
    expect(screen.getByRole('textbox', { name: 'mm' })).toHaveValue(length);
  });

  it.each([['en', '2.5'], ['de', '2,5']])('reads a light\'s intensity as %s writes it', (locale, intensity) => {
    setLocale(locale);
    show({ name: 'Sun 1', model: { kind: 'light', type: 'directional' }, number: 1, color: '#ffffff', intensity: 2.5, castShadow: true });
    expect(screen.getByText(t('spaces.threeD.intensity')).parentElement).toHaveTextContent(new RegExp(`${intensity.replace('.', '\\.')}$`));
  });

  it('shows a spotlight\'s angle', () => {
    show({ name: 'Spotlight 1', model: { kind: 'light', type: 'spot' }, number: 1, color: '#ffffff', intensity: 40, castShadow: true, angle: 30 });
    expect(legends()).toEqual([t('spaces.threeD.position'), t('spaces.threeD.rotation')]);
    expect(screen.getByText(t('spaces.threeD.angle'))).toBeInTheDocument();
  });
});
