// The palette's list of blocks: which ones are offered, how they are grouped and searched.

import { blockDefs, displayName } from '../core/blocks';

export type Category = 'all' | 'stone' | 'wood' | 'color' | 'nature' | 'metal' | 'redstone' | 'decor';

export const CATEGORIES: [Category, string][] = [
  ['all', 'All'],
  ['stone', 'Stone'],
  ['wood', 'Wood'],
  ['color', 'Colour'],
  ['nature', 'Nature'],
  ['metal', 'Metal'],
  ['redstone', 'Redstone'],
  ['decor', 'Decor'],
];

export interface PaletteBlock {
  name: string;
  label: string;
  category: Category;
  /** Lower-case text the search matches against. */
  search: string;
}

// Blocks that only exist as part of another block, or that cannot be seen.
const HIDDEN =
  /^(air|cave_air|void_air|moving_piston|piston_head|bubble_column|end_portal|end_gateway|frosted_ice|kelp_plant|weeping_vines_plant|twisting_vines_plant|cave_vines_plant|big_dripleaf_stem|bamboo_sapling|tripwire|structure_void|light|barrier|attached_melon_stem|attached_pumpkin_stem|tall_seagrass)$|wall_torch$|_wall_sign$|_wall_hanging_sign$|_wall_banner$|_wall_head$|_wall_skull$|_coral_wall_fan$/;

const COLORS = 'white|orange|magenta|light_blue|yellow|lime|pink|gray|light_gray|cyan|purple|blue|brown|green|red|black';
const WOODS = 'oak|spruce|birch|jungle|acacia|dark_oak|mangrove|cherry|bamboo|crimson|warped|pale_oak';

const RE_REDSTONE =
  /redstone|repeater|comparator|piston|observer|hopper|dispenser|dropper|lever|_button$|pressure_plate|rail$|^tnt$|^target$|daylight_detector|sculk_sensor|tripwire_hook|note_block|^crafter$|lightning_rod|^slime_block$|^honey_block$|_bulb$/;
const RE_COLOR = new RegExp(`^(${COLORS})_|^(terracotta|glass|glass_pane|tinted_glass)$`);
const RE_WOOD = new RegExp(`^(stripped_)?(${WOODS})_|_planks$|^bookshelf$|^chiseled_bookshelf$|^crafting_table$|^ladder$|^barrel$|^composter$|^lectern$|^loom$|^cartography_table$|^fletching_table$|^smithing_table$|^note_block$|^chest$|^trapped_chest$`);
const RE_METAL = /copper|^iron_|_iron|^gold_block|^raw_|netherite|^anvil$|chipped_anvil|damaged_anvil|^chain$|iron_chain|^lantern$|^soul_lantern$|^cauldron|^bell$|^heavy_core$|_bars$|^emerald_block$|^diamond_block$|^lapis_block$|^amethyst_block$|^coal_block$/;
const RE_NATURE =
  /dirt|grass|sand$|^sand|gravel|leaves|sapling|_log$|flower|tulip|orchid|allium|azure|daisy|poppy|dandelion|lily|rose|peony|lilac|mushroom|coral|kelp|seagrass|vine|moss|snow|ice$|^ice|_ore$|clay|mud$|nylium|netherrack|soul_s|podzol|mycelium|farmland|cactus|bamboo$|sugar_cane|pumpkin|melon|hay_block|fern|bush|azalea|dripleaf|spore|roots|propagule|sea_pickle|sponge|glow_lichen|sculk|magma|^water$|^lava$|wheat|carrots|potatoes|beetroots|cocoa|nether_wart|fungus|sprouts|petals|wildflowers|leaf_litter|cobweb|honeycomb_block|bee_nest|egg$|frogspawn|dripstone|amethyst_cluster|amethyst_bud|budding|powder_snow|^bone_block$|cactus_flower|eyeblossom|creaking_heart|firefly|resin_clump|^torchflower|pitcher|^dead_bush$|^short_grass$|^tall_grass$|chorus|^obsidian$|crying_obsidian|glowstone|shroomlight|^stem$|hyphae|_stem$|wart_block|^tuff$|^calcite$/;
const RE_STONE =
  /stone|deepslate|granite|diorite|andesite|tuff|basalt|bricks|brick_|quartz|prismarine|purpur|calcite|obsidian|end_stone|terracotta$|^smooth_|^polished_|^chiseled_|^cut_|^cracked_|^mossy_|bedrock|^mud_|^packed_mud|resin_brick|concrete/;

function categoryOf(name: string): Category {
  if (RE_REDSTONE.test(name)) return 'redstone';
  if (RE_COLOR.test(name)) return 'color';
  if (RE_WOOD.test(name)) return 'wood';
  if (RE_METAL.test(name)) return 'metal';
  if (RE_STONE.test(name) && !/_ore$/.test(name)) return 'stone';
  if (RE_NATURE.test(name)) return 'nature';
  return 'decor';
}

