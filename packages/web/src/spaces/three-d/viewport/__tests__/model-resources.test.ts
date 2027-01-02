// Copyright (c) 2026 Orime, Inc.
// SPDX-License-Identifier: LicenseRef-Breatic-Source-Available-2.0

import { describe, expect, it, vi } from 'vitest';
import { Bone, BoxGeometry, BufferGeometry, Float32BufferAttribute, Group, InstancedMesh, LineBasicMaterial, LineSegments, Mesh, MeshStandardMaterial, Points, Skeleton, SkinnedMesh, Texture, Uint16BufferAttribute, Vector3 } from 'three';
import { ModelResourceCache, acquireMeasured } from '@web/spaces/three-d/viewport/model-resources';

/** Make a real Three model whose ownership can be inspected.
 * @throws {never} Never.
 */
function model(): Group {
  const root = new Group();
  const material = new MeshStandardMaterial({ map: new Texture() });
  root.add(new Mesh(new BoxGeometry(), material));
  return root;
}

/** Get the ordinary mesh in the real model fixture.
 * @throws {Error} When the fixture does not contain a mesh.
 */
function mesh(root: Group): Mesh<BoxGeometry, MeshStandardMaterial> {
  const found = root.children[0];
  if (!(found instanceof Mesh)) throw new Error('Fixture has no mesh');
  return found as Mesh<BoxGeometry, MeshStandardMaterial>;
}

/**
 * A registered model as the scene stores it, by address (inner#2171).
 * @param name - Its file name, which tells models apart.
 * @returns The model source.
 * @throws {never} Never.
 */
function modelAt(name: string): { kind: 'asset'; url: string; mimeType: 'model/gltf-binary'; sizeBytes: number } {
  return { kind: 'asset', url: `https://cdn.example/assets/${name}.glb`, mimeType: 'model/gltf-binary', sizeBytes: 2048 };
}

