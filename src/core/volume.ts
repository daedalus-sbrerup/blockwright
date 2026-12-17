// A dense box of blocks: what is copied, pasted, imported and exported.

import { AIR } from './blocks';
import { cloneTag, type NbtCompound } from './nbt';
import { mirrorState, rotateState, type Axis } from './transform';
import type { Box, World } from './world';

export class Volume {
  readonly data: Uint16Array;
  /** Block entity data by cell index. */
  readonly blockEntities = new Map<number, NbtCompound>();

  constructor(
    readonly sx: number,
    readonly sy: number,
    readonly sz: number,
    data?: Uint16Array,
  ) {
    if (sx < 0 || sy < 0 || sz < 0 || !Number.isInteger(sx * sy * sz)) throw new Error('Invalid volume size');
    this.data = data ?? new Uint16Array(sx * sy * sz);
    if (this.data.length !== sx * sy * sz) throw new Error('Volume data does not match its size');
  }

  get size(): [number, number, number] {
    return [this.sx, this.sy, this.sz];
  }

  index(x: number, y: number, z: number): number {
    return (y * this.sz + z) * this.sx + x;
  }

  get(x: number, y: number, z: number): number {
    if (x < 0 || y < 0 || z < 0 || x >= this.sx || y >= this.sy || z >= this.sz) return AIR;
    return this.data[(y * this.sz + z) * this.sx + x];
  }

  set(x: number, y: number, z: number, id: number) {
    this.data[(y * this.sz + z) * this.sx + x] = id;
  }

  /** Number of cells that are not air. */
  count(): number {
    let n = 0;
    const data = this.data;
    for (let i = 0; i < data.length; i++) if (data[i] !== AIR) n++;
    return n;
  }

  static fromWorld(world: World, box: Box): Volume {
    const sx = box.max[0] - box.min[0] + 1;
    const sy = box.max[1] - box.min[1] + 1;
    const sz = box.max[2] - box.min[2] + 1;
    const vol = new Volume(sx, sy, sz);
    let i = 0;
    for (let y = 0; y < sy; y++) {
      for (let z = 0; z < sz; z++) {
        for (let x = 0; x < sx; x++, i++) {
          const wx = box.min[0] + x;
          const wy = box.min[1] + y;
          const wz = box.min[2] + z;
          const id = world.get(wx, wy, wz);
          if (id === AIR) continue;
          vol.data[i] = id;
          const be = world.getBlockEntity(wx, wy, wz);
          if (be) vol.blockEntities.set(i, cloneTag(be));
        }
      }
    }
    return vol;
  }

  /** The smallest box of this volume that still holds every block, and where it sat. Null when empty. */
  trimmed(): { volume: Volume; offset: [number, number, number] } | null {
    let x0 = this.sx;
    let y0 = this.sy;
    let z0 = this.sz;
    let x1 = -1;
    let y1 = -1;
    let z1 = -1;
    let i = 0;
    for (let y = 0; y < this.sy; y++) {
      for (let z = 0; z < this.sz; z++) {
        for (let x = 0; x < this.sx; x++, i++) {
          if (this.data[i] === AIR) continue;
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
          if (z < z0) z0 = z;
          if (z > z1) z1 = z;
        }
      }
    }
    if (x1 < 0) return null;
    if (x0 === 0 && y0 === 0 && z0 === 0 && x1 === this.sx - 1 && y1 === this.sy - 1 && z1 === this.sz - 1) {
      return { volume: this, offset: [0, 0, 0] };
    }
    const out = new Volume(x1 - x0 + 1, y1 - y0 + 1, z1 - z0 + 1);
    for (let y = y0; y <= y1; y++) {
      for (let z = z0; z <= z1; z++) {
        for (let x = x0; x <= x1; x++) {
          const src = this.index(x, y, z);
          const id = this.data[src];
          if (id === AIR) continue;
          const dst = out.index(x - x0, y - y0, z - z0);
          out.data[dst] = id;
          const be = this.blockEntities.get(src);
          if (be) out.blockEntities.set(dst, be);
        }
      }
    }
    return { volume: out, offset: [x0, y0, z0] };
  }

  /** A copy turned by clockwise quarter turns around the vertical axis (seen from above). */
  rotated(turns: number): Volume {
    const t = turns & 3;
    if (t === 0) return this.clone();
    const sx = t === 2 ? this.sx : this.sz;
    const sz = t === 2 ? this.sz : this.sx;
    const out = new Volume(sx, this.sy, sz);
    let i = 0;
    for (let y = 0; y < this.sy; y++) {
      for (let z = 0; z < this.sz; z++) {
        for (let x = 0; x < this.sx; x++, i++) {
          const id = this.data[i];
          if (id === AIR) continue;
          let nx: number;
          let nz: number;
          if (t === 1) {
            nx = this.sz - 1 - z;
            nz = x;
          } else if (t === 2) {
            nx = this.sx - 1 - x;
            nz = this.sz - 1 - z;
          } else {
            nx = z;
            nz = this.sx - 1 - x;
          }
          const dst = out.index(nx, y, nz);
          out.data[dst] = rotateState(id, t);
          const be = this.blockEntities.get(i);
          if (be) out.blockEntities.set(dst, be);
        }
      }
    }
    return out;
  }

  /** A copy mirrored along an axis. */
  flipped(axis: Axis): Volume {
    const out = new Volume(this.sx, this.sy, this.sz);
    let i = 0;
    for (let y = 0; y < this.sy; y++) {
      for (let z = 0; z < this.sz; z++) {
        for (let x = 0; x < this.sx; x++, i++) {
          const id = this.data[i];
          if (id === AIR) continue;
          const dst = out.index(
            axis === 'x' ? this.sx - 1 - x : x,
            axis === 'y' ? this.sy - 1 - y : y,
            axis === 'z' ? this.sz - 1 - z : z,
          );
          out.data[dst] = mirrorState(id, axis);
          const be = this.blockEntities.get(i);
          if (be) out.blockEntities.set(dst, be);
        }
      }
    }
    return out;
  }

  clone(): Volume {
    const out = new Volume(this.sx, this.sy, this.sz, this.data.slice());
    for (const [k, v] of this.blockEntities) out.blockEntities.set(k, v);
    return out;
  }

  /** Number of blocks per state id. */
  histogram(): Map<number, number> {
    const counts = new Map<number, number>();
    const data = this.data;
    for (let i = 0; i < data.length; i++) {
      const id = data[i];
      if (id !== AIR) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return counts;
  }
}

/** A build as it is read from or written to a file, independent of the file format. */
export interface Schematic {
  name: string;
  author: string;
  description: string;
  volume: Volume;
  /** Data version of the game the file was saved with, when the file says. */
  dataVersion?: number;
  /** Where the build's lowest corner was in the world it came from, when the file says. */
  origin?: [number, number, number];
  /** PNG bytes of a preview picture, when the file has one. */
  thumbnail?: Uint8Array;
  createdAt?: number;
  modifiedAt?: number;
  /** Things the reader could not carry over, for showing to the user. */
  warnings?: string[];
}
