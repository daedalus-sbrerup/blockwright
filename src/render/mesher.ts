// Builds the triangles for a box of cells: hidden faces are dropped, and faces on the outside
// of a block get the game's corner shading (ambient occlusion).

import { AIR } from '../core/blocks';
import type { Volume } from '../core/volume';
import { CHUNK, type World } from '../core/world';
import { LAYER_TRANSLUCENT, OPPOSITE, tangentAxes, type BakedModel, type Bakery } from './models';

export interface MeshData {
  positions: Float32Array;
  uvs: Float32Array;
  colors: Uint8Array;
  indices: Uint32Array;
}

export interface CellMesh {
  opaque: MeshData | null;
  translucent: MeshData | null;
}

const AO_BRIGHTNESS = [0.48, 0.66, 0.83, 1];
const WATER_TINT = [0x3f / 255, 0x76 / 255, 0xe4 / 255];

class Builder {
  pos = new Float32Array(3 * 4096);
  uv = new Float32Array(2 * 4096);
  col = new Uint8Array(4 * 4096);
  idx = new Uint32Array(6 * 1024);
  verts = 0;
  indices = 0;

  reset() {
    this.verts = 0;
    this.indices = 0;
  }

  private reserve() {
    if ((this.verts + 4) * 3 > this.pos.length) {
      const n = this.pos.length / 3;
      const pos = new Float32Array(n * 6);
      pos.set(this.pos);
      this.pos = pos;
      const uv = new Float32Array(n * 4);
      uv.set(this.uv);
      this.uv = uv;
      const col = new Uint8Array(n * 8);
      col.set(this.col);
      this.col = col;
    }
    if (this.indices + 6 > this.idx.length) {
      const idx = new Uint32Array(this.idx.length * 2);
      idx.set(this.idx);
      this.idx = idx;
    }
  }

  /** Adds a quad. `flip` chooses the other diagonal. */
  quad(flip: boolean) {
    this.reserve();
    const v = this.verts;
    const idx = this.idx;
    let i = this.indices;
    if (flip) {
      idx[i++] = v + 1;
      idx[i++] = v + 2;
      idx[i++] = v + 3;
      idx[i++] = v + 1;
      idx[i++] = v + 3;
      idx[i++] = v;
    } else {
      idx[i++] = v;
      idx[i++] = v + 1;
      idx[i++] = v + 2;
      idx[i++] = v;
      idx[i++] = v + 2;
      idx[i++] = v + 3;
    }
    this.indices = i;
  }

  vertex(x: number, y: number, z: number, u: number, v: number, r: number, g: number, b: number) {
    const n = this.verts++;
    this.pos[n * 3] = x;
    this.pos[n * 3 + 1] = y;
    this.pos[n * 3 + 2] = z;
    this.uv[n * 2] = u;
    this.uv[n * 2 + 1] = v;
    this.col[n * 4] = r * 255;
    this.col[n * 4 + 1] = g * 255;
    this.col[n * 4 + 2] = b * 255;
    this.col[n * 4 + 3] = 255;
  }

  finish(): MeshData | null {
    if (this.indices === 0) return null;
    return {
      positions: this.pos.slice(0, this.verts * 3),
      uvs: this.uv.slice(0, this.verts * 2),
      colors: this.col.slice(0, this.verts * 4),
      indices: this.idx.slice(0, this.indices),
    };
  }
}

const opaque = new Builder();
const translucent = new Builder();
const chunkPad = new Uint16Array((CHUNK + 2) ** 3);

/** The mesh of one world chunk. Cells outside [yMin, yMax] are treated as empty. */
export function meshChunk(world: World, bakery: Bakery, cx: number, cy: number, cz: number, yMin: number, yMax: number): CellMesh {
  const n = CHUNK + 2;
  const pad = chunkPad;
  const bx = cx * CHUNK;
  const by = cy * CHUNK;
  const bz = cz * CHUNK;
  const center = world.getChunk(cx, cy, cz);
  for (let y = 0; y < n; y++) {
    const wy = by + y - 1;
    const visible = wy >= yMin && wy <= yMax;
    for (let z = 0; z < n; z++) {
      const row = (y * n + z) * n;
      if (!visible) {
        pad.fill(0, row, row + n);
        continue;
      }
      const inside = y >= 1 && y <= CHUNK && z >= 1 && z <= CHUNK;
      if (inside && center) {
        const src = ((y - 1) * CHUNK + (z - 1)) * CHUNK;
        pad[row] = world.get(bx - 1, wy, bz + z - 1);
        for (let x = 0; x < CHUNK; x++) pad[row + 1 + x] = center.data[src + x];
        pad[row + n - 1] = world.get(bx + CHUNK, wy, bz + z - 1);
      } else if (inside) {
        pad[row] = world.get(bx - 1, wy, bz + z - 1);
        pad.fill(0, row + 1, row + n - 1);
        pad[row + n - 1] = world.get(bx + CHUNK, wy, bz + z - 1);
      } else {
        for (let x = 0; x < n; x++) pad[row + x] = world.get(bx + x - 1, wy, bz + z - 1);
      }
    }
  }
  return meshPadded(pad, CHUNK, CHUNK, CHUNK, bakery);
}