describe('scene model resource ownership (inner#1689)', () => {
  it('shares immutable geometry and texture, clones editable material, and releases at the last holder', async () => {
    const root = model();
    const geometryDispose = vi.spyOn(mesh(root).geometry, 'dispose');
    const texture = mesh(root).material.map;
    if (!texture) throw new Error('Fixture has no texture');
    const textureDispose = vi.spyOn(texture, 'dispose');
    const templateDispose = vi.spyOn(mesh(root).material, 'dispose');
    const load = vi.fn().mockResolvedValue(root);
    const cache = new ModelResourceCache(load);
    const a = cache.acquire(modelAt('model'));
    const b = cache.acquire(modelAt('model'));
    const [first, second] = await Promise.all([a.ready, b.ready]);
    expect(load).toHaveBeenCalledTimes(1);
    expect(mesh(first).geometry).toBe(mesh(second).geometry);
    expect(mesh(first).material.map).toBe(mesh(second).material.map);
    expect(mesh(first).material).not.toBe(mesh(second).material);
    mesh(first).material.color.setRGB(1, 0, 0);
    expect(mesh(second).material.color.getHex()).toBe(0xffffff);
    const firstDispose = vi.spyOn(mesh(first).material, 'dispose');
    a.release();
    a.release();
    expect(firstDispose).toHaveBeenCalledTimes(1);
    expect(geometryDispose).toHaveBeenCalledTimes(0);
    b.release();
    expect(geometryDispose).toHaveBeenCalledTimes(1);
    expect(textureDispose).toHaveBeenCalledTimes(1);
    expect(templateDispose).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['line', (): LineSegments | Points => new LineSegments(new BufferGeometry(), new LineBasicMaterial())],
    ['point', (): LineSegments | Points => new Points(new BufferGeometry(), new LineBasicMaterial())],
  ] as const)('gives copies their own %s material and releases its geometry at the last holder', async (_kind, create) => {
    const root = new Group();
    const primitive = create();
    root.add(primitive);
    const geometryDispose = vi.spyOn(primitive.geometry, 'dispose');
    const templateDispose = vi.spyOn(primitive.material as LineBasicMaterial, 'dispose');
    const cache = new ModelResourceCache(vi.fn().mockResolvedValue(root));
    const a = cache.acquire(modelAt('lines'));
    const b = cache.acquire(modelAt('lines'));
    const [first, second] = await Promise.all([a.ready, b.ready]);
    const firstPrimitive = first.children[0] as LineSegments | Points;
    expect(firstPrimitive.material).not.toBe((second.children[0] as LineSegments | Points).material);
    const firstDispose = vi.spyOn(firstPrimitive.material as LineBasicMaterial, 'dispose');
    a.release();
    expect(firstDispose).toHaveBeenCalledTimes(1);
    expect(templateDispose).toHaveBeenCalledTimes(0);
    b.release();
    expect(geometryDispose).toHaveBeenCalledTimes(1);
    expect(templateDispose).toHaveBeenCalledTimes(1);
  });

  it('releases the per-instance buffers of instanced meshes with each copy and with the template', async () => {
    const root = new Group();
    const template = new InstancedMesh(new BoxGeometry(), new MeshStandardMaterial(), 3);
    root.add(template);
    const templateDisposed = vi.fn();
    template.addEventListener('dispose', templateDisposed);
    const cache = new ModelResourceCache(vi.fn().mockResolvedValue(root));
    const lease = cache.acquire(modelAt('forest'));
    const copy = (await lease.ready).children[0] as InstancedMesh;
    expect(copy.instanceMatrix).not.toBe(template.instanceMatrix);
    const copyDisposed = vi.fn();
    copy.addEventListener('dispose', copyDisposed);
    lease.release();
    expect(copyDisposed).toHaveBeenCalledTimes(1);
    expect(templateDisposed).toHaveBeenCalledTimes(1);
  });

  it('releases a late model instead of attaching it after its holder left', async () => {
    const root = model();
    const dispose = vi.spyOn(mesh(root).geometry, 'dispose');
    let complete: (value: Group) => void = () => { throw new Error('Not started'); };
    const cache = new ModelResourceCache(() => new Promise<Group>((resolve) => { complete = resolve; }));
    const lease = cache.acquire(modelAt('late'));
    const rejected = expect(lease.ready).rejects.toMatchObject({ name: 'AbortError' });
    lease.release();
    complete(root);
    await rejected;
    expect(dispose).toHaveBeenCalledTimes(1);
  });

  it('gives copies independent skeletons and editable bone transforms', async () => {
    const root = new Group();
    const bone = new Bone();
    const skinned = new SkinnedMesh(new BoxGeometry(), new MeshStandardMaterial());
    skinned.add(bone);
    skinned.bind(new Skeleton([bone]));
    root.add(skinned);
    const cache = new ModelResourceCache(async () => root);
    const a = cache.acquire(modelAt('rig'));
    const b = cache.acquire(modelAt('rig'));
    const [first, second] = await Promise.all([a.ready, b.ready]);
    const firstSkin = first.children[0] as SkinnedMesh;
    const secondSkin = second.children[0] as SkinnedMesh;
    expect(firstSkin.skeleton).not.toBe(secondSkin.skeleton);
    firstSkin.skeleton.bones[0].position.x = 2;
    expect(secondSkin.skeleton.bones[0].position.x).toBe(0);
    a.release();
    b.release();
  });

  it('forgets a failed template when its holder releases and can load it again', async () => {
    const failure = new Error('Could not load');
    const root = model();
    const load = vi.fn().mockRejectedValueOnce(failure).mockResolvedValueOnce(root);
    const cache = new ModelResourceCache(load);
    const failed = cache.acquire(modelAt('retry'));
    await expect(failed.ready).rejects.toBe(failure);
    failed.release();
    const retried = cache.acquire(modelAt('retry'));
    const instance = await retried.ready;
    expect(instance.children).toHaveLength(1);
    expect(load).toHaveBeenCalledTimes(2);
    cache.dispose();
    retried.release();
  });


  it('measures a placement from the shared template, and the viewport reuses it without loading again', async () => {
    const root = model();
    root.children[0]!.position.set(2, 0.5, -1);
    const geometryDispose = vi.spyOn(mesh(root).geometry, 'dispose');
    const load = vi.fn().mockResolvedValue(root);
    const cache = new ModelResourceCache(load);
    const placing = acquireMeasured(cache, modelAt('model'));
    await expect(placing.bounds).resolves.toEqual({ center: [2, 0.5, -1], min: [1.5, 0, -1.5] });
    const viewport = cache.acquire(modelAt('model'));
    placing.release();
    await viewport.ready;
    expect(load).toHaveBeenCalledTimes(1);
    expect(geometryDispose).not.toHaveBeenCalled();
    viewport.release();
    expect(geometryDispose).toHaveBeenCalledTimes(1);
  });

  it('measures a turned part by its own corners, so what is put on the ground touches it', async () => {
    const root = new Group();
    root.add(new Mesh(new BufferGeometry().setFromPoints([new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(0, 1, 0)])));
    root.rotation.z = -Math.PI * 3 / 4;
    const placing = acquireMeasured(new ModelResourceCache(vi.fn().mockResolvedValue(root)), modelAt('model'));
    const { min } = await placing.bounds;
    expect(min[1]).toBeCloseTo(-Math.SQRT1_2);
    placing.release();
  });

  it('measures a skin by where its bones are', async () => {
    const geometry = new BufferGeometry().setFromPoints([new Vector3(0, 0, 0), new Vector3(1, 0, 0), new Vector3(0, 1, 0)]);
    geometry.setAttribute('skinIndex', new Uint16BufferAttribute(new Uint16Array(12), 4));
    geometry.setAttribute('skinWeight', new Float32BufferAttribute([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0], 4));
    const [root, bone, skin] = [new Group(), new Bone(), new SkinnedMesh(geometry, new MeshStandardMaterial())];
    root.add(skin, bone);
    skin.bind(new Skeleton([bone]));
    bone.position.y = 2;
    const placing = acquireMeasured(new ModelResourceCache(vi.fn().mockResolvedValue(root)), modelAt('model'));
    expect((await placing.bounds).min[1]).toBeCloseTo(2);
    placing.release();
  });

  it('releases a placement still held when the viewport goes away', async () => {
    const root = model();
    const geometryDispose = vi.spyOn(mesh(root).geometry, 'dispose');
    const cache = new ModelResourceCache(vi.fn().mockResolvedValue(root));
    const placing = acquireMeasured(cache, modelAt('model'));
    await placing.bounds;
    cache.dispose();
    expect(geometryDispose).toHaveBeenCalledTimes(1);
    placing.release();
    expect(geometryDispose).toHaveBeenCalledTimes(1);
  });

  it('rejects the placement of a model that cannot load', async () => {
    const cache = new ModelResourceCache(vi.fn().mockRejectedValue(new Error('unreachable')));
    const placing = acquireMeasured(cache, modelAt('model'));
    await expect(placing.bounds).rejects.toThrow('unreachable');
    placing.release();
  });

});
