// What the format readers and writers share: limits, palettes, block states as NBT and the
// positions of block entities.

import { AIR, stateCount, stateId, stateOf, type TargetVersion } from '../core/blocks';
import { getCompound, getString, nbt, type NbtCompound, type NbtTag } from '../core/nbt';
import { Volume } from '../core/volume';

export interface ExportOptions {
  /** The game version the file is written for. */
  target: TargetVersion;
  /** PNG bytes of a preview picture. Axiom blueprints carry one; a placeholder is written without it. */
  thumbnail?: Uint8Array;
  /** Version of the Sponge schematic format to write. Default 3. */
  spongeVersion?: 2 | 3;
  /** The time to stamp the file with, in milliseconds. Default: now. */
  now?: number;
}

/** An error whose message is meant to be shown to the user as it is. */
export class FormatError extends Error {
  override name = 'FormatError';
}

/** The largest build a reader allocates for. */
export const MAX_CELLS = 512_000_000;

/**
 * Data version of Minecraft 26.3. From there on the game writes a block state in NBT as
 * `id` + `properties`; before, as `Name` + `Properties`.
 */
export const RENAMED_STATE_KEYS = 5023;

export type StateKeys = 'Name' | 'id' | 'both';

/** The key style the game itself uses for block states at a data version. */
export function stateKeysFor(target: TargetVersion): 'Name' | 'id' {
  return target.dataVersion >= RENAMED_STATE_KEYS ? 'id' : 'Name';
}

// ---------------------------------------------------------------- sizes

/** The number of cells of a box, after checking that a volume of that size can be allocated. */
export function cellCount(sx: number, sy: number, sz: number): number {
  for (const n of [sx, sy, sz]) {
    if (!Number.isInteger(n) || n < 0) throw new FormatError('The file gives a size for the build that is not valid');
  }
  const count = sx * sy * sz;
  if (count > MAX_CELLS) {
    throw new FormatError(`The build is too large to open: ${sx} × ${sy} × ${sz} blocks is more than 512 million cells`);
  }
  return count;
}

export function newVolume(sx: number, sy: number, sz: number): Volume {
  cellCount(sx, sy, sz);
  try {
    return new Volume(sx, sy, sz);
  } catch {
    throw new FormatError(`There is not enough memory to open a build of ${sx} × ${sy} × ${sz} blocks`);
  }
}

/** Whether whole-number coordinates name a cell of the volume. */
export function isCell(volume: Volume, x: number, y: number, z: number): boolean {
  return (
    Number.isInteger(x) &&
    Number.isInteger(y) &&
    Number.isInteger(z) &&
    x >= 0 &&
    y >= 0 &&
    z >= 0 &&
    x < volume.sx &&
    y < volume.sy &&
    z < volume.sz
  );
}

/** An int-like tag as a whole number, or undefined when the key is missing or holds something else. */
export function getInt(tag: NbtCompound | undefined, key: string): number | undefined {
  const t = tag?.value.get(key);
  if (!t) return undefined;
  if (t.type === 'int' || t.type === 'short' || t.type === 'byte') return t.value;
  if (t.type === 'long') {
    const n = Number(t.value);
    return Number.isSafeInteger(n) ? n : undefined;
  }
  return undefined;
}

// ---------------------------------------------------------------- block states as NBT

/** The block name of a state compound in either key style ("" when it has none). */
export function stateName(tag: NbtCompound): string {
  return getString(tag, 'Name') || getString(tag, 'id');
}

/** The state id of a compound written as `Name` + `Properties` or as `id` + `properties`. */
export function readStateTag(tag: NbtCompound): number {
  const name = stateName(tag);
  if (!name) return AIR;
  const propsTag = getCompound(tag, 'Properties') ?? getCompound(tag, 'properties');
  if (!propsTag || propsTag.value.size === 0) return stateId(name);
  const props: Record<string, string> = {};
  for (const [key, value] of propsTag.value) {
    if (value.type === 'string') props[key] = value.value;
  }
  return stateId(name, props);
}

export function stateTag(name: string, props: Readonly<Record<string, string>>, keys: StateKeys): NbtCompound {
  const names = Object.keys(props);
  const propsTag =
    names.length === 0 ? undefined : nbt.compound(Object.fromEntries(names.map((k) => [k, nbt.string(props[k])])));
  const nameTag = nbt.string(name);
  if (keys === 'id') return nbt.compound({ id: nameTag, properties: propsTag });
  if (keys === 'Name') return nbt.compound({ Name: nameTag, Properties: propsTag });
  return nbt.compound({ id: nameTag, properties: propsTag, Name: nameTag, Properties: propsTag });
}

