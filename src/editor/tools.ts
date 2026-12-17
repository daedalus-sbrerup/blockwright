// The editing tools. Each one turns pointer input on the 3D view into an edit.

import { AIR, displayName, stateOf, withProps } from '../core/blocks';
import { mergesIntoDoubleSlab } from '../core/placement';
import { brush, line, shape } from '../core/shapes';
import { Volume } from '../core/volume';
import { boxContains, boxFromCorners, boxSize, posKey, type Box } from '../core/world';
import { DIR_VEC } from '../render/models';
import type { RayHit } from '../render/raycast';
import type { PointerInfo } from '../render/viewport';
import type { Editor, Stroke } from './editor';
import type { ToolId } from './store';

type Cell = [number, number, number];

export abstract class Tool {
  /** True while a drag is in progress. */
  busy = false;
  constructor(protected ed: Editor) {}
  onHover(_e: PointerInfo) {}
  onDown(_e: PointerInfo) {}
  onDrag(_e: PointerInfo) {}
  onUp(_e: PointerInfo) {}
  onCancel() {}
  /** A right click without dragging. */
  onSecondary(_e: PointerInfo) {}
  /** Return true to use the wheel for the tool instead of zooming. */
  onWheel(_delta: number, _e: PointerInfo): boolean {
    return false;
  }
  onKey(_key: string, _e: KeyboardEvent): boolean {
    return false;
  }
  deactivate() {
    this.onCancel();
  }

  protected sizeText(box: Box): string {
    const [x, y, z] = boxSize(box);
    return `${x} × ${y} × ${z}`;
  }

  /** Grows a box by a number of layers along a direction (negative shrinks towards the other side). */
  protected extend(box: Box, dir: number, layers: number): Box {
    if (layers === 0) return box;
    const d = DIR_VEC[dir];
    const out: Box = { min: [...box.min], max: [...box.max] };
    for (let a = 0; a < 3; a++) {
      const amount = d[a] * layers;
      if (amount > 0) out.max[a] += amount;
      else if (amount < 0) out.min[a] += amount;
    }
    return out;
  }

  /** Shows a set of cells as ghost blocks, or as an outline when there are too many. */
  protected preview(box: Box, fill: (set: (x: number, y: number, z: number) => void) => void, id: number) {
    const view = this.ed.viewport;
    view.setPreviewBox(box);
    if (!this.ed.canGhost(box) || id === AIR) {
      view.setGhost(null);
      return;
    }
    const [sx, sy, sz] = boxSize(box);
    const volume = new Volume(sx, sy, sz);
    fill((x, y, z) => {
      if (boxContains(box, x, y, z)) volume.set(x - box.min[0], y - box.min[1], z - box.min[2], id);
    });
    view.setGhost(volume, box.min[0], box.min[1], box.min[2]);
  }

  protected clearPreview() {
    this.ed.viewport.setGhost(null);
    this.ed.viewport.setPreviewBox(null);
    this.ed.setHint('');
  }
}

// ---------------------------------------------------------------------------- place

class PlaceTool extends Tool {
  private stroke: Stroke | null = null;
  private ghostKey = '';
  private warned = false;

  onHover(e: PointerInfo) {
    const view = this.ed.viewport;
    const hit = this.ed.pick(e);
    if (!hit) {
      view.setHover(null);
      view.setGhost(null);
      this.ghostKey = '';
      return;
    }
    view.setHover(hit.ground ? null : hit);
    const current = this.ed.currentBlock();
    if (!hit.ground && mergesIntoDoubleSlab(current, hit.id, hit.face)) {
      view.setGhost(null);
      this.ghostKey = '';
      return;
    }
    const [x, y, z] = this.ed.adjacent(hit);
    if (!this.ed.layerShown(y)) {
      // Nothing can be placed in a hidden layer, so no preview either.
      view.setGhost(null);
      this.ghostKey = '';
      return;
    }
    const p = this.ed.placement(hit);
    const key = `${p.id}`;
    if (key !== this.ghostKey) {
      const volume = new Volume(1, 1, 1);
      volume.data[0] = p.id;
      view.setGhost(volume, x, y, z);
      this.ghostKey = key;
    } else {
      view.moveGhost(x, y, z);
    }
  }

