// Small pictures of every block for the palette, drawn with the same models as the 3D view
// into one sprite sheet.

import * as THREE from 'three';
import { blockDefs, stateId } from '../core/blocks';
import { Volume } from '../core/volume';
import { meshVolume, type MeshData } from './mesher';
import type { Bakery } from './models';

export const ICON_CELL = 64;
const COLUMNS = 40;

/** The state shown for a block in the palette. */
export function iconState(block: string): number {
  const def = blockDefs.get(block);
  const props: Record<string, string> = {};
  if (def) {
    if (block.endsWith('_stairs')) props.facing = 'south';
    if (block.endsWith('_fence') || block === 'iron_bars' || block.endsWith('_pane') || block.endsWith('_bars')) {
      if ('east' in def.props) props.east = 'true';
      if ('west' in def.props) props.west = 'true';
    }
    if (block.endsWith('_wall') && 'east' in def.props) {
      props.east = 'low';
      props.west = 'low';
    }
    if (block.endsWith('_leaves')) props.persistent = 'true';
    if (def.props.facing?.includes('south') && !block.endsWith('_stairs') && !block.endsWith('_door') && !block.endsWith('_trapdoor')) {
      // Fronts turn towards the viewer.
      if (/(furnace|smoker|chest|pumpkin|lantern$|loom|dispenser|dropper|barrel|beehive|bee_nest|lectern|observer|crafter|bookshelf)/.test(block)) {
        props.facing = 'north';
      }
    }
  }
  return stateId(block, props);
}

function geometryOf(data: MeshData): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
  g.setAttribute('color', new THREE.BufferAttribute(data.colors, 4, true));
  g.setIndex(new THREE.BufferAttribute(data.indices, 1));
  return g;
}

export class IconSheet {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private index = new Map<string, number>();
  private queue: string[] = [];
  private target: THREE.WebGLRenderTarget;
  private camera: THREE.OrthographicCamera;
  private scene = new THREE.Scene();
  private url = '';
  private done = 0;
  private running = false;
  /** Called with the sheet's new image address whenever more icons are ready. */
  onUpdate?: (url: string, done: number, total: number) => void;

  constructor(
    private renderer: THREE.WebGLRenderer,
    private bakery: Bakery,
    private opaque: THREE.Material,
    private translucent: THREE.Material,
    private syncAtlas: () => void,
    blocks: string[],
  ) {
    blocks.forEach((b, i) => this.index.set(b, i));
    this.queue = [...blocks];
    this.canvas = document.createElement('canvas');
    this.canvas.width = COLUMNS * ICON_CELL;
    this.canvas.height = Math.max(1, Math.ceil(blocks.length / COLUMNS)) * ICON_CELL;
    this.ctx = this.canvas.getContext('2d')!;
    this.target = new THREE.WebGLRenderTarget(ICON_CELL, ICON_CELL, { samples: 4 });
    const r = 0.84;
    this.camera = new THREE.OrthographicCamera(-r, r, r, -r, 0.1, 10);
    this.camera.position.set(0.5 - 2, 0.5 + 1.64, 0.5 - 2);
    this.camera.lookAt(0.5, 0.5, 0.5);
    this.camera.updateMatrixWorld();
  }

  /** Columns and rows of the sheet, for CSS background sizing. */
  get columns(): number {
    return COLUMNS;
  }

  get rows(): number {
    return this.canvas.height / ICON_CELL;
  }

  /** The cell of a block as column and row, or undefined when the block has no icon. */
  cell(block: string): [number, number] | undefined {
    const i = this.index.get(block);
    return i === undefined ? undefined : [i % COLUMNS, Math.floor(i / COLUMNS)];
  }

  start() {
    if (this.running) return;
    this.running = true;
    const step = () => {
      const started = performance.now();
      let count = 0;
      while (this.queue.length > 0 && performance.now() - started < 10) {
        this.render(this.queue.shift()!);
        count++;
      }
      this.done += count;
      const total = this.index.size;
      if (this.queue.length === 0 || this.done % 320 < count) this.publish(total);
      if (this.queue.length > 0) setTimeout(step, 0);
      else this.target.dispose();
    };
    setTimeout(step, 0);
  }

  private publish(total: number) {
    const done = this.done;
    this.canvas.toBlob((blob) => {
      if (!blob) return;
      const old = this.url;
      this.url = URL.createObjectURL(blob);
      this.onUpdate?.(this.url, done, total);
      if (old) setTimeout(() => URL.revokeObjectURL(old), 2000);
    });
  }

  private render(block: string) {
    const i = this.index.get(block);
    if (i === undefined) return;
    const volume = new Volume(1, 1, 1);
    volume.data[0] = iconState(block);
    const mesh = meshVolume(volume, this.bakery);
    this.syncAtlas();
    const objects: THREE.Mesh[] = [];
    if (mesh.opaque) objects.push(new THREE.Mesh(geometryOf(mesh.opaque), this.opaque));
    if (mesh.translucent) objects.push(new THREE.Mesh(geometryOf(mesh.translucent), this.translucent));
    if (objects.length === 0) return;
    for (const o of objects) {
      o.frustumCulled = false;
      this.scene.add(o);
    }
    const renderer = this.renderer;
    const previous = renderer.getRenderTarget();
    renderer.setRenderTarget(this.target);
    renderer.setClearColor(0x000000, 0);
    renderer.clear();
    renderer.render(this.scene, this.camera);
    const pixels = new Uint8Array(ICON_CELL * ICON_CELL * 4);
    renderer.readRenderTargetPixels(this.target, 0, 0, ICON_CELL, ICON_CELL, pixels);
    renderer.setRenderTarget(previous);
    for (const o of objects) {
      this.scene.remove(o);
      o.geometry.dispose();
    }
    const img = this.ctx.createImageData(ICON_CELL, ICON_CELL);
    for (let y = 0; y < ICON_CELL; y++) {
      const src = (ICON_CELL - 1 - y) * ICON_CELL * 4;
      img.data.set(pixels.subarray(src, src + ICON_CELL * 4), y * ICON_CELL * 4);
    }
    this.ctx.putImageData(img, (i % COLUMNS) * ICON_CELL, Math.floor(i / COLUMNS) * ICON_CELL);
  }
}