export function writeStateTag(id: number, keys: StateKeys): NbtCompound {
  const state = stateOf(id);
  return stateTag(state.name, state.props, keys);
}

/**
 * Palette index → state id for a palette list. An entry is interned only when a cell uses it,
 * so entries a file lists but never uses do not fill the session's state table. An index
 * outside the palette gives -1.
 */
export function paletteReader(
  entries: NbtTag[],
  resolve: (tag: NbtCompound) => number = readStateTag,
): (index: number) => number {
  const ids = new Int32Array(entries.length).fill(-1);
  return (index) => {
    if (index >= entries.length) return -1;
    let id = ids[index];
    if (id < 0) {
      const entry = entries[index];
      id = ids[index] = entry.type === 'compound' ? resolve(entry) : AIR;
    }
    return id;
  };
}

/** Whether any cell holds a block. Stops at the first one, which matters for very large volumes. */
export function hasBlocks(volume: Volume): boolean {
  const data = volume.data;
  for (let i = 0; i < data.length; i++) if (data[i] !== AIR) return true;
  return false;
}

/** Number of cells that hold a block. Throws when there is none, since such a file is of no use. */
export function requireBlocks(volume: Volume): number {
  const known = stateCount();
  const data = volume.data;
  let blocks = 0;
  for (let i = 0; i < data.length; i++) if (data[i] !== AIR && data[i] < known) blocks++;
  if (blocks === 0) throw new FormatError('There are no blocks to export');
  return blocks;
}

export interface ExportPalette {
  /** State id per palette index; index 0 is air. */
  states: number[];
  /** Palette index per state id. */
  indexOf: Uint32Array;
  /** Number of cells that are not air. */
  blocks: number;
}

/** The palette to write a volume with: air first, then every state in order of first appearance. */
export function paletteOf(volume: Volume): ExportPalette {
  const known = stateCount();
  const data = volume.data;
  const indexOf = new Uint32Array(0x10000);
  const states = [AIR];
  let blocks = 0;
  for (let i = 0; i < data.length; i++) {
    const id = data[i];
    // An id the state table does not know cannot be named in a file; it is written as air.
    if (id === AIR || id >= known) continue;
    blocks++;
    if (indexOf[id] === 0) {
      indexOf[id] = states.length;
      states.push(id);
    }
  }
  if (blocks === 0) throw new FormatError('There are no blocks to export');
  return { states, indexOf, blocks };
}

// ---------------------------------------------------------------- block entities

/**
 * A shallow copy of a compound without some keys and with others put in front. Used to take
 * a block entity's position out when reading and to add it, in the format's own way, when writing.
 */
export function recompose(
  tag: NbtCompound | undefined,
  drop: readonly string[],
  add: Record<string, NbtTag | undefined> = {},
): NbtCompound {
  const out = nbt.compound(add);
  if (tag) {
    for (const [key, value] of tag.value) {
      if (!drop.includes(key) && !out.value.has(key)) out.value.set(key, value);
    }
  }
  return out;
}

export interface PlacedBlockEntity {
  x: number;
  y: number;
  z: number;
  /** State id of the block the data belongs to. */
  state: number;
  data: NbtCompound;
}

/** The block entities of a volume with their positions; data left behind on an air cell is skipped. */
export function blockEntitiesOf(volume: Volume): PlacedBlockEntity[] {
  const { sx, sz, data } = volume;
  const out: PlacedBlockEntity[] = [];
  for (const [cell, tag] of volume.blockEntities) {
    if (!Number.isInteger(cell) || cell < 0 || cell >= data.length || data[cell] === AIR) continue;
    out.push({
      x: cell % sx,
      y: Math.floor(cell / (sx * sz)),
      z: Math.floor(cell / sx) % sz,
      state: data[cell],
      data: tag,
    });
  }
  return out;
}

// ---------------------------------------------------------------- warnings

export function noteEntities(warnings: string[], count: number) {
  if (count === 1) warnings.push('1 entity was not imported');
  else if (count > 1) warnings.push(`${count} entities were not imported`);
}

export function noteInvalidBlocks(warnings: string[], count: number) {
  if (count === 1) warnings.push('1 block had damaged data and was left out');
  else if (count > 1) warnings.push(`${count} blocks had damaged data and were left out`);
}
