// Axiom blueprints (.bp).
//
// The file, with every integer big-endian:
//   4 bytes      magic 0A E5 BB 36
//   int + bytes  header: NBT, not compressed
//   int + bytes  thumbnail: a PNG picture
//   int + bytes  block data: NBT, gzip-compressed
//
// The block data is a list of 16³ sections at section coordinates that may be negative. A
// section is packed like a vanilla chunk section (aligned, at least 4 bits, see bits.ts) in the
// order y, z, x. A cell without a block holds minecraft:structure_void, not air. Blueprints
// saved by Axiom are centred on the origin in x and z and start at y = 0.

import { AIR, stateCount } from '../core/blocks';
import {
  get,
  getCompound,
  getCompoundList,
  getList,
  getString,
  nbt,
  readNbt,
  writeNbt,
  writeNbtGzip,
  type NbtCompound,
} from '../core/nbt';
import type { Schematic } from '../core/volume';
import { alignedLength, alignedReader, bitsFor, packAligned } from './bits';
import {
  blockEntitiesOf,
  FormatError,
  getInt,
  isCell,
  MAX_CELLS,
  newVolume,
  noteEntities,
  noteInvalidBlocks,
  paletteReader,
  readStateTag,
  recompose,
  RENAMED_STATE_KEYS,
  requireBlocks,
  stateName,
  stateTag,
  writeStateTag,
  type ExportOptions,
  type StateKeys,
} from './common';
import { isPng, placeholderPng } from './png';

const MAGIC = [0x0a, 0xe5, 0xbb, 0x36];
const SECTION_CELLS = 4096;
const EMPTY_CELL = 'minecraft:structure_void';

export function isBlueprint(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && MAGIC.every((b, i) => bytes[i] === b);
}

interface Section {
  x: number;
  y: number;
  z: number;
  idOf: (index: number) => number;
  /** Missing when every cell is palette entry 0. */
  at: ((cell: number) => number) | undefined;
}

/** A palette entry's state id, with the blueprint's marker for "no block here" read as air. */
function readCellState(tag: NbtCompound): number {
  const name = stateName(tag);
  return name === EMPTY_CELL || name === 'structure_void' ? AIR : readStateTag(tag);
}

function readSections(blockData: NbtCompound): Section[] {
  const sections: Section[] = [];
  for (const tag of getCompoundList(blockData, 'BlockRegion')) {
    const x = getInt(tag, 'X');
    const y = getInt(tag, 'Y');
    const z = getInt(tag, 'Z');
    const blockStates = getCompound(tag, 'BlockStates');
    const palette = getList(blockStates, 'palette');
    if (x === undefined || y === undefined || z === undefined || palette.length === 0) continue;
    const data = get(blockStates, 'data');
    let at: Section['at'];
    if (data?.type === 'longArray') {
      const bits = bitsFor(palette.length, 4);
      if (data.value.length < alignedLength(SECTION_CELLS, bits)) {
        throw new FormatError('This blueprint is damaged: a section has less block data than its palette needs');
      }
      at = alignedReader(data.value, bits);
    }
    sections.push({ x, y, z, idOf: paletteReader(palette, readCellState), at });
    // More sections than the largest build has room for: the file repeats itself or is mostly empty.
    if (sections.length > MAX_CELLS / SECTION_CELLS) {
      throw new FormatError('The blueprint is too large to open: it has more sections than the largest build can hold');
    }
  }
  return sections;
}

/** Fills `out` with the state ids of a section's cells. Returns how many palette indices were out of range. */
function decodeSection(section: Section, out: Uint16Array): number {
  if (!section.at) {
    out.fill(Math.max(AIR, section.idOf(0)));
    return 0;
  }
  let invalid = 0;
  for (let i = 0; i < SECTION_CELLS; i++) {
    const id = section.idOf(section.at(i));
    if (id < 0) invalid++;
    out[i] = id < 0 ? AIR : id;
  }
  return invalid;
}

