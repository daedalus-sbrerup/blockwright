// Turns a block state into drawable quads, following the game's block definition and model
// files: variants and multipart definitions, model inheritance, element and block rotations,
// UV locking and tints.

import { stateOf, type BlockState } from '../core/blocks';
import type { Assets, ModelElement, ModelJson, ModelVariant, Sprite, TextureRef, WhenClause } from './assets';

export const DOWN = 0;
export const UP = 1;
export const NORTH = 2;
export const SOUTH = 3;
export const WEST = 4;
export const EAST = 5;

export const DIR_NAMES = ['down', 'up', 'north', 'south', 'west', 'east'];
export const DIR_VEC: readonly (readonly [number, number, number])[] = [
  [0, -1, 0],
  [0, 1, 0],
  [0, 0, -1],
  [0, 0, 1],
  [-1, 0, 0],
  [1, 0, 0],
];
export const OPPOSITE = [UP, DOWN, SOUTH, NORTH, EAST, WEST];

export const LAYER_SOLID = 0;
export const LAYER_CUTOUT = 1;
export const LAYER_TRANSLUCENT = 2;

/** Brightness of a face by the direction it points, as the game shades blocks. */
const FACE_SHADE = [0.5, 1, 0.8, 0.8, 0.6, 0.6];

export interface Quad {
  /** Four corners (x, y, z each), in block units 0..1, counter-clockwise seen from the front. */
  p: Float32Array;
  /** Atlas coordinates of the four corners. */
  uv: Float32Array;
  /** The direction the face points most towards. */
  dir: number;
  /** The neighbour that hides this face when it is a full block there, or -1. */
  cull: number;
  /** Tint colour as 0xRRGGBB, or -1 for none. */
  tint: number;
  shade: number;
  layer: number;
  /** The face lies on the outside of the block's cube (so it takes part in ambient occlusion). */
  boundary: boolean;
  /** For boundary faces: per corner, bit 0 and bit 1 say on which side of the two tangent axes it lies. */
  corners: Uint8Array;
}

export interface BakedModel {
  quads: Quad[];
  /** One bit per direction: the block fully covers that side with an opaque face. */
  occludes: number;
  /** The block fills its whole cube, opaque or not (fences and panes join up with it). */
  full: boolean;
  /** Bounding box for picking: x0, y0, z0, x1, y1, z1 in block units. */
  box: [number, number, number, number, number, number];
  ao: boolean;
  /** 'water' or 'lava' when the cell holds that fluid (also for waterlogged blocks). */
  fluid: 'water' | 'lava' | null;
  /** Fluid surface height in block units. */
  fluidHeight: number;
}

const EMPTY_MODEL: BakedModel = {
  quads: [],
  occludes: 0,
  full: false,
  box: [0, 0, 0, 1, 1, 1],
  ao: false,
  fluid: null,
  fluidHeight: 0,
};

// The four corners of each face of a box, in the game's vertex order
// (top-left, bottom-left, bottom-right, top-right seen from outside).
// Each entry picks from/to (0 = from, 1 = to) for x, y, z.
const FACE_CORNERS: readonly (readonly [number, number, number])[][] = [
  // down
  [
    [0, 0, 1],
    [0, 0, 0],
    [1, 0, 0],
    [1, 0, 1],
  ],
  // up
  [
    [0, 1, 0],
    [0, 1, 1],
    [1, 1, 1],
    [1, 1, 0],
  ],
  // north
  [
    [1, 1, 0],
    [1, 0, 0],
    [0, 0, 0],
    [0, 1, 0],
  ],
  // south
  [
    [0, 1, 1],
    [0, 0, 1],
    [1, 0, 1],
    [1, 1, 1],
  ],
  // west
  [
    [0, 1, 0],
    [0, 0, 0],
    [0, 0, 1],
    [0, 1, 1],
  ],
  // east
  [
    [1, 1, 1],
    [1, 0, 1],
    [1, 0, 0],
    [1, 1, 0],
  ],
];