  onDown(e: PointerInfo) {
    this.stroke = this.ed.begin('Place blocks');
    this.warned = false;
    this.busy = true;
    this.ed.viewport.setGhost(null);
    this.ghostKey = '';
    this.apply(e);
  }

  onDrag(e: PointerInfo) {
    this.apply(e);
  }

  private apply(e: PointerInfo) {
    const stroke = this.stroke;
    if (!stroke) return;
    const tx = stroke.tx;
    const world = this.ed.world;
    // Blocks placed by this stroke are see-through, so the stroke paints over the surface it started on.
    const hit = this.ed.pick(e, { ignore: (x, y, z) => tx.touched(x, y, z) && tx.original(x, y, z) === AIR });
    if (!hit) return;
    this.ed.viewport.setHover(hit.ground ? null : hit);
    const current = this.ed.currentBlock();
    if (!hit.ground && mergesIntoDoubleSlab(current, hit.id, hit.face)) {
      if (!tx.touched(hit.x, hit.y, hit.z)) stroke.set(hit.x, hit.y, hit.z, withProps(hit.id, { type: 'double' }));
      return;
    }
    const [x, y, z] = this.ed.adjacent(hit);
    if (!stroke.allows(y)) {
      if (!this.warned) this.ed.toast('That spot is in a hidden layer, so nothing was placed. Page Up shows the next layer.', 'info');
      this.warned = true;
      return;
    }
    if (tx.touched(x, y, z) || world.get(x, y, z) !== AIR) return;
    const p = this.ed.placement(hit);
    stroke.set(x, y, z, p.id);
    for (const extra of p.extra) {
      if (world.get(x + extra.dx, y + extra.dy, z + extra.dz) === AIR) stroke.set(x + extra.dx, y + extra.dy, z + extra.dz, extra.id);
    }
  }

  onUp() {
    if (this.stroke) this.ed.commit(this.stroke);
    this.stroke = null;
    this.busy = false;
  }

  onCancel() {
    if (this.stroke) this.ed.cancel(this.stroke);
    this.stroke = null;
    this.busy = false;
    this.ghostKey = '';
  }

  onSecondary(e: PointerInfo) {
    const hit = this.ed.pick(e);
    if (!hit || hit.ground) return;
    const stroke = this.ed.begin('Erase block');
    stroke.set(hit.x, hit.y, hit.z, AIR);
    this.ed.commit(stroke);
    this.ed.viewport.setHover(null);
  }
}

// ---------------------------------------------------------------------------- erase

class EraseTool extends Tool {
  private stroke: Stroke | null = null;

  onHover(e: PointerInfo) {
    const hit = this.ed.pick(e);
    this.ed.viewport.setHover(hit && !hit.ground ? hit : null, false);
  }

  onDown(e: PointerInfo) {
    this.stroke = this.ed.begin('Erase blocks');
    this.busy = true;
    this.apply(e);
  }

  onDrag(e: PointerInfo) {
    this.apply(e);
  }

  private apply(e: PointerInfo) {
    const stroke = this.stroke;
    if (!stroke) return;
    const tx = stroke.tx;
    // Cells already erased still stop the ray, so one stroke peels a single layer.
    const hit = this.ed.pick(e, { extra: (x, y, z) => tx.touched(x, y, z) });
    if (!hit || hit.ground || tx.touched(hit.x, hit.y, hit.z)) {
      this.ed.viewport.setHover(null);
      return;
    }
    stroke.set(hit.x, hit.y, hit.z, AIR);
    this.ed.viewport.setHover(null);
  }