export function readAxiom(bytes: Uint8Array): Schematic {
  if (!isBlueprint(bytes)) throw new FormatError('This is not an Axiom blueprint');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 4;
  const part = (what: string): Uint8Array => {
    const length = pos + 4 <= bytes.length ? view.getInt32(pos) : -1;
    if (length < 0 || pos + 4 + length > bytes.length) {
      throw new FormatError(`This blueprint is damaged: the file ends before its ${what} does`);
    }
    pos += 4 + length;
    return bytes.subarray(pos - length, pos);
  };
  const headerBytes = part('header');
  const thumbnail = part('thumbnail');
  const blockBytes = part('block data');

  const warnings: string[] = [];
  let header: NbtCompound | undefined;
  try {
    header = readNbt(headerBytes).root;
  } catch {
    // The header only names the blueprint; the blocks can be read without it.
    warnings.push('The name and author of this blueprint could not be read');
  }
  let blockData: NbtCompound;
  try {
    blockData = readNbt(blockBytes).root;
  } catch {
    throw new FormatError('This blueprint is damaged: its block data cannot be read');
  }

  // Sections are decoded twice, first for the box around every block and then to fill the
  // volume, so that nothing is allocated before the size is known to be sound.
  const sections = readSections(blockData);
  const cells = new Uint16Array(SECTION_CELLS);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  let invalid = 0;
  for (const section of sections) {
    invalid += decodeSection(section, cells);
    for (let i = 0; i < SECTION_CELLS; i++) {
      if (cells[i] === AIR) continue;
      const x = section.x * 16 + (i & 15);
      const y = section.y * 16 + (i >> 8);
      const z = section.z * 16 + ((i >> 4) & 15);
      if (x < min[0]) min[0] = x;
      if (x > max[0]) max[0] = x;
      if (y < min[1]) min[1] = y;
      if (y > max[1]) max[1] = y;
      if (z < min[2]) min[2] = z;
      if (z > max[2]) max[2] = z;
    }
  }
  const empty = min[0] === Infinity;
  const volume = empty ? newVolume(0, 0, 0) : newVolume(max[0] - min[0] + 1, max[1] - min[1] + 1, max[2] - min[2] + 1);
  if (!empty) {
    for (const section of sections) {
      decodeSection(section, cells);
      for (let i = 0; i < SECTION_CELLS; i++) {
        if (cells[i] === AIR) continue;
        const x = section.x * 16 + (i & 15) - min[0];
        const y = section.y * 16 + (i >> 8) - min[1];
        const z = section.z * 16 + ((i >> 4) & 15) - min[2];
        volume.data[volume.index(x, y, z)] = cells[i];
      }
    }
    for (const tag of getCompoundList(blockData, 'BlockEntities')) {
      // A position that is missing gives NaN, which is not a cell.
      const x = (getInt(tag, 'x') ?? NaN) - min[0];
      const y = (getInt(tag, 'y') ?? NaN) - min[1];
      const z = (getInt(tag, 'z') ?? NaN) - min[2];
      if (!isCell(volume, x, y, z)) continue;
      const cell = volume.index(x, y, z);
      if (volume.data[cell] !== AIR) volume.blockEntities.set(cell, recompose(tag, ['x', 'y', 'z']));
    }
  }
  noteInvalidBlocks(warnings, invalid);
  noteEntities(warnings, getList(blockData, 'Entities').length);

  return {
    name: getString(header, 'Name'),
    author: getString(header, 'Author'),
    description: '',
    volume,
    dataVersion: getInt(blockData, 'DataVersion'),
    origin: empty ? undefined : [min[0], min[1], min[2]],
    thumbnail: isPng(thumbnail) ? thumbnail.slice() : undefined,
    warnings,
  };
}

