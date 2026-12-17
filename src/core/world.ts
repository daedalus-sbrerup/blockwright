// The editable block grid: sparse 16³ chunks of state ids, plus block entity data by position.

import { AIR } from './blocks';
import type { NbtCompound } from './nbt';

export const CHUNK = 16;
export const CHUNK_VOLUME = CHUNK * CHUNK * CHUNK;

/** Coordinates are limited so that a position packs into one exact number. */
export const MAX_XZ = 1 << 20;
export const MIN_Y = -1024;
export const MAX_Y = 1023;

export interface Box {
  min: [number, number, number];
  max: [number, number, number];
}

export function boxSize(b: Box): [number, number, number] {
  return [b.max[0] - b.min[0] + 1, b.max[1] - b.min[1] + 1, b.max[2] - b.min[2] + 1];
}

export function boxVolume(b: Box): number {
  const [x, y, z] = boxSize(b);
  return x * y * z;
}

export function boxFromCorners(a: readonly number[], b: readonly number[]): Box {
  return {
    min: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])],
    max: [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])],
  };
}

export function boxContains(b: Box, x: number, y: number, z: number): boolean {
  return x >= b.min[0] && x <= b.max[0] && y >= b.min[1] && y <= b.max[1] && z >= b.min[2] && z <= b.max[2];
}

export function inRange(x: number, y: number, z: number): boolean {
  return x >= -MAX_XZ && x < MAX_XZ && z >= -MAX_XZ && z < MAX_XZ && y >= MIN_Y && y <= MAX_Y;
}

/** One exact number per block position (53 bits). */
export function posKey(x: number, y: number, z: number): number {
  return ((x + MAX_XZ) * 2097152 + (z + MAX_XZ)) * 2048 + (y + 1024);
}

export function keyToPos(key: number): [number, number, number] {
  const y = (key % 2048) - 1024;
  const rest = Math.floor(key / 2048);
  const z = (rest % 2097152) - MAX_XZ;
  const x = Math.floor(rest / 2097152) - MAX_XZ;
  return [x, y, z];
}

export function chunkKey(cx: number, cy: number, cz: number): number {
  return ((cx + 65536) * 131072 + (cz + 65536)) * 256 + (cy + 128);
}

export function chunkKeyToPos(key: number): [number, number, number] {
  const cy = (key % 256) - 128;
  const rest = Math.floor(key / 256);
  const cz = (rest % 131072) - 65536;
  const cx = Math.floor(rest / 131072) - 65536;
  return [cx, cy, cz];
}

export class Chunk {
  readonly data = new Uint16Array(CHUNK_VOLUME);
  /** Number of cells that are not air. */
  count = 0;
  constructor(
    readonly cx: number,
    readonly cy: number,
    readonly cz: number,
  ) {}
}

export function cellIndex(lx: number, ly: number, lz: number): number {
  return (ly * CHUNK + lz) * CHUNK + lx;
}

export class World {
  readonly chunks = new Map<number, Chunk>();
  readonly blockEntities = new Map<number, NbtCompound>();
  /** Chunks whose mesh is out of date. The renderer drains this. */
  readonly dirty = new Set<number>();
  /** Bumped on every change; lets observers notice edits cheaply. */
  revision = 0;
  private total = 0;

  get(x: number, y: number, z: number): number {
    const chunk = this.chunks.get(chunkKey(x >> 4, y >> 4, z >> 4));
    if (!chunk) return AIR;
    return chunk.data[cellIndex(x & 15, y & 15, z & 15)];
  }

  getChunk(cx: number, cy: number, cz: number): Chunk | undefined {
    return this.chunks.get(chunkKey(cx, cy, cz));
  }

  /** Sets one block. Positions outside the supported range are ignored. Returns the old state. */
  set(x: number, y: number, z: number, id: number): number {
    if (!inRange(x, y, z)) return AIR;
    const cx = x >> 4;
    const cy = y >> 4;
    const cz = z >> 4;
    const key = chunkKey(cx, cy, cz);
    let chunk = this.chunks.get(key);
    if (!chunk) {
      if (id === AIR) return AIR;
      chunk = new Chunk(cx, cy, cz);
      this.chunks.set(key, chunk);
    }
    const lx = x & 15;
    const ly = y & 15;
    const lz = z & 15;
    const i = cellIndex(lx, ly, lz);
    const old = chunk.data[i];
    if (old === id) return old;
    chunk.data[i] = id;
    if (old === AIR) {
      chunk.count++;
      this.total++;
    } else if (id === AIR) {
      chunk.count--;
      this.total--;
      if (chunk.count === 0) this.chunks.delete(key);
    }
    this.revision++;
    this.markDirty(cx, cy, cz, lx, ly, lz);
    return old;
  }