  onUp() {
    if (this.stroke) this.ed.commit(this.stroke);
    this.stroke = null;
    this.busy = false;
  }

  onCancel() {
    if (this.stroke) this.ed.cancel(this.stroke);
    this.stroke = null;
    this.busy = false;
  }
}

// ---------------------------------------------------------------------------- brush

class BrushTool extends Tool {
  private stroke: Stroke | null = null;
  private lastCenter = '';

  private center(hit: RayHit): Cell {
    const o = this.ed.state.options;
    if (o.brushMode === 'add' && (o.brushSize <= 2 || hit.ground)) return this.ed.adjacent(hit);
    return [hit.x, hit.y, hit.z];
  }

  private extent(c: Cell): Box {
    const size = this.ed.state.options.brushSize;
    const lo = -Math.floor((size - 1) / 2);
    const hi = Math.floor(size / 2);
    return { min: [c[0] + lo, c[1] + lo, c[2] + lo], max: [c[0] + hi, c[1] + hi, c[2] + hi] };
  }

  onHover(e: PointerInfo) {
    const hit = this.ed.pick(e);
    const view = this.ed.viewport;
    view.setHover(null);
    if (!hit || (hit.ground && this.ed.state.options.brushMode !== 'add')) {
      view.setPreviewBox(null);
      return;
    }
    view.setPreviewBox(this.extent(this.center(hit)));
  }

  onDown(e: PointerInfo) {
    const mode = this.ed.state.options.brushMode;
    this.stroke = this.ed.begin(mode === 'add' ? 'Brush' : mode === 'erase' ? 'Erase with brush' : 'Paint');
    this.busy = true;
    this.lastCenter = '';
    this.apply(e);
  }

  onDrag(e: PointerInfo) {
    this.apply(e);
  }

  private apply(e: PointerInfo) {
    const stroke = this.stroke;
    if (!stroke) return;
    const tx = stroke.tx;
    const o = this.ed.state.options;
    const world = this.ed.world;
    const hit =
      o.brushMode === 'add'
        ? this.ed.pick(e, { ignore: (x, y, z) => tx.touched(x, y, z) && tx.original(x, y, z) === AIR })
        : o.brushMode === 'erase'
          ? this.ed.pick(e, { extra: (x, y, z) => tx.touched(x, y, z) })
          : this.ed.pick(e);
    if (!hit || (hit.ground && o.brushMode !== 'add')) return;
    const c = this.center(hit);
    this.ed.viewport.setPreviewBox(this.extent(c));
    const key = c.join(',');
    if (key === this.lastCenter) return;
    this.lastCenter = key;
    const id = this.ed.currentBlock();
    brush(o.brushShape, c[0], c[1], c[2], o.brushSize, (x, y, z) => {
      const existing = world.get(x, y, z);
      if (o.brushMode === 'add') {
        if (existing === AIR) stroke.set(x, y, z, id);
      } else if (o.brushMode === 'erase') {
        if (existing !== AIR) stroke.set(x, y, z, AIR);
      } else if (existing !== AIR && existing !== id && !tx.touched(x, y, z)) {
        stroke.set(x, y, z, id);
      }
    });
  }

  onUp() {
    if (this.stroke) this.ed.commit(this.stroke);
    this.stroke = null;
    this.busy = false;
  }

  onCancel() {
    if (this.stroke) this.ed.cancel(this.stroke);
    this.stroke = null;
    this.busy = false;
    this.ed.viewport.setPreviewBox(null);
  }
}

// ---------------------------------------------------------------------------- line

class LineTool extends Tool {
  private a: Cell | null = null;
  private b: Cell | null = null;

  onHover(e: PointerInfo) {
    const hit = this.ed.pick(e);
    this.ed.viewport.setHover(hit && !hit.ground ? hit : null);
    if (hit) {
      const c = this.ed.adjacent(hit);
      this.ed.viewport.setPreviewBox({ min: c, max: c });
    } else {
      this.ed.viewport.setPreviewBox(null);
    }
  }