/** Texture coordinates (0..16) a face gets from a position when none are given, or when UV-locked. */
function projectUv(dir: number, x: number, y: number, z: number): [number, number] {
  switch (dir) {
    case DOWN:
      return [x, 16 - z];
    case UP:
      return [x, z];
    case NORTH:
      return [16 - x, 16 - y];
    case SOUTH:
      return [x, 16 - y];
    case WEST:
      return [z, 16 - y];
    default:
      return [16 - z, 16 - y];
  }
}

function dirOfNormal(nx: number, ny: number, nz: number): number {
  const ax = Math.abs(nx);
  const ay = Math.abs(ny);
  const az = Math.abs(nz);
  if (ay >= ax && ay >= az) return ny < 0 ? DOWN : UP;
  if (az >= ax) return nz < 0 ? NORTH : SOUTH;
  return nx < 0 ? WEST : EAST;
}

type Vec3 = [number, number, number];

function rotateAxis(v: Vec3, axis: 'x' | 'y' | 'z', degrees: number, origin: Vec3): Vec3 {
  if (!degrees) return v;
  const rad = (degrees * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const x = v[0] - origin[0];
  const y = v[1] - origin[1];
  const z = v[2] - origin[2];
  if (axis === 'x') return [origin[0] + x, origin[1] + y * c - z * s, origin[2] + y * s + z * c];
  if (axis === 'y') return [origin[0] + x * c + z * s, origin[1] + y, origin[2] - x * s + z * c];
  return [origin[0] + x * c - y * s, origin[1] + x * s + y * c, origin[2] + z];
}

/** Block rotation in quarter turns, as the block definition's x / y / z values ask for. */
function rotateBlock(v: Vec3, xTurns: number, yTurns: number, zTurns: number): Vec3 {
  let [x, y, z] = v;
  // The game turns the model by the negative angle around each axis: z first, then x, then y.
  for (let i = 0; i < zTurns; i++) [x, y] = [y, -x];
  for (let i = 0; i < xTurns; i++) [y, z] = [z, -y];
  for (let i = 0; i < yTurns; i++) [x, z] = [-z, x];
  return [x, y, z];
}

interface ResolvedModel {
  elements: ModelElement[];
  textures: Record<string, TextureRef>;
  ao: boolean;
}

const GRASS = 0x91bd59;
const FOLIAGE = 0x77ab2f;
const WATER = 0x3f76e4;

function tintOf(state: BlockState, tintIndex: number): number {
  const b = state.block;
  if (b === 'grass_block' || b === 'short_grass' || b === 'tall_grass' || b === 'fern' || b === 'large_fern') return GRASS;
  if (b === 'potted_fern' || b === 'sugar_cane' || b === 'bush') return GRASS;
  if (b === 'birch_leaves') return 0x80a755;
  if (b === 'spruce_leaves') return 0x619961;
  if (b.endsWith('_leaves')) {
    return b === 'oak_leaves' || b === 'jungle_leaves' || b === 'acacia_leaves' || b === 'dark_oak_leaves' || b === 'mangrove_leaves'
      ? FOLIAGE
      : -1;
  }
  if (b === 'vine') return FOLIAGE;
  if (b === 'lily_pad') return 0x208030;
  if (b === 'water' || b === 'bubble_column' || b === 'water_cauldron') return WATER;
  if (b === 'redstone_wire') {
    const power = Number(state.props.power ?? 0) / 15;
    const r = Math.round(255 * (power * 0.6 + (power > 0 ? 0.4 : 0.3)));
    const g = Math.round(255 * Math.max(0, power * power * 0.7 - 0.5));
    const bl = Math.round(255 * Math.max(0, power * power * 0.6 - 0.7));
    return (r << 16) | (g << 8) | bl;
  }
  if (b === 'melon_stem' || b === 'pumpkin_stem') {
    const age = Number(state.props.age ?? 7);
    return ((age * 32) << 16) | ((255 - age * 8) << 8) | (age * 4);
  }
  if (b === 'attached_melon_stem' || b === 'attached_pumpkin_stem') return 0xe0c71c;
  if (b === 'pink_petals' || b === 'wildflowers' || b === 'leaf_litter') return b === 'leaf_litter' ? 0xa0703c : GRASS;
  if (b.startsWith('potted_')) return -1;
  // Anything else that asks for a tint is plant-like.
  return tintIndex >= 0 && /grass|fern|leaves|bush|stem/.test(b) ? GRASS : -1;
}

/** Blocks the game draws with code rather than a model: a simple stand-in shape for each. */
function placeholderBoxes(state: BlockState): [number, number, number, number, number, number][] {
  const b = state.block;
  const facing = state.props.facing;
  const onWall = (depth: number, x0: number, y0: number, x1: number, y1: number) => {
    // A flat box against the wall behind a wall-mounted block.
    switch (facing) {
      case 'south':
        return [x0, y0, 0, x1, y1, depth] as [number, number, number, number, number, number];
      case 'west':
        return [16 - depth, y0, x0, 16, y1, x1] as [number, number, number, number, number, number];
      case 'east':
        return [0, y0, x0, depth, y1, x1] as [number, number, number, number, number, number];
      default:
        return [x0, y0, 16 - depth, x1, y1, 16] as [number, number, number, number, number, number];
    }
  };
  if (b.endsWith('chest')) return [[1, 0, 1, 15, 14, 15]];
  if (b.endsWith('_bed')) return [[0, 3, 0, 16, 9, 16]];
  if (b.endsWith('wall_hanging_sign')) return [[1, 0, 7, 15, 10, 9], [0, 14, 6, 16, 16, 10]];
  if (b.endsWith('hanging_sign')) return [[1, 0, 7, 15, 10, 9]];
  if (b.endsWith('wall_sign')) return [onWall(2, 0, 4.5, 16, 12.5)];
  if (b.endsWith('_sign')) return [[0, 9, 7, 16, 17, 9], [7.3, 0, 7.3, 8.7, 9, 8.7]];
  if (b.endsWith('wall_banner')) return [onWall(1, 1, -12, 15, 14)];
  if (b.endsWith('_banner')) return [[1, 4, 7.5, 15, 30, 8.5], [7.3, 0, 7.3, 8.7, 28, 8.7]];
  if (b.endsWith('wall_head') || b.endsWith('wall_skull')) return [onWall(8, 4, 4, 12, 12)];
  if (b.endsWith('_head') || b.endsWith('_skull')) return [[4, 0, 4, 12, 8, 12]];
  if (b === 'conduit') return [[5, 5, 5, 11, 11, 11]];
  if (b === 'decorated_pot') return [[1, 0, 1, 15, 16, 15]];
  if (b === 'bell') return [[5, 6, 5, 11, 13, 11], [4, 4, 4, 12, 6, 12]];
  if (b.endsWith('shulker_box')) return [[0, 0, 0, 16, 16, 16]];
  if (b.endsWith('copper_golem_statue')) return [[4, 0, 4, 12, 14, 12]];
  if (b === 'end_portal' || b === 'end_gateway') return [[0, b === 'end_portal' ? 6 : 0, 0, 16, b === 'end_portal' ? 12 : 16, 16]];
  return [[2, 0, 2, 14, 14, 14]];
}

const INVISIBLE = new Set(['air', 'cave_air', 'void_air', 'barrier', 'light', 'structure_void', 'moving_piston']);

export class Bakery {
  private baked: (BakedModel | undefined)[] = [];
  private resolved = new Map<string, ResolvedModel | null>();

  constructor(readonly assets: Assets) {}

  model(id: number): BakedModel {
    if (id === 0) return EMPTY_MODEL;
    let m = this.baked[id];
    if (!m) {
      try {
        m = this.bake(stateOf(id));
      } catch (err) {
        console.warn(`Could not build the model of ${stateOf(id).key}`, err);
        m = this.cubeModel(this.assets.missing);
      }
      this.baked[id] = m;
    }
    return m;
  }

  private resolve(modelId: string): ResolvedModel | null {
    const id = modelId.startsWith('minecraft:') ? modelId.slice(10) : modelId;
    const cached = this.resolved.get(id);
    if (cached !== undefined) return cached;
    let elements: ModelElement[] | undefined;
    const textures: Record<string, TextureRef> = {};
    let ao = true;
    let aoSet = false;
    let cur: string | undefined = id;
    let found = false;
    for (let depth = 0; cur && depth < 32; depth++) {
      const model: ModelJson | undefined = this.assets.models[cur.startsWith('minecraft:') ? cur.slice(10) : cur];
      if (!model) break;
      found = true;
      if (!elements && model.elements) elements = model.elements;
      if (model.textures) {
        for (const [k, v] of Object.entries(model.textures)) if (!(k in textures)) textures[k] = v;
      }
      if (!aoSet && model.ambientocclusion !== undefined) {
        ao = model.ambientocclusion;
        aoSet = true;
      }
      cur = model.parent;
    }
    const result = found ? { elements: elements ?? [], textures, ao } : null;
    this.resolved.set(id, result);
    return result;
  }

  private texture(textures: Record<string, TextureRef>, ref: string): { sprite: Sprite; translucent: boolean } {
    let value: TextureRef | undefined = ref;
    let forced = false;
    for (let depth = 0; depth < 16; depth++) {
      if (value && typeof value === 'object') {
        forced = forced || !!value.force_translucent;
        value = value.sprite;
      }
      if (typeof value !== 'string') break;
      if (!value.startsWith('#')) {
        const sprite = this.assets.sprite(value);
        if (!sprite) break;
        return { sprite, translucent: forced || sprite.translucent };
      }
      value = textures[value.slice(1)];
    }
    return { sprite: this.assets.missing, translucent: false };
  }

  private variantsFor(state: BlockState): ModelVariant[] {
    const def = this.assets.blockDefs[state.block];
    if (!def) return [];
    const out: ModelVariant[] = [];
    const first = (v: ModelVariant | ModelVariant[]) => (Array.isArray(v) ? v[0] : v);
    if (def.variants) {
      for (const [key, value] of Object.entries(def.variants)) {
        let ok = true;
        if (key !== '') {
          for (const kv of key.split(',')) {
            const eq = kv.indexOf('=');
            if (state.props[kv.slice(0, eq)] !== kv.slice(eq + 1)) {
              ok = false;
              break;
            }
          }
        }
        if (ok) {
          out.push(first(value));
          break;
        }
      }
    }
    if (def.multipart) {
      for (const part of def.multipart) {
        if (!part.when || matches(part.when, state.props)) out.push(first(part.apply));
      }
    }
    return out;
  }

  private bake(state: BlockState): BakedModel {
    if (INVISIBLE.has(state.block)) return { ...EMPTY_MODEL, quads: [] };
    const quads: Quad[] = [];
    let ao = true;
    let anyModel = false;

    if (state.name.startsWith('minecraft:') && !this.assets.fallback) {
      for (const variant of this.variantsFor(state)) {
        const model = this.resolve(variant.model);
        if (!model) continue;
        anyModel = true;
        if (!model.ao) ao = false;
        if (model.elements.length === 0) {
          // Drawn by code in the game: stand in with a simple shape in the block's particle texture.
          if (state.block !== 'water' && state.block !== 'lava' && state.block !== 'bubble_column') {
            const tex = model.textures.particle ? this.texture(model.textures, '#particle') : null;
            const sprite = tex && tex.sprite !== this.assets.missing ? tex.sprite : this.assets.colorTile(state.block);
            for (const box of placeholderBoxes(state)) this.addBox(quads, box, sprite, LAYER_SOLID);
          }
          continue;
        }
        this.addElements(quads, model, variant, state);
      }
    }

    if (!anyModel && state.block !== 'water' && state.block !== 'lava') {
      this.addFallback(quads, state);
    }

    return this.finish(quads, state, ao);
  }

  /** Plain coloured shapes, for when the game's models are not available or a block is unknown. */
  private addFallback(quads: Quad[], state: BlockState) {
    const b = state.block;
    const sprite = state.name.startsWith('minecraft:') && state.def ? this.assets.colorTile(b) : this.assets.missing;
    const p = state.props;
    let boxes: [number, number, number, number, number, number][];
    if (b.endsWith('_slab')) {
      boxes = p.type === 'top' ? [[0, 8, 0, 16, 16, 16]] : p.type === 'double' ? [[0, 0, 0, 16, 16, 16]] : [[0, 0, 0, 16, 8, 16]];
    } else if (b.endsWith('_stairs')) {
      const top = p.half === 'top';
      const base: [number, number, number, number, number, number] = top ? [0, 8, 0, 16, 16, 16] : [0, 0, 0, 16, 8, 16];
      const y0 = top ? 0 : 8;
      const step: [number, number, number, number, number, number] =
        p.facing === 'east'
          ? [8, y0, 0, 16, y0 + 8, 16]
          : p.facing === 'west'
            ? [0, y0, 0, 8, y0 + 8, 16]
            : p.facing === 'south'
              ? [0, y0, 8, 16, y0 + 8, 16]
              : [0, y0, 0, 16, y0 + 8, 8];
      boxes = [base, step];
    } else if (b.endsWith('_carpet') || b === 'snow' || b.endsWith('pressure_plate')) {
      boxes = [[0, 0, 0, 16, b === 'snow' ? Number(p.layers ?? 1) * 2 : 1, 16]];
    } else if (b.endsWith('_fence') || b.endsWith('_wall')) {
      const w = b.endsWith('_wall') ? 4 : 6;
      boxes = [[w, 0, w, 16 - w, 16, 16 - w]];
      if (p.north && p.north !== 'false' && p.north !== 'none') boxes.push([7, 6, 0, 9, 15, 8]);
      if (p.south && p.south !== 'false' && p.south !== 'none') boxes.push([7, 6, 8, 9, 15, 16]);
      if (p.west && p.west !== 'false' && p.west !== 'none') boxes.push([0, 6, 7, 8, 15, 9]);
      if (p.east && p.east !== 'false' && p.east !== 'none') boxes.push([8, 6, 7, 16, 15, 9]);
    } else if (b.endsWith('_pane') || b === 'iron_bars' || b.endsWith('_bars')) {
      boxes = [[7, 0, 7, 9, 16, 9]];
      if (p.north === 'true') boxes.push([7, 0, 0, 9, 16, 7]);
      if (p.south === 'true') boxes.push([7, 0, 9, 9, 16, 16]);
      if (p.west === 'true') boxes.push([0, 0, 7, 7, 16, 9]);
      if (p.east === 'true') boxes.push([9, 0, 7, 16, 16, 9]);
    } else if (b.endsWith('_trapdoor')) {
      boxes = [p.half === 'top' ? [0, 13, 0, 16, 16, 16] : [0, 0, 0, 16, 3, 16]];
    } else if (b.endsWith('torch') || b.endsWith('_sapling') || b.endsWith('candle') || /^(dandelion|poppy|.*_tulip|.*_orchid|allium|azure_bluet|oxeye_daisy|cornflower|lily_of_the_valley|short_grass|fern|dead_bush)$/.test(b)) {
      boxes = [[6, 0, 6, 10, 10, 10]];
    } else if (b.endsWith('_door')) {
      boxes = [p.facing === 'east' ? [0, 0, 0, 3, 16, 16] : p.facing === 'west' ? [13, 0, 0, 16, 16, 16] : p.facing === 'south' ? [0, 0, 0, 16, 16, 3] : [0, 0, 13, 16, 16, 16]];
    } else {
      boxes = [[0, 0, 0, 16, 16, 16]];
    }
    for (const box of boxes) this.addBox(quads, box, sprite, LAYER_SOLID);
  }

  private addBox(quads: Quad[], box: [number, number, number, number, number, number], sprite: Sprite, layer: number) {
    const from: Vec3 = [box[0], box[1], box[2]];
    const to: Vec3 = [box[3], box[4], box[5]];
    for (let dir = 0; dir < 6; dir++) {
      const corners = FACE_CORNERS[dir];
      const p = new Float32Array(12);
      const uv = new Float32Array(8);
      for (let i = 0; i < 4; i++) {
        const c = corners[i];
        const x = c[0] ? to[0] : from[0];
        const y = c[1] ? to[1] : from[1];
        const z = c[2] ? to[2] : from[2];
        p[i * 3] = x / 16;
        p[i * 3 + 1] = y / 16;
        p[i * 3 + 2] = z / 16;
        const [u, v] = projectUv(dir, clamp16(x), clamp16(y), clamp16(z));
        uv[i * 2] = sprite.u0 + ((sprite.u1 - sprite.u0) * u) / 16;
        uv[i * 2 + 1] = sprite.v0 + ((sprite.v1 - sprite.v0) * v) / 16;
      }
      quads.push(makeQuad(p, uv, dir, -1, -1, FACE_SHADE[dir], layer));
    }
  }

  private addElements(quads: Quad[], model: ResolvedModel, variant: ModelVariant, state: BlockState) {
    const xTurns = (((variant.x ?? 0) / 90) % 4 + 4) % 4;
    const yTurns = (((variant.y ?? 0) / 90) % 4 + 4) % 4;
    const zTurns = (((variant.z ?? 0) / 90) % 4 + 4) % 4;
    const rotated = xTurns !== 0 || yTurns !== 0 || zTurns !== 0;
    const center: Vec3 = [8, 8, 8];

    for (const el of model.elements) {
      const from = el.from;
      const to = el.to;
      for (const [faceName, face] of Object.entries(el.faces)) {
        const dir = DIR_NAMES.indexOf(faceName);
        if (dir < 0) continue;
        const corners = FACE_CORNERS[dir];
        const { sprite, translucent } = this.texture(model.textures, face.texture);

        // Texture coordinates of the four corners, before any rotation of the geometry.
        const rect = face.uv;
        const quarter = (((face.rotation ?? 0) / 90) % 4 + 4) % 4;
        const us: number[] = [];
        const vs: number[] = [];
        const positions: Vec3[] = [];
        for (let i = 0; i < 4; i++) {
          const c = corners[i];
          const pos: Vec3 = [c[0] ? to[0] : from[0], c[1] ? to[1] : from[1], c[2] ? to[2] : from[2]];
          positions.push(pos);
          if (rect) {
            const k = (i + quarter) & 3;
            us.push(k === 0 || k === 1 ? rect[0] : rect[2]);
            vs.push(k === 0 || k === 3 ? rect[1] : rect[3]);
          } else {
            const [u, v] = projectUv(dir, pos[0], pos[1], pos[2]);
            us.push(u);
            vs.push(v);
          }
        }
        if (!rect && quarter !== 0) {
          // Rotation without explicit coordinates: shift which corner gets which coordinate.
          const u0 = us.slice();
          const v0 = vs.slice();
          for (let i = 0; i < 4; i++) {
            us[i] = u0[(i + quarter) & 3];
            vs[i] = v0[(i + quarter) & 3];
          }
        }

        // Element rotation.
        const rot = el.rotation;
        if (rot) {
          const origin = rot.origin ?? center;
          for (let i = 0; i < 4; i++) {
            let v = positions[i];
            if (rot.axis && rot.angle) {
              v = rotateAxis(v, rot.axis, rot.angle, origin);
              if (rot.rescale) {
                const scale = 1 / Math.cos((Math.abs(rot.angle) * Math.PI) / 180);
                if (rot.axis !== 'x') v[0] = origin[0] + (v[0] - origin[0]) * scale;
                if (rot.axis !== 'y') v[1] = origin[1] + (v[1] - origin[1]) * scale;
                if (rot.axis !== 'z') v[2] = origin[2] + (v[2] - origin[2]) * scale;
              }
            } else {
              if (rot.x) v = rotateAxis(v, 'x', rot.x, origin);
              if (rot.y) v = rotateAxis(v, 'y', rot.y, origin);
              if (rot.z) v = rotateAxis(v, 'z', rot.z, origin);
            }
            positions[i] = v;
          }
        }

        // Block rotation from the block definition.
        let cull = face.cullface ? DIR_NAMES.indexOf(face.cullface) : -1;
        if (rotated) {
          for (let i = 0; i < 4; i++) {
            const v = positions[i];
            const r = rotateBlock([v[0] - 8, v[1] - 8, v[2] - 8], xTurns, yTurns, zTurns);
            positions[i] = [r[0] + 8, r[1] + 8, r[2] + 8];
          }
          if (cull >= 0) {
            const d = DIR_VEC[cull];
            const r = rotateBlock([d[0], d[1], d[2]], xTurns, yTurns, zTurns);
            cull = dirOfNormal(r[0], r[1], r[2]);
          }
        }

        // Face normal from the final geometry.
        const a = positions[0];
        const b = positions[1];
        const c = positions[2];
        const d = positions[3];
        const e1: Vec3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        const e2: Vec3 = [d[0] - b[0], d[1] - b[1], d[2] - b[2]];
        const nx = e1[1] * e2[2] - e1[2] * e2[1];
        const ny = e1[2] * e2[0] - e1[0] * e2[2];
        const nz = e1[0] * e2[1] - e1[1] * e2[0];
        const finalDir = nx === 0 && ny === 0 && nz === 0 ? dir : dirOfNormal(nx, ny, nz);

        if (variant.uvlock && rotated) {
          for (let i = 0; i < 4; i++) {
            const v = positions[i];
            const [u, w] = projectUv(finalDir, clamp16(v[0]), clamp16(v[1]), clamp16(v[2]));
            us[i] = u;
            vs[i] = w;
          }
        }

        const p = new Float32Array(12);
        const uv = new Float32Array(8);
        // Pull the coordinates a hair towards the middle of the face so neighbouring tiles never bleed in.
        const cu = (us[0] + us[1] + us[2] + us[3]) / 4;
        const cv = (vs[0] + vs[1] + vs[2] + vs[3]) / 4;
        for (let i = 0; i < 4; i++) {
          p[i * 3] = positions[i][0] / 16;
          p[i * 3 + 1] = positions[i][1] / 16;
          p[i * 3 + 2] = positions[i][2] / 16;
          const u = us[i] + Math.sign(cu - us[i]) * 0.01;
          const v = vs[i] + Math.sign(cv - vs[i]) * 0.01;
          uv[i * 2] = sprite.u0 + ((sprite.u1 - sprite.u0) * u) / 16;
          uv[i * 2 + 1] = sprite.v0 + ((sprite.v1 - sprite.v0) * v) / 16;
        }

        let shadeDir = finalDir;
        if (el.shade_direction_override) {
          const o = DIR_NAMES.indexOf(el.shade_direction_override);
          if (o >= 0) shadeDir = o;
        }
        const shade = el.shade === false ? 1 : FACE_SHADE[shadeDir];
        const layer = translucent ? LAYER_TRANSLUCENT : sprite.cutout ? LAYER_CUTOUT : LAYER_SOLID;
        const tint = face.tintindex !== undefined && face.tintindex >= 0 ? tintOf(state, face.tintindex) : -1;
        quads.push(makeQuad(p, uv, finalDir, cull, tint, shade, layer));
      }
    }
  }

  private cubeModel(sprite: Sprite): BakedModel {
    const quads: Quad[] = [];
    this.addBox(quads, [0, 0, 0, 16, 16, 16], sprite, LAYER_SOLID);
    for (const q of quads) q.cull = q.dir;
    return { quads, occludes: 63, full: true, box: [0, 0, 0, 1, 1, 1], ao: true, fluid: null, fluidHeight: 0 };
  }

  private finish(quads: Quad[], state: BlockState, ao: boolean): BakedModel {
    let occludes = 0;
    let sides = 0;
    const box: [number, number, number, number, number, number] = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (const q of quads) {
      const p = q.p;
      for (let i = 0; i < 4; i++) {
        for (let a = 0; a < 3; a++) {
          const v = p[i * 3 + a];
          if (v < box[a]) box[a] = v;
          if (v > box[a + 3]) box[a + 3] = v;
        }
      }
      if (q.boundary && coversFace(q)) {
        sides |= 1 << q.dir;
        if (q.layer === LAYER_SOLID) {
          occludes |= 1 << q.dir;
          // A face that fills its side is hidden by a full neighbour even when the model does not say so.
          if (q.cull < 0) q.cull = q.dir;
        }
      }
    }
    if (quads.length === 0) box.splice(0, 6, 0, 0, 0, 1, 1, 1);
    for (let a = 0; a < 3; a++) {
      // Give flat shapes a little thickness so they can be picked.
      if (box[a + 3] - box[a] < 0.03) {
        box[a] -= 0.03;
        box[a + 3] += 0.03;
      }
      box[a] = Math.max(0, box[a]);
      box[a + 3] = Math.min(1, box[a + 3]);
    }

    let fluid: 'water' | 'lava' | null = null;
    let fluidHeight = 0;
    const b = state.block;
    if (b === 'water' || b === 'lava') {
      fluid = b;
      const level = Number(state.props.level ?? 0);
      fluidHeight = level >= 8 ? 1 : level === 0 ? 14 / 16 : ((8 - level) / 9) * (15 / 16) + 1 / 32;
      box.splice(0, 6, 0, 0, 0, 1, fluidHeight, 1);
    } else if (state.props.waterlogged === 'true' || b === 'bubble_column' || b === 'kelp' || b === 'kelp_plant' || b === 'seagrass' || b === 'tall_seagrass') {
      fluid = 'water';
      fluidHeight = 14 / 16;
    }

    return { quads, occludes, full: sides === 63, box, ao, fluid, fluidHeight };
  }
}

function clamp16(v: number): number {
  return v < 0 ? 0 : v > 16 ? 16 : v;
}

function matches(when: WhenClause, props: Readonly<Record<string, string>>): boolean {
  if (when.OR) return when.OR.some((w) => matches(w, props));
  if (when.AND) return when.AND.every((w) => matches(w, props));
  for (const [key, expected] of Object.entries(when)) {
    const actual = props[key];
    if (actual === undefined) return false;
    let text = String(expected);
    const negate = text.startsWith('!');
    if (negate) text = text.slice(1);
    const hit = text.split('|').includes(actual);
    if (hit === negate) return false;
  }
  return true;
}

const EPS = 1e-4;

function makeQuad(p: Float32Array, uv: Float32Array, dir: number, cull: number, tint: number, shade: number, layer: number): Quad {
  // Does the face lie flat on the outer side of the block's cube in its direction?
  const normalAxis = dir < 2 ? 1 : dir < 4 ? 2 : 0;
  const plane = dir & 1 ? 1 : 0;
  let boundary = true;
  for (let i = 0; i < 4; i++) {
    if (Math.abs(p[i * 3 + normalAxis] - plane) > EPS) {
      boundary = false;
      break;
    }
  }
  const corners = new Uint8Array(4);
  if (boundary) {
    const [t1, t2] = tangentAxes(dir);
    let c1 = 0;
    let c2 = 0;
    for (let i = 0; i < 4; i++) {
      c1 += p[i * 3 + t1];
      c2 += p[i * 3 + t2];
    }
    c1 /= 4;
    c2 /= 4;
    for (let i = 0; i < 4; i++) {
      corners[i] = (p[i * 3 + t1] > c1 ? 1 : 0) | (p[i * 3 + t2] > c2 ? 2 : 0);
    }
  }
  return { p, uv, dir, cull, tint, shade, layer, boundary, corners };
}

/** Whether a boundary quad spans the whole side of the block. */
function coversFace(q: Quad): boolean {
  const [b1, b2] = tangentAxes(q.dir);
  let min1 = 1;
  let max1 = 0;
  let min2 = 1;
  let max2 = 0;
  for (let i = 0; i < 4; i++) {
    const v1 = q.p[i * 3 + b1];
    const v2 = q.p[i * 3 + b2];
    if (v1 < min1) min1 = v1;
    if (v1 > max1) max1 = v1;
    if (v2 < min2) min2 = v2;
    if (v2 > max2) max2 = v2;
  }
  return min1 < EPS && min2 < EPS && max1 > 1 - EPS && max2 > 1 - EPS;
}

/** The two tangent axes of a face direction, as used by `Quad.corners`. */
export function tangentAxes(dir: number): [number, number] {
  return [dir < 2 ? 0 : dir < 4 ? 0 : 2, dir < 2 ? 2 : 1];
}
