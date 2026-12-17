// Rotating and mirroring block states, so that a rotated or flipped build keeps its stairs,
// doors, fences and rails pointing the right way.
//
// Directions follow the game: north is -z, east is +x, south is +z, west is -x. A quarter turn
// is clockwise seen from above (north → east → south → west).

import { stateId, stateOf, type BlockState } from './blocks';

export type Axis = 'x' | 'y' | 'z';

const HORIZONTAL = ['north', 'east', 'south', 'west'];

function rotateDir(dir: string, turns: number): string {
  const i = HORIZONTAL.indexOf(dir);
  return i < 0 ? dir : HORIZONTAL[(i + turns) & 3];
}

function mirrorDir(dir: string, axis: Axis): string {
  if (axis === 'x') return dir === 'east' ? 'west' : dir === 'west' ? 'east' : dir;
  if (axis === 'z') return dir === 'north' ? 'south' : dir === 'south' ? 'north' : dir;
  return dir === 'up' ? 'down' : dir === 'down' ? 'up' : dir;
}

/** Applies a direction mapping to every direction word in a compound value such as "ascending_east" or "down_east". */
function mapParts(value: string, map: (dir: string) => string): string {
  return value
    .split('_')
    .map((p) => map(p))
    .join('_');
}

function normalizeRailShape(value: string): string {
  // Curves are written with the north/south part first; straights as north_south and east_west.
  const parts = value.split('_');
  if (parts[0] === 'ascending') return value;
  const set = new Set(parts);
  if (set.has('north') && set.has('south')) return 'north_south';
  if (set.has('east') && set.has('west')) return 'east_west';
  const ns = set.has('north') ? 'north' : 'south';
  const ew = set.has('east') ? 'east' : 'west';
  return `${ns}_${ew}`;
}

const SWAP_LEFT_RIGHT: Record<string, string> = {
  left: 'right',
  right: 'left',
  inner_left: 'inner_right',
  inner_right: 'inner_left',
  outer_left: 'outer_right',
  outer_right: 'outer_left',
};

const SWAP_VERTICAL: Record<string, string> = {
  top: 'bottom',
  bottom: 'top',
  upper: 'lower',
  lower: 'upper',
  floor: 'ceiling',
  ceiling: 'floor',
  up: 'down',
  down: 'up',
};

function transformProps(
  block: string,
  props: Readonly<Record<string, string>>,
  mapDir: (dir: string) => string,
  kind: { turns: number } | { mirror: Axis },
): Record<string, string> {
  const out: Record<string, string> = {};
  const turns = 'turns' in kind ? kind.turns & 3 : 0;
  const mirror = 'mirror' in kind ? kind.mirror : undefined;
  for (const [key, value] of Object.entries(props)) {
    // Properties named after a direction (fence and wall connections, vines, redstone): the key moves.
    // It stays where it is when the block has no property for the other side (a wall's post has "up" but no "down").
    if (key === 'north' || key === 'east' || key === 'south' || key === 'west' || key === 'up' || key === 'down') {
      const moved = mapDir(key);
      out[moved in props ? moved : key] = value;
      continue;
    }
    switch (key) {
      case 'facing':
      case 'vertical_direction':
        out[key] = mapDir(value);
        break;
      case 'axis':
        out[key] = turns & 1 ? (value === 'x' ? 'z' : value === 'z' ? 'x' : value) : value;
        break;
      case 'rotation': {
        // Sixteen steps, 0 = south, 4 = west, 8 = north, 12 = east.
        const r = Number(value);
        if (!Number.isInteger(r)) {
          out[key] = value;
        } else if (mirror === 'x') {
          out[key] = String((16 - r) % 16);
        } else if (mirror === 'z') {
          out[key] = String((24 - r) % 16);
        } else {
          out[key] = String((r + turns * 4) % 16);
        }
        break;
      }
      case 'shape':
        if (block.endsWith('rail')) {
          out[key] = normalizeRailShape(mapParts(value, mapDir));
        } else {
          // Stairs: the shape is relative to the facing, so only a mirror changes it.
          out[key] = mirror && mirror !== 'y' ? (SWAP_LEFT_RIGHT[value] ?? value) : value;
        }
        break;
      case 'orientation':
        out[key] = mapParts(value, mapDir);
        break;
      case 'hinge':
        out[key] = mirror && mirror !== 'y' ? (SWAP_LEFT_RIGHT[value] ?? value) : value;
        break;
      case 'type':
        if (mirror === 'y') out[key] = SWAP_VERTICAL[value] ?? value;
        else if (mirror && (value === 'left' || value === 'right')) out[key] = SWAP_LEFT_RIGHT[value];
        else out[key] = value;
        break;
      case 'half':
      case 'face':
      case 'attachment':
        out[key] = mirror === 'y' ? (SWAP_VERTICAL[value] ?? value) : value;
        break;
      case 'hanging':
        out[key] = mirror === 'y' ? (value === 'true' ? 'false' : 'true') : value;
        break;
      default:
        out[key] = value;
    }
  }
  return out;
}

/** The state with its new property values. A value the block does not have (a crafter cannot face sideways with its top down) keeps the old one. */
function transformed(s: BlockState, props: Record<string, string>): number {
  if (s.def) {
    for (const k of Object.keys(props)) {
      if (!s.def.props[k]?.includes(props[k])) props[k] = s.props[k];
    }
  }
  return stateId(s.name, props);
}

const rotateCache = [new Map<number, number>(), new Map<number, number>(), new Map<number, number>()];
const mirrorCache: Record<Axis, Map<number, number>> = { x: new Map(), y: new Map(), z: new Map() };

/** The state after turning the build by a number of clockwise quarter turns around the vertical axis. */
export function rotateState(id: number, turns: number): number {
  const t = turns & 3;
  if (t === 0 || id === 0) return id;
  const cache = rotateCache[t - 1];
  const hit = cache.get(id);
  if (hit !== undefined) return hit;
  const s = stateOf(id);
  let out = id;
  if (Object.keys(s.props).length > 0) {
    out = transformed(s, transformProps(s.block, s.props, (d) => rotateDir(d, t), { turns: t }));
  }
  cache.set(id, out);
  return out;
}

/** The state after mirroring the build along an axis (x: east and west swap, y: up and down, z: north and south). */
export function mirrorState(id: number, axis: Axis): number {
  if (id === 0) return id;
  const cache = mirrorCache[axis];
  const hit = cache.get(id);
  if (hit !== undefined) return hit;
  const s = stateOf(id);
  let out = id;
  if (Object.keys(s.props).length > 0) {
    out = transformed(s, transformProps(s.block, s.props, (d) => mirrorDir(d, axis), { mirror: axis }));
  }
  cache.set(id, out);
  return out;
}