  onDown(e: PointerInfo) {
    const hit = this.ed.pick(e);
    if (!hit) return;
    this.a = this.ed.adjacent(hit);
    this.b = this.a;
    this.busy = true;
    this.ed.viewport.setHover(null);
    this.show();
  }

  onDrag(e: PointerInfo) {
    if (!this.a) return;
    const hit = this.ed.pick(e);
    if (!hit) return;
    const b = this.ed.adjacent(hit);
    if (e.shift) b[1] = this.a[1]; // keep the line level
    if (this.b && b[0] === this.b[0] && b[1] === this.b[1] && b[2] === this.b[2]) return;
    this.b = b;
    this.show();
  }

  private show() {
    if (!this.a || !this.b) return;
    const a = this.a;
    const b = this.b;
    const box = boxFromCorners(a, b);
    this.preview(box, (set) => line(a, b, set), this.ed.currentBlock());
    const len = Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1]), Math.abs(b[2] - a[2])) + 1;
    this.ed.setHint(`Line of ${len} blocks`);
  }

  onUp() {
    if (this.a && this.b) {
      const stroke = this.ed.begin('Line');
      const id = this.ed.currentBlock();
      line(this.a, this.b, (x, y, z) => stroke.set(x, y, z, id));
      this.ed.commit(stroke);
    }
    this.onCancel();
  }

  onCancel() {
    this.a = this.b = null;
    this.busy = false;
    this.clearPreview();
  }
}

// ---------------------------------------------------------------------------- shape

class ShapeTool extends Tool {
  private a: Cell | null = null;
  private b: Cell | null = null;
  private face = 1;
  private height = 0;
  private carve = false;
  private square = false;

  onHover(e: PointerInfo) {
    const hit = this.ed.pick(e);
    this.ed.viewport.setHover(hit && !hit.ground ? hit : null);
    if (hit) {
      const c = this.ed.adjacent(hit);
      this.ed.viewport.setPreviewBox({ min: c, max: c });
    } else {
      this.ed.viewport.setPreviewBox(null);
    }
  }

  onDown(e: PointerInfo) {
    const hit = this.ed.pick(e);
    if (!hit) return;
    this.a = this.ed.adjacent(hit);
    this.b = this.a;
    this.face = hit.face;
    this.height = 0;
    this.busy = true;
    this.carve = e.ctrl;
    this.square = e.shift;
    this.ed.viewport.setHover(null);
    this.show();
  }

  onDrag(e: PointerInfo) {
    if (!this.a) return;
    this.carve = e.ctrl;
    this.square = e.shift;
    const hit = this.ed.pick(e);
    if (hit) this.b = this.ed.adjacent(hit);
    this.show();
  }

  onWheel(delta: number): boolean {
    if (!this.busy) return false;
    this.height += delta < 0 ? 1 : -1;
    this.show();
    return true;
  }

  private box(): Box | null {
    if (!this.a || !this.b) return null;
    const a = this.a;
    let b: Cell = [...this.b];
    if (this.square) {
      // Equal sides on the two axes of the surface that was clicked.
      const axes = [0, 1, 2].filter((i) => DIR_VEC[this.face][i] === 0);
      const d0 = b[axes[0]] - a[axes[0]];
      const d1 = b[axes[1]] - a[axes[1]];
      const m = Math.max(Math.abs(d0), Math.abs(d1));
      b[axes[0]] = a[axes[0]] + (d0 < 0 ? -m : m);
      b[axes[1]] = a[axes[1]] + (d1 < 0 ? -m : m);
    }
    let box: Box;
    if (this.ed.state.options.shapeCentered) {
      const mirrored: Cell = [2 * a[0] - b[0], 2 * a[1] - b[1], 2 * a[2] - b[2]];
      box = boxFromCorners(mirrored, b);
      b = mirrored;
    } else {
      box = boxFromCorners(a, b);
    }
    return this.extend(box, this.face, this.height);
  }

