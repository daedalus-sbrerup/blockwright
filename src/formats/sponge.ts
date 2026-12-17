// Sponge schematics (.schem), the format of WorldEdit: gzip-compressed NBT.
//
// Versions 1 and 2 keep everything in the root compound (named "Schematic"): `Palette`,
// `BlockData` and the block entities (`TileEntities` in 1, `BlockEntities` in 2). Version 3
// has an unnamed root with one `Schematic` compound, and inside it a `Blocks` compound with
// `Palette`, `Data` and `BlockEntities`.
//
// The palette maps a state written as text ("minecraft:oak_stairs[facing=north,half=top]") to
// an index. The block data is one varint per cell in the order y, z, x. Width, height and
// length are shorts read as unsigned, so a side can be up to 65535 blocks.

import { AIR, parseState, stateOf } from '../core/blocks';
import {
  get,
  getCompound,
  getCompoundList,
  getList,
  getNumber,
  getString,
  getVec3,
  nbt,
  readNbt,
  writeNbtGzip,
  type NbtCompound,
  type NbtTag,
} from '../core/nbt';
import type { Schematic } from '../core/volume';
import {
  blockEntitiesOf,
  cellCount,
  FormatError,
  getInt,
  isCell,
  newVolume,
  noteEntities,
  noteInvalidBlocks,
  paletteOf,
  recompose,
  type ExportOptions,
} from './common';

const MAX_SIDE = 0xffff;

export function readSponge(bytes: Uint8Array): Schematic {
  return spongeFromNbt(readNbt(bytes).root);
}

export function spongeFromNbt(root: NbtCompound): Schematic {
  const schem = getCompound(root, 'Schematic') ?? root;
  const blocksTag = getCompound(schem, 'Blocks');
  const version = getInt(schem, 'Version') ?? (blocksTag ? 3 : 2);
  if (version > 3) {
    throw new FormatError(`This is a Sponge schematic of version ${version}; the editor reads versions 1 to 3`);
  }
  const v3 = version === 3;
  const paletteTag = getCompound(v3 ? blocksTag : schem, 'Palette');
  const dataTag = v3 ? get(blocksTag, 'Data') : get(schem, 'BlockData');
  const blockEntityTags = v3
    ? getCompoundList(blocksTag, 'BlockEntities')
    : getCompoundList(schem, schem.value.has('BlockEntities') ? 'BlockEntities' : 'TileEntities');

  const sx = getNumber(schem, 'Width') & MAX_SIDE;
  const sy = getNumber(schem, 'Height') & MAX_SIDE;
  const sz = getNumber(schem, 'Length') & MAX_SIDE;
  const cells = cellCount(sx, sy, sz);
  const warnings: string[] = [];
  let invalid = 0;

  // Checked before allocating: every cell takes at least one byte of block data.
  const data =
    dataTag?.type === 'byteArray'
      ? new Uint8Array(dataTag.value.buffer, dataTag.value.byteOffset, dataTag.value.length)
      : undefined;
  if (data && data.length < cells) {
    throw new FormatError('This schematic is damaged: it has less block data than its size needs');
  }
  const volume = newVolume(sx, sy, sz);

  if (data && paletteTag) {
    const names = new Map<number, string>();
    for (const [text, index] of paletteTag.value) {
      if (index.type === 'int' || index.type === 'short' || index.type === 'byte') names.set(index.value, text);
    }
    // Palette index → state id, interned when a cell first uses the entry; -1 for an index the palette lacks.
    const ids = new Map<number, number>();
    let pos = 0;
    for (let i = 0; i < cells; i++) {
      let index = 0;
      for (let shift = 0; ; shift += 7) {
        if (pos >= data.length || shift > 28) {
          throw new FormatError('This schematic is damaged: its block data cannot be decoded');
        }
        const byte = data[pos++];
        index |= (byte & 0x7f) << shift;
        if (byte < 0x80) break;
      }
      index >>>= 0;
      let id = ids.get(index);
      if (id === undefined) {
        const text = names.get(index);
        id = text === undefined ? -1 : parseState(text);
        ids.set(index, id);
      }
      if (id < 0) invalid++;
      else volume.data[i] = id;
    }
  }

  for (const tag of blockEntityTags) {
    const position = getVec3(tag, 'Pos');
    if (!position) continue;
    const [x, y, z] = position;
    if (!isCell(volume, x, y, z)) continue;
    const cell = volume.index(x, y, z);
    if (volume.data[cell] === AIR) continue;
    // Stored the way the game keeps a block entity: its type under `id`, no position.
    const id = getString(tag, 'Id');
    const add = { id: id ? nbt.string(id) : undefined };
    volume.blockEntities.set(
      cell,
      v3
        ? recompose(getCompound(tag, 'Data'), ['x', 'y', 'z'], add)
        : recompose(tag, ['Pos', 'Id', 'ContentVersion', 'x', 'y', 'z'], add),
    );
  }

  noteInvalidBlocks(warnings, invalid);
  noteEntities(warnings, getList(schem, 'Entities').length);

  const meta = getCompound(schem, 'Metadata');
  const date = getNumber(meta, 'Date');
  return {
    name: getString(meta, 'Name'),
    author: getString(meta, 'Author'),
    description: '',
    volume,
    dataVersion: getInt(schem, 'DataVersion'),
    origin: getVec3(schem, 'Offset'),
    createdAt: date > 0 ? date : undefined,
    warnings,
  };
}