/** The mesh of a whole volume, in the volume's own coordinates. */
export function meshVolume(volume: Volume, bakery: Bakery): CellMesh {
  const { sx, sy, sz } = volume;
  const px = sx + 2;
  const pz = sz + 2;
  const pad = new Uint16Array(px * (sy + 2) * pz);
  for (let y = 0; y < sy; y++) {
    for (let z = 0; z < sz; z++) {
      const src = (y * sz + z) * sx;
      const dst = ((y + 1) * pz + z + 1) * px + 1;
      pad.set(volume.data.subarray(src, src + sx), dst);
    }
  }
  return meshPadded(pad, sx, sy, sz, bakery);
}

/**
 * Meshes sx × sy × sz cells stored with a one-cell border on every side
 * (index = (y * (sz + 2) + z) * (sx + 2) + x, all shifted by one).
 */
function meshPadded(pad: Uint16Array, sx: number, sy: number, sz: number, bakery: Bakery): CellMesh {
  opaque.reset();
  translucent.reset();
  const px = sx + 2;
  const pz = sz + 2;
  const strideY = px * pz;
  const strideZ = px;
  // Index offset of the neighbour in each direction, and per axis.
  const dirOffset = [-strideY, strideY, -strideZ, strideZ, -1, 1];
  const axisOffset = [1, strideY, strideZ];

  const models: (BakedModel | undefined)[] = [];
  const modelOf = (id: number): BakedModel => models[id] ?? (models[id] = bakery.model(id));
  const solid = (id: number): number => (id !== AIR && modelOf(id).occludes === 63 ? 1 : 0);

  for (let y = 0; y < sy; y++) {
    for (let z = 0; z < sz; z++) {
      let i = ((y + 1) * pz + z + 1) * px + 1;
      for (let x = 0; x < sx; x++, i++) {
        const id = pad[i];
        if (id === AIR) continue;
        const model = modelOf(id);
        const quads = model.quads;
        for (let qi = 0; qi < quads.length; qi++) {
          const q = quads[qi];
          if (q.cull >= 0) {
            const nid = pad[i + dirOffset[q.cull]];
            if (nid !== AIR) {
              if (modelOf(nid).occludes & (1 << OPPOSITE[q.cull])) continue;
              if (nid === id && q.layer === LAYER_TRANSLUCENT) continue; // glass against the same glass
            }
          }
          const out = q.layer === LAYER_TRANSLUCENT ? translucent : opaque;
          let tr = 1;
          let tg = 1;
          let tb = 1;
          if (q.tint >= 0) {
            tr = ((q.tint >> 16) & 255) / 255;
            tg = ((q.tint >> 8) & 255) / 255;
            tb = (q.tint & 255) / 255;
          }
          const p = q.p;
          const uv = q.uv;
          let a0 = 1;
          let a1 = 1;
          let a2 = 1;
          let a3 = 1;
          if (q.boundary && model.ao) {
            const nb = i + dirOffset[q.dir];
            const [t1, t2] = tangentAxes(q.dir);
            const o1 = axisOffset[t1];
            const o2 = axisOffset[t2];
            const c = q.corners;
            for (let k = 0; k < 4; k++) {
              const d1 = c[k] & 1 ? o1 : -o1;
              const d2 = c[k] & 2 ? o2 : -o2;
              const s1 = solid(pad[nb + d1]);
              const s2 = solid(pad[nb + d2]);
              const level = s1 && s2 ? 0 : 3 - s1 - s2 - solid(pad[nb + d1 + d2]);
              const br = AO_BRIGHTNESS[level];
              if (k === 0) a0 = br;
              else if (k === 1) a1 = br;
              else if (k === 2) a2 = br;
              else a3 = br;
            }
          }
          out.quad(a0 + a2 < a1 + a3);
          const s = q.shade;
          out.vertex(x + p[0], y + p[1], z + p[2], uv[0], uv[1], tr * s * a0, tg * s * a0, tb * s * a0);
          out.vertex(x + p[3], y + p[4], z + p[5], uv[2], uv[3], tr * s * a1, tg * s * a1, tb * s * a1);
          out.vertex(x + p[6], y + p[7], z + p[8], uv[4], uv[5], tr * s * a2, tg * s * a2, tb * s * a2);
          out.vertex(x + p[9], y + p[10], z + p[11], uv[6], uv[7], tr * s * a3, tg * s * a3, tb * s * a3);
        }

        if (model.fluid) {
          emitFluid(model, pad, i, x, y, z, dirOffset, modelOf, bakery);
        }
      }
    }
  }
  return { opaque: opaque.finish(), translucent: translucent.finish() };
}

