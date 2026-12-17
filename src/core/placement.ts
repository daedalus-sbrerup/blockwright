// Choosing a block's state when it is placed by hand, the way the game does: stairs face the
// builder, logs follow the clicked side, torches turn into wall torches, doors get both halves.

import { blockDefs, stateId, stateOf } from './blocks';

/** Direction indices: 0 down, 1 up, 2 north, 3 south, 4 west, 5 east. */
const NAMES = ['down', 'up', 'north', 'south', 'west', 'east'];
const OPP = [1, 0, 3, 2, 5, 4];
const AXIS_OF = ['y', 'y', 'z', 'z', 'x', 'x'];
const VEC = [
  [0, -1, 0],
  [0, 1, 0],
  [0, 0, -1],
  [0, 0, 1],
  [-1, 0, 0],
  [1, 0, 0],
];

export interface PlacementContext {
  /** The side of the existing block that was clicked. */
  face: number;
  /** Where on the clicked block the pointer was, as fractions 0..1 of the block. */
  hit: [number, number, number];
  /** The horizontal direction the view looks towards (2..5). */
  look: number;
  /** The direction the view looks towards including up and down (0..5). */
  lookNearest: number;
  /** View direction around the vertical axis in radians, as the camera's yaw. */
  yaw: number;
}

export interface Placement {
  id: number;
  /** Further blocks that belong to the placed one (the top of a door, the head of a bed). */
  extra: { dx: number; dy: number; dz: number; id: number }[];
}

// Blocks face the builder unless listed here.
const FACES_AWAY = /(_stairs|_door|_fence_gate|_bed|observer)$/;
const ON_CLICKED_FACE = /(end_rod|lightning_rod|_bud|amethyst_cluster|shulker_box|ladder|wall_torch|wall_sign|wall_banner|wall_head|wall_skull|wall_fan|_button|lever|tripwire_hook|cocoa|_trapdoor|hopper|wall_hanging_sign)$/;
const TALL_PLANTS = new Set([
  'tall_grass',
  'large_fern',
  'sunflower',
  'lilac',
  'rose_bush',
  'peony',
  'pitcher_plant',
  'small_dripleaf',
  'tall_seagrass',
]);

/** The wall-mounted form of a block placed against a side, when it has one. */
function wallVariant(block: string): string | undefined {
  let name: string | undefined;
  if (block.endsWith('torch') && !block.includes('wall_')) name = block.replace(/torch$/, 'wall_torch');
  else if (block.endsWith('_hanging_sign') && !block.includes('wall_')) name = block.replace(/_hanging_sign$/, '_wall_hanging_sign');
  else if (block.endsWith('_sign') && !block.includes('wall_') && !block.includes('hanging')) name = block.replace(/_sign$/, '_wall_sign');
  else if (block.endsWith('_banner') && !block.includes('wall_')) name = block.replace(/_banner$/, '_wall_banner');
  else if (block.endsWith('_head') && !block.includes('wall_') && !block.startsWith('piston')) name = block.replace(/_head$/, '_wall_head');
  else if (block.endsWith('_skull') && !block.includes('wall_')) name = block.replace(/_skull$/, '_wall_skull');
  else if (block.endsWith('_coral_fan')) name = block.replace(/_coral_fan$/, '_coral_wall_fan');
  return name && blockDefs.has(name) ? name : undefined;
}