export function writeSponge(schematic: Schematic, options: ExportOptions): Uint8Array {
  const { volume } = schematic;
  const { sx, sy, sz, data } = volume;
  const { states, indexOf } = paletteOf(volume);
  if (sx > MAX_SIDE || sy > MAX_SIDE || sz > MAX_SIDE) {
    throw new FormatError('A Sponge schematic can be at most 65535 blocks long on each side');
  }
  const v3 = (options.spongeVersion ?? 3) === 3;

  const palette = nbt.compound();
  states.forEach((id, index) => palette.value.set(stateOf(id).key, nbt.int(index)));

  const bytesPerCell = states.length <= 0x80 ? 1 : states.length <= 0x4000 ? 2 : 3;
  const blockData = new Uint8Array(data.length * bytesPerCell);
  let length = 0;
  for (let i = 0; i < data.length; i++) {
    let index = indexOf[data[i]];
    while (index >= 0x80) {
      blockData[length++] = (index & 0x7f) | 0x80;
      index >>>= 7;
    }
    blockData[length++] = index;
  }

  const blockEntities = blockEntitiesOf(volume).map((be) => {
    const position: Record<string, NbtTag> = {
      Pos: nbt.intArray([be.x, be.y, be.z]),
      Id: nbt.string(getString(be.data, 'id') || stateOf(be.state).name),
    };
    // Version 3 keeps the block entity's own data apart in `Data`; version 2 has it beside `Pos` and `Id`.
    return v3
      ? nbt.compound({ ...position, Data: recompose(be.data, ['id', 'x', 'y', 'z']) })
      : recompose(be.data, ['id', 'x', 'y', 'z', 'Pos', 'Id'], position);
  });

  const blocks = {
    Palette: palette,
    [v3 ? 'Data' : 'BlockData']: nbt.byteArray(blockData.subarray(0, length)),
    BlockEntities: nbt.list('compound', blockEntities),
  };
  const body = nbt.compound({
    Version: nbt.int(v3 ? 3 : 2),
    DataVersion: nbt.int(options.target.dataVersion),
    Metadata: nbt.compound({
      Name: schematic.name ? nbt.string(schematic.name) : undefined,
      Author: schematic.author ? nbt.string(schematic.author) : undefined,
      Date: nbt.long(Math.round(schematic.createdAt ?? options.now ?? Date.now())),
      // WorldEdit puts these in every version 2 file it writes (where the lowest corner is
      // relative to the point of pasting), and some readers expect them to be there.
      ...(v3 ? {} : { WEOffsetX: nbt.int(0), WEOffsetY: nbt.int(0), WEOffsetZ: nbt.int(0) }),
    }),
    // A short holds up to 32767; larger sides wrap around and are read back as unsigned.
    Width: nbt.short((sx << 16) >> 16),
    Height: nbt.short((sy << 16) >> 16),
    Length: nbt.short((sz << 16) >> 16),
    // Where the lowest corner goes relative to the point the build is pasted at.
    Offset: nbt.intArray([0, 0, 0]),
    ...(v3 ? { Blocks: nbt.compound(blocks) } : { PaletteMax: nbt.int(states.length), ...blocks }),
  });
  return v3 ? writeNbtGzip(nbt.compound({ Schematic: body })) : writeNbtGzip(body, 'Schematic');
}
