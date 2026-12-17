// Litematica schematics (.litematic): gzip-compressed NBT with one or more named regions.
//
// A region has a position and a size; the size may be negative on an axis, and then the region
// extends from its position towards lower coordinates. Its blocks are palette indices packed
// tightly (bits.ts) in the order y, z, x counted from the region's lowest corner, and the
// positions of its tile entities are counted from that corner too.

import { AIR } from '../core/blocks';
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
} from '../core/nbt';
import type { Schematic } from '../core/volume';
import { bitsFor, packTight, tightLength, tightReader } from './bits';
import {
  blockEntitiesOf,
  cellCount,
  FormatError,
  getInt,
  newVolume,
  noteEntities,
  noteInvalidBlocks,
  paletteOf,
  paletteReader,
  recompose,
  writeStateTag,
  type ExportOptions,
} from './common';
import { encodePngFromArgb } from './png';

type Vec3 = [number, number, number];

/** Data version of Minecraft 1.20.5, the first one Litematica saves as schematic version 7. */
const VERSION_7_FROM = 3837;

/** Data version of Minecraft 1.13 (17w47a), where blocks got the names they have today. */
const FLATTENING = 1451;

interface Region {
  name: string;
  tag: NbtCompound;
  /** Lowest corner, in the schematic's own coordinates. */
  min: Vec3;
  size: Vec3;
  bits: number;
  blockStates: BigInt64Array;
}

function xyz(x: number, y: number, z: number): NbtCompound {
  return nbt.compound({ x: nbt.int(x), y: nbt.int(y), z: nbt.int(z) });
}

/** The preview picture Litematica keeps as a square of 0xAARRGGBB ints. */
function readPreview(meta: NbtCompound | undefined): Uint8Array | undefined {
  const pixels = get(meta, 'PreviewImageData');
  if (pixels?.type !== 'intArray') return undefined;
  const side = Math.round(Math.sqrt(pixels.value.length));
  if (side < 1 || side > 1024 || side * side !== pixels.value.length) return undefined;
  return encodePngFromArgb(side, side, pixels.value);
}

export function readLitematic(bytes: Uint8Array): Schematic {
  return litematicFromNbt(readNbt(bytes).root);
}