/** The state to place for the chosen block, given how it was clicked into place. */
export function placementFor(baseId: number, ctx: PlacementContext): Placement {
  const base = stateOf(baseId);
  if (!base.def) return { id: baseId, extra: [] };
  let block = base.block;
  const side = ctx.face >= 2;
  const props: Record<string, string> = { ...base.props };

  if (side) {
    const wall = wallVariant(block);
    if (wall) {
      block = wall;
      const wallDef = blockDefs.get(wall)!;
      for (const k of Object.keys(props)) if (!(k in wallDef.props)) delete props[k];
    }
  }
  const def = blockDefs.get(block)!;
  const has = (k: string) => k in def.props;
  const allows = (k: string, v: string) => def.props[k]?.includes(v);
  const upperHalf = ctx.face === 0 || (side && ctx.hit[1] > 0.5);

  if (has('axis') && allows('axis', 'y')) props.axis = AXIS_OF[ctx.face];
  else if (has('axis')) props.axis = AXIS_OF[ctx.look]; // portals and the like: only x and z

  if (has('facing')) {
    const sixWay = allows('facing', 'up');
    let facing: number;
    if (block === 'hopper') {
      facing = ctx.face === 1 || ctx.face === 0 ? 0 : OPP[ctx.face];
    } else if (block.endsWith('_trapdoor')) {
      facing = side ? ctx.face : OPP[ctx.look];
    } else if (ON_CLICKED_FACE.test(block)) {
      facing = sixWay || side ? ctx.face : OPP[ctx.look];
    } else if (FACES_AWAY.test(block)) {
      facing = sixWay ? ctx.lookNearest : ctx.look;
    } else {
      facing = sixWay ? OPP[ctx.lookNearest] : OPP[ctx.look];
    }
    if (allows('facing', NAMES[facing])) props.facing = NAMES[facing];
  }

  if (has('half') && allows('half', 'top')) props.half = upperHalf ? 'top' : 'bottom';
  if (has('type') && allows('type', 'top') && props.type !== 'double') props.type = upperHalf ? 'top' : 'bottom';
  if (has('face') && allows('face', 'wall')) props.face = ctx.face === 1 ? 'floor' : ctx.face === 0 ? 'ceiling' : 'wall';
  if (has('hanging')) props.hanging = ctx.face === 0 ? 'true' : 'false';
  if (has('vertical_direction')) props.vertical_direction = ctx.face === 0 ? 'down' : 'up';
  if (has('attachment') && block === 'bell') props.attachment = ctx.face === 1 ? 'floor' : ctx.face === 0 ? 'ceiling' : 'single_wall';
  if (has('rotation') && allows('rotation', '15')) {
    const step = Math.round((-ctx.yaw / (Math.PI * 2)) * 16);
    props.rotation = String(((step % 16) + 16) % 16);
  }
  if (block.endsWith('rail') && has('shape')) props.shape = ctx.look === 2 || ctx.look === 3 ? 'north_south' : 'east_west';
  if (block.endsWith('_leaves') && has('persistent')) props.persistent = 'true';

  // Vines, glow lichen and sculk veins cling to the block they were placed against.
  if ((block === 'vine' || block === 'glow_lichen' || block === 'sculk_vein' || block === 'resin_clump') && has('north')) {
    for (const d of NAMES) if (has(d)) props[d] = 'false';
    const against = NAMES[OPP[ctx.face]];
    if (has(against)) props[against] = 'true';
    else if (has('up')) props.up = 'true';
  }

  const id = stateId(block, props);
  const extra: Placement['extra'] = [];
  if (block.endsWith('_door') && has('half')) {
    const lower = stateId(block, { ...props, half: 'lower' });
    extra.push({ dx: 0, dy: 1, dz: 0, id: stateId(block, { ...props, half: 'upper' }) });
    return { id: lower, extra };
  }
  if (TALL_PLANTS.has(block) && has('half')) {
    const lower = stateId(block, { ...props, half: 'lower' });
    extra.push({ dx: 0, dy: 1, dz: 0, id: stateId(block, { ...props, half: 'upper' }) });
    return { id: lower, extra };
  }
  if (block.endsWith('_bed') && has('part')) {
    const v = VEC[NAMES.indexOf(props.facing)];
    const foot = stateId(block, { ...props, part: 'foot' });
    extra.push({ dx: v[0], dy: 0, dz: v[2], id: stateId(block, { ...props, part: 'head' }) });
    return { id: foot, extra };
  }
  return { id, extra };
}

/** Whether placing `heldId` against the clicked block should instead turn that block into a double slab. */
export function mergesIntoDoubleSlab(heldId: number, clickedId: number, face: number): boolean {
  const held = stateOf(heldId);
  const clicked = stateOf(clickedId);
  if (!held.block.endsWith('_slab') || held.block !== clicked.block) return false;
  return (clicked.props.type === 'bottom' && face === 1) || (clicked.props.type === 'top' && face === 0);
}
