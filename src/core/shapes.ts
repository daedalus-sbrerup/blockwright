// Rasterising lines and solids into block positions.

import type { Box } from './world';

export type Emit = (x: number, y: number, z: number) => void;

/** A connected line of blocks between two positions (every step moves along one axis or a diagonal). */
export function line(a: readonly number[], b: readonly number[], emit: Emit) {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const dz = b[2] - a[2];
  const steps = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz));
  if (steps === 0) {
    emit(a[0], a[1], a[2]);
    return;
  }
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    emit(Math.round(a[0] + dx * t), Math.round(a[1] + dy * t), Math.round(a[2] + dz * t));
  }
}

export type ShapeKind = 'box' | 'ellipsoid' | 'cylinder' | 'pyramid' | 'cone';
export type ShapeFill = 'solid' | 'hollow' | 'frame';

function inEllipse(u: number, v: number, ru: number, rv: number): boolean {
  return (u * u) / (ru * ru) + (v * v) / (rv * rv) <= 1;
}

/**
 * Whether a cell belongs to the solid shape that fills the box. Coordinates are cell indices
 * inside the box; the shape is measured at cell centres.
 */
function inside(kind: ShapeKind, x: number, y: number, z: number, sx: number, sy: number, sz: number): boolean {
  if (x < 0 || y < 0 || z < 0 || x >= sx || y >= sy || z >= sz) return false;
  const cx = x + 0.5 - sx / 2;
  const cy = y + 0.5 - sy / 2;
  const cz = z + 0.5 - sz / 2;
  switch (kind) {
    case 'box':
      return true;
    case 'ellipsoid':
      return (cx * cx) / ((sx * sx) / 4) + (cy * cy) / ((sy * sy) / 4) + (cz * cz) / ((sz * sz) / 4) <= 1;
    case 'cylinder':
      return inEllipse(cx, cz, sx / 2, sz / 2);
    case 'pyramid': {
      // Each layer shrinks towards the top; the top layer keeps at least one block (two for even sizes).
      const t = sy <= 1 ? 0 : y / sy;
      return Math.abs(cx) <= (sx / 2) * (1 - t) && Math.abs(cz) <= (sz / 2) * (1 - t);
    }
    case 'cone': {
      const t = sy <= 1 ? 0 : y / sy;
      const ru = (sx / 2) * (1 - t);
      const rv = (sz / 2) * (1 - t);
      return ru > 0 && rv > 0 && inEllipse(cx, cz, ru, rv);
    }
  }
}

/** Emits the blocks of a shape inscribed in a box. */
export function shape(kind: ShapeKind, fill: ShapeFill, box: Box, emit: Emit) {
  const sx = box.max[0] - box.min[0] + 1;
  const sy = box.max[1] - box.min[1] + 1;
  const sz = box.max[2] - box.min[2] + 1;
  for (let y = 0; y < sy; y++) {
    for (let z = 0; z < sz; z++) {
      for (let x = 0; x < sx; x++) {
        if (!inside(kind, x, y, z, sx, sy, sz)) continue;
        if (fill === 'hollow') {
          const buried =
            inside(kind, x - 1, y, z, sx, sy, sz) &&
            inside(kind, x + 1, y, z, sx, sy, sz) &&
            inside(kind, x, y - 1, z, sx, sy, sz) &&
            inside(kind, x, y + 1, z, sx, sy, sz) &&
            inside(kind, x, y, z - 1, sx, sy, sz) &&
            inside(kind, x, y, z + 1, sx, sy, sz);
          if (buried) continue;
        } else if (fill === 'frame') {
          // Only the edges of the box: a cell must be on the border along at least two axes.
          const onX = x === 0 || x === sx - 1;
          const onY = y === 0 || y === sy - 1;
          const onZ = z === 0 || z === sz - 1;
          if (kind === 'box') {
            if ((onX ? 1 : 0) + (onY ? 1 : 0) + (onZ ? 1 : 0) < 2) continue;
          } else {
            // For round shapes a frame is the outline of the bottom and top layers.
            const edge =
              !inside(kind, x - 1, y, z, sx, sy, sz) ||
              !inside(kind, x + 1, y, z, sx, sy, sz) ||
              !inside(kind, x, y, z - 1, sx, sy, sz) ||
              !inside(kind, x, y, z + 1, sx, sy, sz);
            if (!(onY && edge)) continue;
          }
        }
        emit(box.min[0] + x, box.min[1] + y, box.min[2] + z);
      }
    }
  }
}

export type BrushShape = 'sphere' | 'cube' | 'diamond' | 'disc';

/** Emits the cells of a brush of the given diameter centred on a block. */
export function brush(kind: BrushShape, cx: number, cy: number, cz: number, size: number, emit: Emit, normalAxis = 1) {
  const lo = -Math.floor((size - 1) / 2);
  const hi = Math.floor(size / 2);
  const off = size % 2 === 0 ? 0.5 : 0; // even sizes are centred between blocks
  const r = size / 2;
  for (let dy = lo; dy <= hi; dy++) {
    for (let dz = lo; dz <= hi; dz++) {
      for (let dx = lo; dx <= hi; dx++) {
        const ax = dx - off;
        const ay = dy - off;
        const az = dz - off;
        let ok = true;
        if (kind === 'sphere') ok = ax * ax + ay * ay + az * az <= r * r - (size > 2 ? 0.2 : 0) + 0.25;
        else if (kind === 'diamond') ok = Math.abs(ax) + Math.abs(ay) + Math.abs(az) <= r;
        else if (kind === 'disc') {
          const d = [dx, dy, dz];
          const a = [ax, ay, az];
          if (d[normalAxis] !== 0) ok = false;
          else ok = a[(normalAxis + 1) % 3] ** 2 + a[(normalAxis + 2) % 3] ** 2 <= r * r + 0.05;
        }
        if (ok) emit(cx + dx, cy + dy, cz + dz);
      }
    }
  }
}