// The palette keeps what belongs together side by side: a material's block, then its stairs,
// slab and wall; a kind of coloured block in the order of the colours.
const CATEGORY_ORDER: Category[] = ['stone', 'wood', 'color', 'nature', 'metal', 'decor', 'redstone'];
const COLOR_LIST = COLORS.split('|');
const WOOD_LIST = WOODS.split('|');
const SHAPES = ['stairs', 'slab', 'wall', 'fence_gate', 'fence', 'door', 'trapdoor', 'pressure_plate', 'button', 'hanging_sign', 'sign', 'shelf'];
const WOOD_PARTS = ['log', 'wood', 'stem', 'hyphae', 'block', 'planks', 'mosaic', 'leaves', 'sapling', 'propagule', 'roots', 'fungus'];
const FIRST_FAMILIES = [
  'stone', 'cobblestone', 'mossy_cobblestone', 'smooth_stone', 'stone_brick', 'mossy_stone_brick', 'cracked_stone_brick', 'chiseled_stone_brick',
  'granite', 'polished_granite', 'diorite', 'polished_diorite', 'andesite', 'polished_andesite',
  'cobbled_deepslate', 'deepslate', 'polished_deepslate', 'deepslate_brick', 'deepslate_tile', 'tuff', 'polished_tuff', 'tuff_brick',
  'brick', 'mud_brick', 'sandstone', 'smooth_sandstone', 'cut_sandstone', 'red_sandstone', 'quartz', 'smooth_quartz', 'quartz_brick',
  'wool', 'carpet', 'terracotta', 'glazed_terracotta', 'concrete', 'concrete_powder', 'stained_glass', 'stained_glass_pane',
  'grass', 'dirt', 'coarse_dirt', 'podzol', 'sand', 'gravel',
];
const COLOR_PREFIX = new RegExp(`^(${COLORS})_(.+)$`);
const WOOD_NAME = new RegExp(`^(stripped_)?(${WOODS})_(.+)$`);

/** The group a block is listed with, and its place inside that group. */
function familyOf(name: string, category: Category): [string, number] {
  if (category === 'color') {
    const m = COLOR_PREFIX.exec(name);
    if (m) return [m[2], COLOR_LIST.indexOf(m[1])];
    return [name === 'terracotta' ? 'terracotta' : name === 'glass' ? 'stained_glass' : name === 'glass_pane' ? 'stained_glass_pane' : name, -1];
  }
  if (category === 'wood') {
    const m = WOOD_NAME.exec(name);
    if (m) {
      const part = WOOD_PARTS.indexOf(m[3]);
      const shape = SHAPES.indexOf(m[3]);
      const rank = part >= 0 ? part * 2 + (m[1] ? 1 : 0) : shape >= 0 ? 40 + shape : 80;
      return [`wood:${String(WOOD_LIST.indexOf(m[2])).padStart(2, '0')}`, rank];
    }
    return ['wood:zz', 0];
  }
  for (let i = 0; i < SHAPES.length; i++) {
    if (name.endsWith(`_${SHAPES[i]}`)) return [name.slice(0, -SHAPES[i].length - 1).replace(/bricks$/, 'brick').replace(/tiles$/, 'tile'), i + 1];
  }
  return [name.replace(/_block$/, '').replace(/bricks$/, 'brick').replace(/tiles$/, 'tile'), 0];
}

function buildPalette(): PaletteBlock[] {
  const rows = [...blockDefs.keys()]
    .filter((name) => !HIDDEN.test(name))
    .map((name) => {
      const category = categoryOf(name);
      const [family, rank] = familyOf(name, category);
      const first = FIRST_FAMILIES.indexOf(family);
      return { block: { name, label: displayName(name), category, search: name.replace(/_/g, ' ') }, family, rank, first: first < 0 ? FIRST_FAMILIES.length : first };
    });
  rows.sort(
    (a, b) =>
      CATEGORY_ORDER.indexOf(a.block.category) - CATEGORY_ORDER.indexOf(b.block.category) ||
      a.first - b.first ||
      a.family.localeCompare(b.family) ||
      a.rank - b.rank ||
      a.block.name.localeCompare(b.block.name),
  );
  return rows.map((r) => r.block);
}

export const PALETTE: PaletteBlock[] = buildPalette();

/** Blocks matching every word of the query, best matches first. */
export function searchBlocks(query: string, category: Category): PaletteBlock[] {
  const words = query.toLowerCase().replace(/_/g, ' ').split(/\s+/).filter(Boolean);
  const pool = category === 'all' ? PALETTE : PALETTE.filter((b) => b.category === category);
  if (words.length === 0) return pool;
  const scored: { b: PaletteBlock; score: number }[] = [];
  for (const b of pool) {
    let score = 0;
    let ok = true;
    for (const w of words) {
      const at = b.search.indexOf(w);
      if (at < 0) {
        ok = false;
        break;
      }
      // Matches at the start of the name, or at the start of a word, rank first.
      score += at === 0 ? 0 : b.search[at - 1] === ' ' ? 1 : 3;
    }
    if (ok) scored.push({ b, score: score * 100 + b.search.length });
  }
  scored.sort((x, y) => x.score - y.score);
  return scored.map((s) => s.b);
}