const SIDE_SHADE = [0.5, 1, 0.8, 0.8, 0.6, 0.6];

function emitFluid(
  model: BakedModel,
  pad: Uint16Array,
  i: number,
  x: number,
  y: number,
  z: number,
  dirOffset: number[],
  modelOf: (id: number) => BakedModel,
  bakery: Bakery,
) {
  const water = model.fluid === 'water';
  const sprite = bakery.assets.sprite(water ? 'block/water_still' : 'block/lava_still') ?? bakery.assets.colorTile(water ? 'water' : 'lava');
  const out = water ? translucent : opaque;
  const tint = water ? WATER_TINT : [1, 1, 1];
  const above = pad[i + dirOffset[1]];
  const sameAbove = above !== AIR && modelOf(above).fluid === model.fluid;
  const h = sameAbove ? 1 : model.fluidHeight;
  const du = sprite.u1 - sprite.u0;
  const dv = sprite.v1 - sprite.v0;
  const e = 0.001;

  for (let dir = 0; dir < 6; dir++) {
    const nid = pad[i + dirOffset[dir]];
    if (nid !== AIR) {
      const nm = modelOf(nid);
      if (nm.fluid === model.fluid && (dir !== 1 || sameAbove)) continue;
      if (dir !== 1 && nm.occludes & (1 << OPPOSITE[dir])) continue;
      if (dir === 1 && h >= 1 && nm.occludes & 1) continue;
    }
    const shade = water ? SIDE_SHADE[dir] : 1;
    const r = tint[0] * shade;
    const g = tint[1] * shade;
    const b = tint[2] * shade;
    out.quad(false);
    const u0 = sprite.u0 + du * e;
    const u1 = sprite.u1 - du * e;
    const v0 = sprite.v0 + dv * e;
    const v1 = sprite.v1 - dv * e;
    const vt = sprite.v0 + dv * (1 - h) + dv * e; // top of a side face
    switch (dir) {
      case 0:
        out.vertex(x, y, z + 1, u0, v0, r, g, b);
        out.vertex(x, y, z, u0, v1, r, g, b);
        out.vertex(x + 1, y, z, u1, v1, r, g, b);
        out.vertex(x + 1, y, z + 1, u1, v0, r, g, b);
        break;
      case 1:
        out.vertex(x, y + h, z, u0, v0, r, g, b);
        out.vertex(x, y + h, z + 1, u0, v1, r, g, b);
        out.vertex(x + 1, y + h, z + 1, u1, v1, r, g, b);
        out.vertex(x + 1, y + h, z, u1, v0, r, g, b);
        break;
      case 2:
        out.vertex(x + 1, y + h, z, u0, vt, r, g, b);
        out.vertex(x + 1, y, z, u0, v1, r, g, b);
        out.vertex(x, y, z, u1, v1, r, g, b);
        out.vertex(x, y + h, z, u1, vt, r, g, b);
        break;
      case 3:
        out.vertex(x, y + h, z + 1, u0, vt, r, g, b);
        out.vertex(x, y, z + 1, u0, v1, r, g, b);
        out.vertex(x + 1, y, z + 1, u1, v1, r, g, b);
        out.vertex(x + 1, y + h, z + 1, u1, vt, r, g, b);
        break;
      case 4:
        out.vertex(x, y + h, z, u0, vt, r, g, b);
        out.vertex(x, y, z, u0, v1, r, g, b);
        out.vertex(x, y, z + 1, u1, v1, r, g, b);
        out.vertex(x, y + h, z + 1, u1, vt, r, g, b);
        break;
      default:
        out.vertex(x + 1, y + h, z + 1, u0, vt, r, g, b);
        out.vertex(x + 1, y, z + 1, u0, v1, r, g, b);
        out.vertex(x + 1, y, z, u1, v1, r, g, b);
        out.vertex(x + 1, y + h, z, u1, vt, r, g, b);
    }
  }
}