export function writeAxiom(schematic: Schematic, options: ExportOptions): Uint8Array {
  const { volume } = schematic;
  const blocks = requireBlocks(volume);
  const { sx, sy, sz, data } = volume;
  const known = stateCount();
  // From Minecraft 26.3 on, Axiom reads the game's new keys; the old ones are written as well
  // so that an Axiom for an older game can still open the file.
  const keys: StateKeys = options.target.dataVersion >= RENAMED_STATE_KEYS ? 'both' : 'Name';

  // One tag per state, shared by the palettes of all sections that use the state.
  const emptyTag = stateTag(EMPTY_CELL, {}, keys);
  const stateTags = new Map<number, NbtCompound>();
  const tagOf = (id: number): NbtCompound => {
    let tag = stateTags.get(id);
    if (!tag) stateTags.set(id, (tag = writeStateTag(id, keys)));
    return tag;
  };

  // Centred on the origin in x and z, standing on y = 0, like a blueprint Axiom saves.
  const offsetX = Math.floor(sx / 2);
  const offsetZ = Math.floor(sz / 2);
  const sections: NbtCompound[] = [];
  const cells = new Uint16Array(SECTION_CELLS);
  for (let cy = 0; cy <= (sy - 1) >> 4; cy++) {
    for (let cz = -offsetZ >> 4; cz <= (sz - 1 - offsetZ) >> 4; cz++) {
      for (let cx = -offsetX >> 4; cx <= (sx - 1 - offsetX) >> 4; cx++) {
        // Entry 0 of every section's palette is the marker for "no block here".
        const states: number[] = [];
        const indexOf = new Map<number, number>();
        cells.fill(0);
        for (let ly = 0; ly < 16; ly++) {
          const vy = cy * 16 + ly;
          if (vy >= sy) break;
          for (let lz = 0; lz < 16; lz++) {
            const vz = cz * 16 + lz + offsetZ;
            if (vz < 0 || vz >= sz) continue;
            for (let lx = 0; lx < 16; lx++) {
              const vx = cx * 16 + lx + offsetX;
              if (vx < 0 || vx >= sx) continue;
              const id = data[(vy * sz + vz) * sx + vx];
              if (id === AIR || id >= known) continue;
              let index = indexOf.get(id);
              if (index === undefined) {
                states.push(id);
                index = states.length;
                indexOf.set(id, index);
              }
              cells[(ly * 16 + lz) * 16 + lx] = index;
            }
          }
        }
        if (states.length === 0) continue;
        const palette = [emptyTag, ...states.map(tagOf)];
        sections.push(
          nbt.compound({
            X: nbt.int(cx),
            Y: nbt.int(cy),
            Z: nbt.int(cz),
            BlockStates: nbt.compound({
              palette: nbt.list('compound', palette),
              data: nbt.longArray(packAligned(cells, bitsFor(palette.length, 4))),
            }),
          }),
        );
      }
    }
  }

  const blockEntities = blockEntitiesOf(volume).map((be) =>
    recompose(be.data, ['x', 'y', 'z'], {
      x: nbt.int(be.x - offsetX),
      y: nbt.int(be.y),
      z: nbt.int(be.z - offsetZ),
    }),
  );

  const header = writeNbt(
    nbt.compound({
      Name: nbt.string(schematic.name || 'Unnamed'),
      Author: nbt.string(schematic.author),
      Tags: nbt.list('string', []),
      ThumbnailYaw: nbt.float(135),
      ThumbnailPitch: nbt.float(30),
      LockedThumbnail: nbt.byte(0),
      BlockCount: nbt.int(blocks),
      Version: nbt.long(1),
      // 0: the blueprint has no air blocks of its own, so pasting it replaces nothing with air.
      ContainsAir: nbt.byte(0),
    }),
  );
  if (options.thumbnail && !isPng(options.thumbnail)) throw new FormatError('The preview picture for the blueprint is not a PNG');
  const thumbnail = options.thumbnail ?? (isPng(schematic.thumbnail) ? schematic.thumbnail : placeholderPng());
  const blockData = writeNbtGzip(
    nbt.compound({
      DataVersion: nbt.int(options.target.dataVersion),
      BlockRegion: nbt.list('compound', sections),
      BlockEntities: nbt.list('compound', blockEntities),
    }),
  );

  const out = new Uint8Array(4 + 4 + header.length + 4 + thumbnail.length + 4 + blockData.length);
  const view = new DataView(out.buffer);
  out.set(MAGIC, 0);
  let pos = 4;
  for (const part of [header, thumbnail, blockData]) {
    view.setInt32(pos, part.length);
    out.set(part, pos + 4);
    pos += 4 + part.length;
  }
  return out;
}
