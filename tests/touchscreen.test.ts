// The touchscreen on the 3D model: where a tap lands, and how close the
// camera comes
import { beforeAll, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { PROFILES } from '../src/sim/profiles';
import { AD5XModel } from '../src/view/ad5x';
import { Creator5Model } from '../src/view/creator5';
import { asPanel } from '../src/helix/helixscreen';
import { screenPoint, viewingDistance } from '../src/view/touchscreen';

// the models draw their textures on canvases: any call will do
beforeAll(() => {
  const ctx: unknown = new Proxy({}, { get: () => () => ctx, set: () => true });
  vi.stubGlobal('document', { createElement: () => ({ width: 0, height: 0, getContext: () => ctx }) });
});

describe('the live touchscreen', () => {
  it('maps a hit to the screen\'s pixels, the top row first', () => {
    expect(screenPoint({ x: 0, y: 1 }, 800, 480)).toEqual([0, 0]);
    expect(screenPoint({ x: 1, y: 0 }, 800, 480)).toEqual([799, 479]);
    expect(screenPoint({ x: 0.25, y: 0.75 }, 800, 480)).toEqual([200, 120]);
  });

  it('stands far enough for the whole face, in a wide view and in a tall one', () => {
    for (const aspect of [1.6, 0.5]) {
      const cam = new THREE.PerspectiveCamera(40, aspect, 1, 5000);
      cam.position.z = viewingDistance(80, 48, 40, aspect);
      cam.updateMatrixWorld(true);
      const corner = new THREE.Vector3(40, 24, 0).project(cam);
      expect(Math.max(corner.x, corner.y)).toBeCloseTo(0.8, 5);
    }
  });

  it.each([['creator5pro', Creator5Model], ['ad5x', AD5XModel]] as const)('%s has a 5 x 3 face looking out at the front', (id, Model) => {
    const m = new Model(PROFILES.find((p) => p.id === id)!);
    m.root.updateMatrixWorld(true);
    const { width, height } = (m.screenFace!.geometry as THREE.PlaneGeometry).parameters;
    expect(width / height).toBeCloseTo(800 / 480, 1);
    const out = m.screenFace!.getWorldDirection(new THREE.Vector3());
    expect(out.z).toBeGreaterThan(0.9); // the door's side
    expect(out.y).toBeGreaterThan(0);   // leaning back
    m.setPowered(false);
    expect(m.screenFace!.visible).toBe(false);
  });

  it('keeps the panel at its size and its picture readable', () => {
    const asked: unknown[] = [];
    const canvas = { getContext: (...a: unknown[]) => asked.push(a) } as unknown as HTMLCanvasElement;
    const added: string[] = [];
    class Win { addEventListener(type: string) { added.push(type); } }
    const win = new Win() as unknown as Window;
    let helix = true;
    asPanel(canvas, win, () => helix);
    canvas.getContext('webgl2', { alpha: false });
    expect(asked).toEqual([['webgl2', { alpha: false, preserveDrawingBuffer: true }]]);
    for (const t of ['focus', 'resize', 'resize']) win.addEventListener(t, () => {});
    helix = false; // the page's own
    win.addEventListener('resize', () => {});
    expect(added).toEqual(['focus', 'resize']);
  });
});
