// Keeping fences, walls, panes and stairs joined up after an edit, the way the game updates
// them when a neighbour changes.

import { stateOf, withProps, type BlockState } from './blocks';

type Kind = 'fence' | 'nether_fence' | 'pane' | 'wall' | 'stairs' | 'gate' | null;

const kindCache = new Map<number, Kind>();

function kindOf(id: number): Kind {
  let k = kindCache.get(id);
  if (k !== undefined) return k;
  const s = stateOf(id);
  const b = s.block;
  if (!s.def) k = null;
  else if (b.endsWith('_stairs')) k = 'stairs';
  else if (b === 'nether_brick_fence') k = 'nether_fence';
  else if (b.endsWith('_fence')) k = 'fence';
  else if (b.endsWith('_fence_gate')) k = 'gate';
  else if (b.endsWith('_wall') && 'up' in s.def.props) k = 'wall';
  else if ((b.endsWith('glass_pane') || b === 'iron_bars' || b.endsWith('_bars')) && 'north' in s.def.props) k = 'pane';
  else k = null;
  kindCache.set(id, k);
  return k;
}

/** Whether a state is one this module keeps connected. */
export function isConnectable(id: number): boolean {
  const k = kindOf(id);
  return k !== null && k !== 'gate';
}

const NO_CONNECT = /(_leaves|^barrier|pumpkin|^jack_o_lantern|^melon|shulker_box)$/;

const SIDES = [
  { name: 'north', dx: 0, dz: -1, axis: 'z' },
  { name: 'east', dx: 1, dz: 0, axis: 'x' },
  { name: 'south', dx: 0, dz: 1, axis: 'z' },
  { name: 'west', dx: -1, dz: 0, axis: 'x' },
] as const;

const LEFT_OF: Record<string, string> = { north: 'west', west: 'south', south: 'east', east: 'north' };
const OPPOSITE: Record<string, string> = { north: 'south', south: 'north', east: 'west', west: 'east' };
const STEP: Record<string, [number, number]> = { north: [0, -1], south: [0, 1], east: [1, 0], west: [-1, 0] };

export interface ConnectWorld {
  get(x: number, y: number, z: number): number;
  /** Whether the block fills its whole cube (so that things attach to its sides). */
  isFull(id: number): boolean;
}

function gateAlong(s: BlockState, axis: 'x' | 'z'): boolean {
  // A gate joins fences and walls on the sides it does not open towards.
  const facing = s.props.facing;
  return axis === 'x' ? facing === 'north' || facing === 'south' : facing === 'east' || facing === 'west';
}

function connects(kind: Kind, neighbour: number, axis: 'x' | 'z', world: ConnectWorld): boolean {
  if (neighbour === 0) return false;
  const nk = kindOf(neighbour);
  const ns = stateOf(neighbour);
  switch (kind) {
    case 'fence':
      if (nk === 'fence') return true;
      if (nk === 'gate') return gateAlong(ns, axis);
      break;
    case 'nether_fence':
      if (nk === 'nether_fence') return true;
      if (nk === 'gate') return gateAlong(ns, axis);
      break;
    case 'pane':
      if (nk === 'pane' || nk === 'wall') return true;
      break;
    case 'wall':
      if (nk === 'wall' || nk === 'pane') return true;
      if (nk === 'gate') return gateAlong(ns, axis);
      break;
    default:
      return false;
  }
  return world.isFull(neighbour) && !NO_CONNECT.test(ns.block);
}

function stairsShape(s: BlockState, x: number, y: number, z: number, world: ConnectWorld): string {
  const facing = s.props.facing;
  const half = s.props.half;
  const at = (dir: string) => {
    const [dx, dz] = STEP[dir];
    const id = world.get(x + dx, y, z + dz);
    return kindOf(id) === 'stairs' ? stateOf(id) : null;
  };
  const differs = (dir: string) => {
    const n = at(dir);
    return !n || n.props.facing !== facing || n.props.half !== half;
  };
  const axisOf = (dir: string) => (dir === 'north' || dir === 'south' ? 'z' : 'x');
  const front = at(facing);
  if (front && front.props.half === half) {
    const f = front.props.facing;
    if (axisOf(f) !== axisOf(facing) && differs(OPPOSITE[f])) return f === LEFT_OF[facing] ? 'outer_left' : 'outer_right';
  }
  const back = at(OPPOSITE[facing]);
  if (back && back.props.half === half) {
    const f = back.props.facing;
    if (axisOf(f) !== axisOf(facing) && differs(f)) return f === LEFT_OF[facing] ? 'inner_left' : 'inner_right';
  }
  return 'straight';
}

/** The state a connectable block should have at a position, given its neighbours. */
export function connectedState(id: number, x: number, y: number, z: number, world: ConnectWorld): number {
  const kind = kindOf(id);
  if (!kind || kind === 'gate') return id;
  const s = stateOf(id);
  if (kind === 'stairs') {
    if (!s.props.facing || !s.props.half) return id;
    const shape = stairsShape(s, x, y, z, world);
    return shape === s.props.shape ? id : withProps(id, { shape });
  }
  const changes: Record<string, string> = {};
  if (kind === 'wall') {
    const above = world.get(x, y + 1, z);
    const aboveState = stateOf(above);
    const aboveKind = kindOf(above);
    const aboveCovers = above !== 0 && world.isFull(above);
    const linked: Record<string, boolean> = {};
    for (const side of SIDES) {
      const on = connects(kind, world.get(x + side.dx, y, z + side.dz), side.axis, world);
      linked[side.name] = on;
      let value = 'none';
      if (on) {
        const aboveJoins = aboveKind === 'wall' ? aboveState.props[side.name] !== 'none' : aboveKind === 'pane' && aboveState.props[side.name] === 'true';
        value = aboveCovers || aboveJoins ? 'tall' : 'low';
      }
      changes[side.name] = value;
    }
    const { north, south, east, west } = linked;
    let up = (!north && !south && !east && !west) || north !== south || east !== west;
    if (!up) {
      const tallPair = (changes.north === 'tall' && changes.south === 'tall') || (changes.east === 'tall' && changes.west === 'tall');
      if (aboveKind === 'wall' && aboveState.props.up === 'true') up = true;
      else if (!tallPair && above !== 0 && /(torch|_sign|_banner|lantern|_head|_skull|_pressure_plate|_candle|candle|_fence|_post)$/.test(aboveState.block)) up = true;
    }
    changes.up = up ? 'true' : 'false';
  } else {
    for (const side of SIDES) {
      changes[side.name] = connects(kind, world.get(x + side.dx, y, z + side.dz), side.axis, world) ? 'true' : 'false';
    }
  }
  let same = true;
  for (const k in changes) {
    if (s.props[k] !== changes[k]) {
      same = false;
      break;
    }
  }
  return same ? id : withProps(id, changes);
}