  private show() {
    const box = this.box();
    if (!box) return;
    const o = this.ed.state.options;
    this.preview(box, (set) => shape(o.shapeKind, o.shapeFill, box, set), this.carve ? AIR : this.ed.currentBlock());
    this.ed.setHint(`${this.sizeText(box)}${this.carve ? ' · carving' : ''} · wheel changes the height`);
  }

  onUp() {
    const box = this.box();
    if (box) {
      const o = this.ed.state.options;
      const id = this.carve ? AIR : this.ed.currentBlock();
      const stroke = this.ed.begin(this.carve ? 'Carve' : o.shapeKind.charAt(0).toUpperCase() + o.shapeKind.slice(1));
      shape(o.shapeKind, o.shapeFill, box, (x, y, z) => stroke.set(x, y, z, id));
      this.ed.commit(stroke);
    }
    this.onCancel();
  }

  onCancel() {
    this.a = this.b = null;
    this.busy = false;
    this.clearPreview();
  }
}

// ---------------------------------------------------------------------------- fill

const FILL_LIMIT = 400_000;
const NEIGHBOURS: Cell[] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

class FillTool extends Tool {
  onHover(e: PointerInfo) {
    const hit = this.ed.pick(e);
    this.ed.viewport.setHover(hit && !hit.ground ? hit : null, this.ed.state.options.fillMode === 'air');
  }

  onDown(e: PointerInfo) {
    const hit = this.ed.pick(e);
    if (!hit) return;
    const o = this.ed.state.options;
    const world = this.ed.world;
    const id = this.ed.currentBlock();
    const selection = this.ed.state.selection;

    if (o.fillMode === 'all') {
      if (hit.ground) return;
      const s = stateOf(hit.id);
      const n = this.ed.replaceBlocks(s.block, stateOf(id).block, true, !!selection);
      this.ed.toast(`Replaced ${n.toLocaleString()} ${displayName(s.name)} blocks.`, 'success');
      return;
    }

    let start: Cell;
    let match: (cell: number) => boolean;
    let bounds: Box | null = selection;
    if (o.fillMode === 'air') {
      start = this.ed.adjacent(hit);
      match = (cell) => cell === AIR;
      // Empty space has no natural edge: stay inside the selection, or the build's own box.
      bounds = selection ?? world.bounds();
      if (!bounds) return;
    } else {
      if (hit.ground) return;
      start = [hit.x, hit.y, hit.z];
      const targetBlock = stateOf(hit.id).block;
      match = e.shift ? (cell) => cell !== AIR && stateOf(cell).block === targetBlock : (cell) => cell === hit.id;
    }
    if (bounds && !boxContains(bounds, start[0], start[1], start[2])) {
      this.ed.toast(selection ? 'Click inside the selection to fill there.' : 'Click inside the build to fill empty space.', 'info');
      return;
    }

    const seen = new Set<number>([posKey(start[0], start[1], start[2])]);
    const queue: Cell[] = [start];
    const cells: Cell[] = [];
    while (queue.length > 0) {
      const c = queue.pop()!;
      cells.push(c);
      if (cells.length > FILL_LIMIT) {
        this.ed.toast('That area is too large to fill in one go. Select a smaller area first.', 'error');
        return;
      }
      for (const d of NEIGHBOURS) {
        const x = c[0] + d[0];
        const y = c[1] + d[1];
        const z = c[2] + d[2];
        if (bounds && !boxContains(bounds, x, y, z)) continue;
        const key = posKey(x, y, z);
        if (seen.has(key) || !match(world.get(x, y, z))) continue;
        seen.add(key);
        queue.push([x, y, z]);
      }
    }
    const stroke = this.ed.begin('Fill');
    for (const [x, y, z] of cells) stroke.set(x, y, z, id);
    this.ed.commit(stroke);
  }
}