export function litematicFromNbt(root: NbtCompound): Schematic {
  const regionsTag = getCompound(root, 'Regions');
  if (!regionsTag) throw new FormatError('This is not a Litematica schematic: it has no regions');
  const warnings: string[] = [];

  // First every region's box and whether its data fits that box; nothing is allocated before
  // the sizes are known to be sound.
  const regions: Region[] = [];
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const [name, tag] of regionsTag.value) {
    if (tag.type !== 'compound') continue;
    const position = getVec3(tag, 'Position');
    const signedSize = getVec3(tag, 'Size');
    const blockStates = get(tag, 'BlockStates');
    if (!position || !signedSize || blockStates?.type !== 'longArray') continue;
    const size: Vec3 = [Math.abs(signedSize[0]), Math.abs(signedSize[1]), Math.abs(signedSize[2])];
    const cells = cellCount(size[0], size[1], size[2]);
    if (cells === 0) continue;
    const bits = bitsFor(getList(tag, 'BlockStatePalette').length, 2);
    if (blockStates.value.length < tightLength(cells, bits)) {
      throw new FormatError(`This schematic is damaged: region "${name}" has less block data than its size needs`);
    }
    const regionMin = position.map((p, axis) => (signedSize[axis] < 0 ? p + signedSize[axis] + 1 : p)) as Vec3;
    for (let axis = 0; axis < 3; axis++) {
      min[axis] = Math.min(min[axis], regionMin[axis]);
      max[axis] = Math.max(max[axis], regionMin[axis] + size[axis] - 1);
    }
    regions.push({ name, tag, min: regionMin, size, bits, blockStates: blockStates.value });
  }

  const size: Vec3 = regions.length === 0 ? [0, 0, 0] : [max[0] - min[0] + 1, max[1] - min[1] + 1, max[2] - min[2] + 1];
  const volume = newVolume(size[0], size[1], size[2]);
  let entities = 0;
  let invalid = 0;

  regions.forEach((region, regionIndex) => {
    const [rx, ry, rz] = region.size;
    const ox = region.min[0] - min[0];
    const oy = region.min[1] - min[1];
    const oz = region.min[2] - min[2];
    const idOf = paletteReader(getList(region.tag, 'BlockStatePalette'));
    const at = tightReader(region.blockStates, region.bits);
    let i = 0;
    for (let y = 0; y < ry; y++) {
      for (let z = 0; z < rz; z++) {
        let cell = volume.index(ox, oy + y, oz + z);
        for (let x = 0; x < rx; x++, i++, cell++) {
          const id = idOf(at(i));
          if (id < 0) invalid++;
          if (id <= AIR) continue;
          // Where regions overlap, the later one wins, but its air does not erase anything.
          volume.data[cell] = id;
          if (regionIndex > 0) volume.blockEntities.delete(cell);
        }
      }
    }
    for (const tile of getCompoundList(region.tag, 'TileEntities')) {
      const x = getInt(tile, 'x');
      const y = getInt(tile, 'y');
      const z = getInt(tile, 'z');
      if (x === undefined || y === undefined || z === undefined) continue;
      if (x < 0 || y < 0 || z < 0 || x >= rx || y >= ry || z >= rz) continue;
      if (idOf(at((y * rz + z) * rx + x)) <= AIR) continue;
      volume.blockEntities.set(volume.index(ox + x, oy + y, oz + z), recompose(tile, ['x', 'y', 'z']));
    }
    entities += getList(region.tag, 'Entities').length;
  });

  noteInvalidBlocks(warnings, invalid);
  noteEntities(warnings, entities);
  const dataVersion = getInt(root, 'MinecraftDataVersion');
  if (dataVersion !== undefined && dataVersion > 0 && dataVersion < FLATTENING) {
    warnings.push('This schematic was saved by a Minecraft version before 1.13; its blocks may not be recognised');
  }

  const meta = getCompound(root, 'Metadata');
  const created = getNumber(meta, 'TimeCreated');
  const modified = getNumber(meta, 'TimeModified');
  return {
    name: getString(meta, 'Name'),
    author: getString(meta, 'Author'),
    description: getString(meta, 'Description'),
    volume,
    dataVersion,
    origin: regions.length === 0 ? undefined : min,
    thumbnail: readPreview(meta),
    createdAt: created > 0 ? created : undefined,
    modifiedAt: modified > 0 ? modified : undefined,
    warnings,
  };
}

export function writeLitematic(schematic: Schematic, options: ExportOptions): Uint8Array {
  const { volume } = schematic;
  const { states, indexOf, blocks } = paletteOf(volume);
  const { sx, sy, sz } = volume;
  const now = options.now ?? Date.now();
  const name = schematic.name || 'Unnamed';
  const dataVersion = options.target.dataVersion;

  const tileEntities = blockEntitiesOf(volume).map((be) =>
    recompose(be.data, ['x', 'y', 'z'], { x: nbt.int(be.x), y: nbt.int(be.y), z: nbt.int(be.z) }),
  );

  const region = nbt.compound({
    Position: xyz(0, 0, 0),
    Size: xyz(sx, sy, sz),
    // Litematica writes `Name` + `Properties` here on every game version, also the ones where
    // the game itself moved to `id` + `properties`. Entry 0 has to be air.
    BlockStatePalette: nbt.list('compound', states.map((id) => writeStateTag(id, 'Name'))),
    BlockStates: nbt.longArray(packTight(volume.data, bitsFor(states.length, 2), indexOf)),
    TileEntities: nbt.list('compound', tileEntities),
    Entities: nbt.list('compound', []),
    PendingBlockTicks: nbt.list('compound', []),
    PendingFluidTicks: nbt.list('compound', []),
  });

  const root = nbt.compound({
    MinecraftDataVersion: nbt.int(dataVersion),
    Version: nbt.int(dataVersion >= VERSION_7_FROM ? 7 : 6),
    SubVersion: nbt.int(1),
    Metadata: nbt.compound({
      Name: nbt.string(name),
      Author: nbt.string(schematic.author),
      Description: nbt.string(schematic.description),
      RegionCount: nbt.int(1),
      TotalBlocks: nbt.int(blocks),
      TotalVolume: nbt.int(sx * sy * sz),
      TimeCreated: nbt.long(Math.round(schematic.createdAt ?? now)),
      TimeModified: nbt.long(Math.round(now)),
      EnclosingSize: xyz(sx, sy, sz),
    }),
    Regions: nbt.compound({ [name]: region }),
  });
  return writeNbtGzip(root);
}
