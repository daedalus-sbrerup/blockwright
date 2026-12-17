// Vanilla structure files (.nbt), as saved by structure blocks: gzip-compressed NBT.
//
// `size` is the box, `palette` the block states and `blocks` one entry per cell with its
// position, its palette index and, for a block entity, its data under `nbt` (with `id`, without
// a position). The game lists the air inside the box as blocks too. A file can have several
// palettes (`palettes`, a list of lists) that the game picks from at random; the first is used.

import { AIR } from '../core/blocks';
import {
  getCompound,
  getCompoundList,
  getList,
  getVec3,
  nbt,
  readNbt,
  writeNbtGzip,
  type NbtCompound,
  type NbtInt,
  type NbtTag,
} from '../core/nbt';
import type { Schematic } from '../core/volume';
import {
  blockEntitiesOf,
  FormatError,
  getInt,
  isCell,
  newVolume,
  noteEntities,
  noteInvalidBlocks,
  paletteOf,
  paletteReader,
  recompose,
  stateKeysFor,
  writeStateTag,
  type ExportOptions,
} from './common';

export function readStructure(bytes: Uint8Array): Schematic {
  return structureFromNbt(readNbt(bytes).root);
}

export function structureFromNbt(root: NbtCompound): Schematic {
  const size = getVec3(root, 'size');
  if (!size) throw new FormatError('This is not a structure file: it does not give a size');
  const [sx, sy, sz] = size;
  const volume = newVolume(sx, sy, sz);

  let palette: NbtTag[] = getList(root, 'palette');
  if (!root.value.has('palette')) {
    const first = getList(root, 'palettes')[0];
    palette = first?.type === 'list' ? first.value : [];
  }
  const idOf = paletteReader(palette);

  const warnings: string[] = [];
  let invalid = 0;
  for (const block of getCompoundList(root, 'blocks')) {
    const position = getVec3(block, 'pos');
    const index = getInt(block, 'state');
    const id = index === undefined || index < 0 ? -1 : idOf(index);
    if (!position || id < 0) {
      invalid++;
      continue;
    }
    const [x, y, z] = position;
    if (!isCell(volume, x, y, z)) {
      invalid++;
      continue;
    }
    if (id === AIR) continue;
    const cell = volume.index(x, y, z);
    volume.data[cell] = id;
    const data = getCompound(block, 'nbt');
    if (data) volume.blockEntities.set(cell, recompose(data, ['x', 'y', 'z']));
  }
  noteInvalidBlocks(warnings, invalid);
  noteEntities(warnings, getList(root, 'entities').length);

  return {
    name: '',
    author: '',
    description: '',
    volume,
    dataVersion: getInt(root, 'DataVersion'),
    warnings,
  };
}

export function writeStructure(schematic: Schematic, options: ExportOptions): Uint8Array {
  const { volume } = schematic;
  const { sx, sy, sz, data } = volume;
  const { states, indexOf } = paletteOf(volume);
  const keys = stateKeysFor(options.target);

  const blockEntities = new Map<number, NbtCompound>();
  for (const be of blockEntitiesOf(volume)) {
    blockEntities.set(volume.index(be.x, be.y, be.z), recompose(be.data, ['x', 'y', 'z']));
  }

  // A structure has one compound per block, so the int tags are shared to keep a large build
  // from taking several objects more per block than it has to.
  const intTags: NbtInt[] = [];
  const int = (n: number): NbtInt => (intTags[n] ??= nbt.int(n));
  const ints = (x: number, y: number, z: number) => nbt.list('int', [int(x), int(y), int(z)]);

  // Only the cells with a block are listed, and air is left out of the palette: the game then
  // leaves what is at the other positions alone when it places the structure.
  const blocks: NbtCompound[] = [];
  let cell = 0;
  for (let y = 0; y < sy; y++) {
    for (let z = 0; z < sz; z++) {
      for (let x = 0; x < sx; x++, cell++) {
        const index = indexOf[data[cell]];
        if (index === 0) continue;
        blocks.push(nbt.compound({ pos: ints(x, y, z), state: int(index - 1), nbt: blockEntities.get(cell) }));
      }
    }
  }

  return writeNbtGzip(
    nbt.compound({
      DataVersion: nbt.int(options.target.dataVersion),
      size: ints(sx, sy, sz),
      palette: nbt.list('compound', states.slice(1).map((id) => writeStateTag(id, keys))),
      blocks: nbt.list('compound', blocks),
      entities: nbt.list('compound', []),
    }),
  );
}
