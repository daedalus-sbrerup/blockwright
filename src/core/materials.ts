// The shopping list of a build: which items, and how many, are needed to place its blocks.

import { blockDefs, displayName, stateOf } from './blocks';

export interface Material {
  /** Item id without namespace for vanilla items, the full id otherwise. */
  item: string;
  label: string;
  count: number;
  /** A state id that shows what the item looks like when placed. */
  sample: number;
}

const SKIP = /^(air|cave_air|void_air|piston_head|moving_piston|fire|soul_fire|nether_portal|end_portal|end_gateway|frosted_ice|bubble_column|structure_void|light|barrier)$/;

const ITEM_OF: Record<string, string> = {
  redstone_wire: 'redstone',
  tripwire: 'string',
  kelp_plant: 'kelp',
  weeping_vines_plant: 'weeping_vines',
  twisting_vines_plant: 'twisting_vines',
  cave_vines: 'glow_berries',
  cave_vines_plant: 'glow_berries',
  bamboo_sapling: 'bamboo',
  big_dripleaf_stem: 'big_dripleaf',
  water_cauldron: 'cauldron',
  lava_cauldron: 'cauldron',
  powder_snow_cauldron: 'cauldron',
  water: 'water_bucket',
  lava: 'lava_bucket',
  powder_snow: 'powder_snow_bucket',
  carrots: 'carrot',
  potatoes: 'potato',
  beetroots: 'beetroot_seeds',
  wheat: 'wheat_seeds',
  melon_stem: 'melon_seeds',
  attached_melon_stem: 'melon_seeds',
  pumpkin_stem: 'pumpkin_seeds',
  attached_pumpkin_stem: 'pumpkin_seeds',
  sweet_berry_bush: 'sweet_berries',
  cocoa: 'cocoa_beans',
  torchflower_crop: 'torchflower_seeds',
  pitcher_crop: 'pitcher_pod',
  farmland: 'dirt',
  tall_seagrass: 'seagrass',
};

function itemsFor(id: number): [string, number][] {
  const s = stateOf(id);
  const b = s.block;
  const p = s.props;
  if (!s.name.startsWith('minecraft:')) return [[s.name, 1]];
  if (SKIP.test(b)) return [];
  // The second block of a two-block item is not a second item.
  if (p.half === 'upper' && (b.endsWith('_door') || 'half' in (s.def?.props ?? {}))) return [];
  if (p.part === 'head' && b.endsWith('_bed')) return [];
  if ((b === 'water' || b === 'lava') && p.level !== '0') return [];

  if (b.startsWith('potted_')) {
    const plant = b.slice(7);
    const plantItem = plant === 'azalea_bush' ? 'azalea' : plant === 'flowering_azalea_bush' ? 'flowering_azalea' : plant;
    return [
      ['flower_pot', 1],
      [plantItem, 1],
    ];
  }

  let item = ITEM_OF[b];
  if (!item) {
    item = b
      .replace(/_wall_hanging_sign$/, '_hanging_sign')
      .replace(/_wall_sign$/, '_sign')
      .replace(/_wall_banner$/, '_banner')
      .replace(/_wall_head$/, '_head')
      .replace(/_wall_skull$/, '_skull')
      .replace(/_coral_wall_fan$/, '_coral_fan')
      .replace(/wall_torch$/, 'torch');
    if (item !== b && !blockDefs.has(item)) item = b;
  }

  let count = 1;
  if (b.endsWith('_slab') && p.type === 'double') count = 2;
  else if (b === 'snow') count = Number(p.layers ?? 1);
  else if (b.endsWith('candle') && p.candles) count = Number(p.candles);
  else if (b === 'sea_pickle') count = Number(p.pickles ?? 1);
  else if (b === 'turtle_egg') count = Number(p.eggs ?? 1);
  else if (p.flower_amount) count = Number(p.flower_amount);
  else if (p.segment_amount) count = Number(p.segment_amount);
  const out: [string, number][] = [[item, count]];
  if (p.waterlogged === 'true') out.push(['water_bucket', 1]);
  return out;
}

/** Items needed for a set of blocks, most needed first. */
export function materialList(histogram: Map<number, number>): Material[] {
  const totals = new Map<string, Material>();
  for (const [id, n] of histogram) {
    for (const [item, per] of itemsFor(id)) {
      const existing = totals.get(item);
      if (existing) existing.count += n * per;
      else totals.set(item, { item, label: displayName(item), count: n * per, sample: id });
    }
  }
  return [...totals.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
}

/** "3 stacks + 12" for a count of items that stack to 64. */
export function stackText(count: number): string {
  if (count < 64) return String(count);
  const boxes = Math.floor(count / (64 * 27));
  const rest = count - boxes * 64 * 27;
  const stacks = Math.floor(rest / 64);
  const loose = rest % 64;
  const parts: string[] = [];
  if (boxes > 0) parts.push(`${boxes} ${boxes === 1 ? 'shulker box' : 'shulker boxes'}`);
  if (stacks > 0) parts.push(`${stacks} ${stacks === 1 ? 'stack' : 'stacks'}`);
  if (loose > 0) parts.push(String(loose));
  return parts.join(' + ');
}