// ---------------------------------------------------------------------------- extrude

const EXTRUDE_LIMIT = 60_000;

class ExtrudeTool extends Tool {
  private stroke: Stroke | null = null;
  private region: { x: number; y: number; z: number; id: number }[] = [];
  private face = 1;
  private anchor: Cell = [0, 0, 0];
  private amount = 0;

  onHover(e: PointerInfo) {
    const hit = this.ed.pick(e);
    this.ed.viewport.setHover(hit && !hit.ground ? hit : null);
  }

  /** The blocks that share the clicked surface: connected, in the same plane, with that side open. */
  private surface(hit: RayHit): { x: number; y: number; z: number; id: number }[] {
    const world = this.ed.world;
    const d = DIR_VEC[hit.face];
    const sameBlock = this.ed.state.options.extrudeSameBlock;
    const block = stateOf(hit.id).block;
    const inPlane = NEIGHBOURS.filter((n) => n[0] * d[0] + n[1] * d[1] + n[2] * d[2] === 0);
    const ok = (x: number, y: number, z: number) => {
      const id = world.get(x, y, z);
      if (id === AIR) return false;
      if (sameBlock && stateOf(id).block !== block) return false;
      return world.get(x + d[0], y + d[1], z + d[2]) === AIR;
    };
    const out: { x: number; y: number; z: number; id: number }[] = [];
    const seen = new Set<number>([posKey(hit.x, hit.y, hit.z)]);
    const queue: Cell[] = [[hit.x, hit.y, hit.z]];
    while (queue.length > 0 && out.length < EXTRUDE_LIMIT) {
      const c = queue.pop()!;
      out.push({ x: c[0], y: c[1], z: c[2], id: world.get(c[0], c[1], c[2]) });
      for (const n of inPlane) {
        const x = c[0] + n[0];
        const y = c[1] + n[1];
        const z = c[2] + n[2];
        const key = posKey(x, y, z);
        if (seen.has(key) || !ok(x, y, z)) continue;
        seen.add(key);
        queue.push([x, y, z]);
      }
    }
    return out;
  }

  onDown(e: PointerInfo) {
    const hit = this.ed.pick(e);
    if (!hit || hit.ground) return;
    this.region = this.surface(hit);
    this.face = hit.face;
    this.anchor = [hit.point[0], hit.point[1], hit.point[2]];
    this.amount = 0;
    this.stroke = this.ed.begin('Extrude');
    this.busy = true;
    this.ed.viewport.setHover(null);
    this.ed.setHint(`${this.region.length.toLocaleString()} blocks · drag out to add layers, in to remove`);
  }

  onDrag(e: PointerInfo) {
    if (!this.stroke) return;
    // How far along the surface's normal the pointer has moved: the closest point of that axis to the view ray.
    const { origin, dir } = this.ed.viewport.ray(e.x, e.y);
    const n = DIR_VEC[this.face];
    const w: Cell = [this.anchor[0] - origin[0], this.anchor[1] - origin[1], this.anchor[2] - origin[2]];
    const b = n[0] * dir[0] + n[1] * dir[1] + n[2] * dir[2];
    const d = n[0] * w[0] + n[1] * w[1] + n[2] * w[2];
    const ee = dir[0] * w[0] + dir[1] * w[1] + dir[2] * w[2];
    const denom = 1 - b * b;
    if (Math.abs(denom) < 1e-4) return;
    const t = (b * ee - d) / denom;
    const amount = Math.max(-64, Math.min(64, Math.round(t)));
    if (amount === this.amount) return;
    this.amount = amount;
    this.stroke.tx.rollback();
    if (amount > 0) {
      for (let k = 1; k <= amount; k++) {
        for (const c of this.region) this.stroke.set(c.x + n[0] * k, c.y + n[1] * k, c.z + n[2] * k, c.id);
      }
    } else {
      for (let k = 0; k < -amount; k++) {
        for (const c of this.region) this.stroke.set(c.x - n[0] * k, c.y - n[1] * k, c.z - n[2] * k, AIR);
      }
    }
    this.ed.viewport.invalidate();
    this.ed.setHint(amount === 0 ? 'Drag out to add layers, in to remove' : `${amount > 0 ? '+' : '−'}${Math.abs(amount)} ${Math.abs(amount) === 1 ? 'layer' : 'layers'}`);
  }