  /** Marks the chunk dirty, and its neighbours when the cell is on a chunk border. */
  private markDirty(cx: number, cy: number, cz: number, lx: number, ly: number, lz: number) {
    const dirty = this.dirty;
    const x0 = lx === 0 ? -1 : 0;
    const x1 = lx === 15 ? 1 : 0;
    const y0 = ly === 0 ? -1 : 0;
    const y1 = ly === 15 ? 1 : 0;
    const z0 = lz === 0 ? -1 : 0;
    const z1 = lz === 15 ? 1 : 0;
    if (x0 === 0 && x1 === 0 && y0 === 0 && y1 === 0 && z0 === 0 && z1 === 0) {
      dirty.add(chunkKey(cx, cy, cz));
      return;
    }
    for (let dx = x0; dx <= x1; dx++) {
      for (let dy = y0; dy <= y1; dy++) {
        for (let dz = z0; dz <= z1; dz++) dirty.add(chunkKey(cx + dx, cy + dy, cz + dz));
      }
    }
  }

  markAllDirty() {
    for (const key of this.chunks.keys()) this.dirty.add(key);
  }

  getBlockEntity(x: number, y: number, z: number): NbtCompound | undefined {
    return this.blockEntities.get(posKey(x, y, z));
  }

  setBlockEntity(x: number, y: number, z: number, data: NbtCompound | undefined) {
    const key = posKey(x, y, z);
    if (data) this.blockEntities.set(key, data);
    else this.blockEntities.delete(key);
    this.revision++;
  }

  /** Number of blocks that are not air. */
  get count(): number {
    return this.total;
  }

  clear() {
    for (const key of this.chunks.keys()) this.dirty.add(key);
    this.chunks.clear();
    this.blockEntities.clear();
    this.total = 0;
    this.revision++;
  }

  /** The tight box around every block, or null for an empty world. */
  bounds(): Box | null {
    if (this.total === 0) return null;
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (const chunk of this.chunks.values()) {
      const bx = chunk.cx * CHUNK;
      const by = chunk.cy * CHUNK;
      const bz = chunk.cz * CHUNK;
      // A chunk fully inside the current bounds cannot extend them.
      if (
        bx >= min[0] &&
        bx + 15 <= max[0] &&
        by >= min[1] &&
        by + 15 <= max[1] &&
        bz >= min[2] &&
        bz + 15 <= max[2]
      ) {
        continue;
      }
      const data = chunk.data;
      for (let i = 0; i < CHUNK_VOLUME; i++) {
        if (data[i] === AIR) continue;
        const x = bx + (i & 15);
        const z = bz + ((i >> 4) & 15);
        const y = by + (i >> 8);
        if (x < min[0]) min[0] = x;
        if (x > max[0]) max[0] = x;
        if (y < min[1]) min[1] = y;
        if (y > max[1]) max[1] = y;
        if (z < min[2]) min[2] = z;
        if (z > max[2]) max[2] = z;
      }
    }
    return { min, max };
  }

  /** Calls back for every block that is not air. */
  forEach(cb: (x: number, y: number, z: number, id: number) => void) {
    for (const chunk of this.chunks.values()) {
      const bx = chunk.cx * CHUNK;
      const by = chunk.cy * CHUNK;
      const bz = chunk.cz * CHUNK;
      const data = chunk.data;
      for (let i = 0; i < CHUNK_VOLUME; i++) {
        const id = data[i];
        if (id !== AIR) cb(bx + (i & 15), by + (i >> 8), bz + ((i >> 4) & 15), id);
      }
    }
  }

  /** Number of blocks per state id. */
  histogram(box?: Box): Map<number, number> {
    const counts = new Map<number, number>();
    if (box) {
      for (let y = box.min[1]; y <= box.max[1]; y++) {
        for (let z = box.min[2]; z <= box.max[2]; z++) {
          for (let x = box.min[0]; x <= box.max[0]; x++) {
            const id = this.get(x, y, z);
            if (id !== AIR) counts.set(id, (counts.get(id) ?? 0) + 1);
          }
        }
      }
      return counts;
    }
    for (const chunk of this.chunks.values()) {
      const data = chunk.data;
      for (let i = 0; i < CHUNK_VOLUME; i++) {
        const id = data[i];
        if (id !== AIR) counts.set(id, (counts.get(id) ?? 0) + 1);
      }
    }
    return counts;
  }
}
