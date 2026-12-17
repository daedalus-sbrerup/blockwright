// Finding the block under the pointer: a walk through the grid cells along the view ray,
// tested against each block's own bounding box so that slabs, carpets and the like pick precisely.

import { AIR } from '../core/blocks';
import type { World } from '../core/world';
import { DOWN, EAST, NORTH, SOUTH, UP, WEST, type Bakery } from './models';

export interface RayHit {
  /** The block that was hit. For a ground hit this is the imaginary block under (or over) the grid. */
  x: number;
  y: number;
  z: number;
  /** The side of the block the ray entered through. */
  face: number;
  /** Where the ray met the block. */
  point: [number, number, number];
  /** State id of the block, 0 for a ground hit. */
  id: number;
  /** True when no block was hit and the ray met the ground grid instead. */
  ground: boolean;
  distance: number;
}

export interface RayOptions {
  maxDistance?: number;
  /** Cells outside this vertical range are skipped (the visible layers). */
  yMin?: number;
  yMax?: number;
  /** The height of the ground grid, or undefined for no ground. */
  groundY?: number;
  /** Cells to treat as empty. */
  ignore?: (x: number, y: number, z: number) => boolean;
  /** Cells to treat as solid although the world is empty there. */
  extra?: (x: number, y: number, z: number) => boolean;
}

export function raycast(
  world: World,
  bakery: Bakery,
  origin: readonly [number, number, number],
  dir: readonly [number, number, number],
  options: RayOptions = {},
): RayHit | null {
  const maxDistance = options.maxDistance ?? 2048;
  const yMin = options.yMin ?? -Infinity;
  const yMax = options.yMax ?? Infinity;
  const [ox, oy, oz] = origin;
  const [dx, dy, dz] = dir;

  let x = Math.floor(ox);
  let y = Math.floor(oy);
  let z = Math.floor(oz);
  const stepX = dx > 0 ? 1 : -1;
  const stepY = dy > 0 ? 1 : -1;
  const stepZ = dz > 0 ? 1 : -1;
  const tDeltaX = dx !== 0 ? Math.abs(1 / dx) : Infinity;
  const tDeltaY = dy !== 0 ? Math.abs(1 / dy) : Infinity;
  const tDeltaZ = dz !== 0 ? Math.abs(1 / dz) : Infinity;
  let tMaxX = dx !== 0 ? ((dx > 0 ? x + 1 - ox : ox - x) * tDeltaX) : Infinity;
  let tMaxY = dy !== 0 ? ((dy > 0 ? y + 1 - oy : oy - y) * tDeltaY) : Infinity;
  let tMaxZ = dz !== 0 ? ((dz > 0 ? z + 1 - oz : oz - z) * tDeltaZ) : Infinity;

  // The ground grid, as a limit for the walk.
  let groundT = Infinity;
  if (options.groundY !== undefined && dy !== 0) {
    const t = (options.groundY - oy) / dy;
    if (t > 0) groundT = t;
  }
  const limit = Math.min(maxDistance, groundT);

  let t = 0;
  let first = true;
  while (t <= limit) {
    if (y >= yMin && y <= yMax && !(options.ignore && options.ignore(x, y, z))) {
      let id = world.get(x, y, z);
      const virtual = id === AIR && options.extra !== undefined && options.extra(x, y, z);
      if (id !== AIR || virtual) {
        const box = virtual ? FULL : bakery.model(id).box;
        const hit = intersectBox(ox, oy, oz, dx, dy, dz, x + box[0], y + box[1], z + box[2], x + box[3], y + box[4], z + box[5]);
        if (hit && !(first && hit.t <= 0) && hit.t <= limit) {
          if (virtual) id = AIR;
          return {
            x,
            y,
            z,
            face: hit.face,
            point: [ox + dx * hit.t, oy + dy * hit.t, oz + dz * hit.t],
            id,
            ground: false,
            distance: hit.t,
          };
        }
      }
    }
    first = false;
    if (tMaxX < tMaxY && tMaxX < tMaxZ) {
      t = tMaxX;
      tMaxX += tDeltaX;
      x += stepX;
    } else if (tMaxY < tMaxZ) {
      t = tMaxY;
      tMaxY += tDeltaY;
      y += stepY;
    } else {
      t = tMaxZ;
      tMaxZ += tDeltaZ;
      z += stepZ;
    }
  }

  if (groundT <= maxDistance && options.groundY !== undefined) {
    const px = ox + dx * groundT;
    const pz = oz + dz * groundT;
    const fromAbove = dy < 0;
    return {
      x: Math.floor(px),
      y: fromAbove ? options.groundY - 1 : options.groundY,
      z: Math.floor(pz),
      face: fromAbove ? UP : DOWN,
      point: [px, options.groundY, pz],
      id: AIR,
      ground: true,
      distance: groundT,
    };
  }
  return null;
}

const FULL = [0, 0, 0, 1, 1, 1];

function intersectBox(
  ox: number,
  oy: number,
  oz: number,
  dx: number,
  dy: number,
  dz: number,
  x0: number,
  y0: number,
  z0: number,
  x1: number,
  y1: number,
  z1: number,
): { t: number; face: number } | null {
  let tNear = -Infinity;
  let tFar = Infinity;
  let face = UP;
  // x
  if (dx !== 0) {
    const a = (x0 - ox) / dx;
    const b = (x1 - ox) / dx;
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    if (lo > tNear) {
      tNear = lo;
      face = dx > 0 ? WEST : EAST;
    }
    if (hi < tFar) tFar = hi;
  } else if (ox < x0 || ox > x1) return null;
  // y
  if (dy !== 0) {
    const a = (y0 - oy) / dy;
    const b = (y1 - oy) / dy;
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    if (lo > tNear) {
      tNear = lo;
      face = dy > 0 ? DOWN : UP;
    }
    if (hi < tFar) tFar = hi;
  } else if (oy < y0 || oy > y1) return null;
  // z
  if (dz !== 0) {
    const a = (z0 - oz) / dz;
    const b = (z1 - oz) / dz;
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    if (lo > tNear) {
      tNear = lo;
      face = dz > 0 ? NORTH : SOUTH;
    }
    if (hi < tFar) tFar = hi;
  } else if (oz < z0 || oz > z1) return null;
  if (tNear > tFar || tFar < 0) return null;
  return { t: tNear, face };
}