  onUp() {
    if (this.stroke) this.ed.commit(this.stroke);
    this.stroke = null;
    this.busy = false;
    this.ed.setHint('');
  }

  onCancel() {
    if (this.stroke) this.ed.cancel(this.stroke);
    this.stroke = null;
    this.busy = false;
    this.ed.setHint('');
  }
}

// ---------------------------------------------------------------------------- select

class SelectTool extends Tool {
  private a: Cell | null = null;
  private b: Cell | null = null;
  private face = 1;
  private height = 0;

  private cell(hit: RayHit): Cell {
    return hit.ground ? this.ed.adjacent(hit) : [hit.x, hit.y, hit.z];
  }

  onHover(e: PointerInfo) {
    const hit = this.ed.pick(e);
    this.ed.viewport.setHover(hit && !hit.ground ? hit : null, false);
  }

  onDown(e: PointerInfo) {
    const hit = this.ed.pick(e);
    if (!hit) {
      this.ed.setSelection(null);
      return;
    }
    const c = this.cell(hit);
    const existing = this.ed.state.selection;
    if (e.shift && existing) {
      this.ed.setSelection({
        min: [Math.min(existing.min[0], c[0]), Math.min(existing.min[1], c[1]), Math.min(existing.min[2], c[2])],
        max: [Math.max(existing.max[0], c[0]), Math.max(existing.max[1], c[1]), Math.max(existing.max[2], c[2])],
      });
      return;
    }
    this.a = c;
    this.b = c;
    this.face = hit.ground ? 1 : hit.face;
    this.height = 0;
    this.busy = true;
    this.ed.viewport.setHover(null);
    this.show();
  }

  onDrag(e: PointerInfo) {
    if (!this.a) return;
    const hit = this.ed.pick(e);
    if (!hit) return;
    const b = this.cell(hit);
    if (this.b && b[0] === this.b[0] && b[1] === this.b[1] && b[2] === this.b[2]) return;
    this.b = b;
    this.show();
  }

  onWheel(delta: number): boolean {
    if (!this.busy) return false;
    this.height += delta < 0 ? 1 : -1;
    this.show();
    return true;
  }

  private show() {
    if (!this.a || !this.b) return;
    const box = this.extend(boxFromCorners(this.a, this.b), this.face, this.height);
    this.ed.setSelection(box);
    this.ed.setHint(`${this.sizeText(box)} · wheel changes the height`);
  }

  onUp() {
    this.a = this.b = null;
    this.busy = false;
    this.ed.setHint('');
  }

  onCancel() {
    this.onUp();
  }
}

// ---------------------------------------------------------------------------- pick

class PickTool extends Tool {
  onHover(e: PointerInfo) {
    const hit = this.ed.pick(e);
    this.ed.viewport.setHover(hit && !hit.ground ? hit : null, false);
  }

  onDown(e: PointerInfo) {
    this.ed.pickBlockAt(e);
  }
}

export function createTools(ed: Editor): Record<ToolId, Tool> {
  return {
    select: new SelectTool(ed),
    place: new PlaceTool(ed),
    erase: new EraseTool(ed),
    brush: new BrushTool(ed),
    line: new LineTool(ed),
    shape: new ShapeTool(ed),
    fill: new FillTool(ed),
    extrude: new ExtrudeTool(ed),
    pick: new PickTool(ed),
  };
}
