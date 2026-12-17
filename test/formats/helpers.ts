// Shared pieces of the format tests: builds to write, and plain views of what was written.

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AIR, blockDefs, stateId, stateOf, type TargetVersion } from '../../src/core/blocks';
import { nbt, type NbtCompound, type NbtTag } from '../../src/core/nbt';
import { Volume, type Schematic } from '../../src/core/volume';

/** A target where the game writes block states as `id` + `properties`. */
export const NEW_KEYS: TargetVersion = { id: '26.4', dataVersion: 5136 };
/** A target where the game writes block states as `Name` + `Properties`. */
export const OLD_KEYS: TargetVersion = { id: '1.21.4', dataVersion: 4189 };

export const NOW = 1_700_000_000_000;

/** Reference material that is not part of the repository; tests that need it skip when it is absent. */
export const REFERENCE_DIR = process.env.BLOCKWRIGHT_REFERENCE_DIR ?? '/tmp/ref';

export function fixture(name: string): Uint8Array {
  return new Uint8Array(readFileSync(fileURLToPath(new URL(`./fixtures/${name}`, import.meta.url))));
}

export function random(seed: number): () => number {
  let s = seed >>> 0;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 0x100000000;
}

const NOT_A_BLOCK = new Set(['air', 'cave_air', 'void_air', 'structure_void']);
const BLOCK_NAMES = [...blockDefs.keys()].filter((name) => !NOT_A_BLOCK.has(name)).sort();

/** `count` different block states with random property values. */
export function states(count: number, seed = 1): number[] {
  const rand = random(seed);
  const out = new Set<number>();
  while (out.size < count) {
    const def = blockDefs.get(BLOCK_NAMES[Math.floor(rand() * BLOCK_NAMES.length)])!;
    const props: Record<string, string> = {};
    for (const [key, values] of Object.entries(def.props)) props[key] = values[Math.floor(rand() * values.length)];
    out.add(stateId(def.name, props));
  }
  return [...out];
}

/**
 * A volume filled at random from a palette, with some air. The two opposite corners always
 * hold a block, so the box around the blocks is the whole volume, and every palette entry is
 * used when there is room for it.
 */
export function volumeOf(sx: number, sy: number, sz: number, palette: number[], seed = 1, air = 0.2): Volume {
  const rand = random(seed);
  const volume = new Volume(sx, sy, sz);
  for (let i = 0; i < volume.data.length; i++) {
    if (i < palette.length) volume.data[i] = palette[i];
    else if (rand() >= air) volume.data[i] = palette[Math.floor(rand() * palette.length)];
  }
  volume.data[volume.data.length - 1] = palette[0];
  return volume;
}

export function schematicOf(volume: Volume, more: Partial<Schematic> = {}): Schematic {
  return { name: 'Test build', author: 'Tester', description: 'A build for the tests', volume, ...more };
}

/** Every block of a volume by position, as "x,y,z" → "name[key=value,...]" with sorted keys. */
export function blocksOf(volume: Volume): Record<string, string> {
  const out: Record<string, string> = {};
  let i = 0;
  for (let y = 0; y < volume.sy; y++) {
    for (let z = 0; z < volume.sz; z++) {
      for (let x = 0; x < volume.sx; x++, i++) {
        if (volume.data[i] === AIR) continue;
        const state = stateOf(volume.data[i]);
        const keys = Object.keys(state.props).sort();
        out[`${x},${y},${z}`] = state.name + (keys.length ? `[${keys.map((k) => `${k}=${state.props[k]}`).join(',')}]` : '');
      }
    }
  }
  return out;
}

/** Block entity data the way the volume keeps it: the type under `id`, no position. */
export function chestData(): NbtCompound {
  return nbt.compound({
    id: nbt.string('minecraft:chest'),
    Items: nbt.list('compound', [
      nbt.compound({ Slot: nbt.byte(0), id: nbt.string('minecraft:diamond'), count: nbt.int(3) }),
    ]),
  });
}

export type Plain = number | bigint | string | Plain[] | { [key: string]: Plain };

/** NBT as plain values, for assertions: compounds as objects, lists and arrays as arrays. */
export function plain(tag: NbtTag): Plain {
  switch (tag.type) {
    case 'compound':
      return Object.fromEntries([...tag.value].map(([key, value]) => [key, plain(value)]));
    case 'list':
      return tag.value.map(plain);
    case 'byteArray':
    case 'intArray':
      return Array.from(tag.value);
    case 'longArray':
      return Array.from(tag.value);
    default:
      return tag.value;
  }
}

/** The types of a compound's entries, to check that a file uses the tag types its format asks for. */
export function typesOf(tag: NbtCompound): Record<string, string> {
  return Object.fromEntries([...tag.value].map(([key, value]) => [key, value.type]));
}
