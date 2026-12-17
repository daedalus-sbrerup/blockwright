import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { stateId } from '../../src/core/blocks';
import {
  getCompound,
  getCompoundList,
  isGzip,
  nbt,
  readNbt,
  writeNbt,
  writeNbtGzip,
  type NbtCompound,
} from '../../src/core/nbt';
import { Volume } from '../../src/core/volume';
import { readAxiom, writeAxiom } from '../../src/formats/axiom';
import { packAligned } from '../../src/formats/bits';
import { placeholderPng } from '../../src/formats/png';
import { blocksOf, chestData, NEW_KEYS, NOW, OLD_KEYS, plain, REFERENCE_DIR, schematicOf, states, typesOf, volumeOf, type Plain } from './helpers';

const options = { target: NEW_KEYS, now: NOW };
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The three length-prefixed parts of a blueprint. */
function parts(bytes: Uint8Array): { header: Uint8Array; thumbnail: Uint8Array; blockData: Uint8Array; end: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 4;
  const next = () => {
    const length = view.getInt32(pos);
    pos += 4 + length;
    return bytes.subarray(pos - length, pos);
  };
  return { header: next(), thumbnail: next(), blockData: next(), end: pos };
}

function blueprint(header: NbtCompound, blockData: NbtCompound, thumbnail: Uint8Array = placeholderPng()): Uint8Array {
  const chunks = [writeNbt(header), thumbnail, writeNbtGzip(blockData)];
  const out = new Uint8Array(4 + chunks.reduce((n, c) => n + 4 + c.length, 0));
  const view = new DataView(out.buffer);
  out.set([0x0a, 0xe5, 0xbb, 0x36]);
  let pos = 4;
  for (const chunk of chunks) {
    view.setInt32(pos, chunk.length);
    out.set(chunk, pos + 4);
    pos += 4 + chunk.length;
  }
  return out;
}

const named = (name: string) => nbt.compound({ Name: nbt.string(name) });

function section(x: number, y: number, z: number, palette: NbtCompound[], cells?: Record<number, number>): NbtCompound {
  const blockStates = nbt.compound({ palette: nbt.list('compound', palette) });
  if (cells) {
    const values = new Uint16Array(4096);
    for (const [index, value] of Object.entries(cells)) values[Number(index)] = value;
    const bits = Math.max(4, Math.ceil(Math.log2(palette.length)));
    blockStates.value.set('data', nbt.longArray(packAligned(values, bits)));
  }
  return nbt.compound({ X: nbt.int(x), Y: nbt.int(y), Z: nbt.int(z), BlockStates: blockStates });
}

const cell = (x: number, y: number, z: number) => (y * 16 + z) * 16 + x;

describe('blueprints saved by Axiom', () => {
  // Counts and bounds as printed by /tmp/tools/bpbounds.py for these files; the block at the
  // blueprint's origin and the number of blocks per name come from a decoder written in Python.
  const samples: [string, number, number[], number[], string, string, Record<string, number>][] = [
    [
      'Oak_airy05.bp',
      41,
      [-2, 0, -2],
      [3, 9, 3],
      'Oak_airy05',
      'minecraft:spruce_fence[east=false,north=false,south=false,waterlogged=false,west=false]',
      { spruce_fence: 12, oak_leaves: 27, spruce_fence_gate: 2 },
    ],
    [
      'birch_airy_medium01.bp',
      103,
      [-3, -9, -3],
      [3, 8, 3],
      'Birch_airy_Medium01',
      'minecraft:birch_wood[axis=y]',
      { birch_wood: 13, birch_leaves: 80, birch_fence: 10 },
    ],
    [
      'bushes01.bp',
      20,
      [-2, 0, -2],
      [2, 1, 2],
      'Bushes01',
      'minecraft:oak_wood[axis=y]',
      { oak_wood: 1, birch_leaves: 3, oak_leaves: 9, oak_sapling: 3, grass: 4 },
    ],
    [
      'pine_airy11.bp',
      88,
      [-2, 0, -2],
      [2, 30, 3],
      'pine_airy11',
      'minecraft:spruce_wood[axis=y]',
      { spruce_wood: 24, dark_oak_wood: 4, spruce_leaves: 55, dark_oak_fence: 5 },
    ],
    [
      'rock_large01.bp',
      180,
      [-3, 0, -6],
      [3, 5, 5],
      'Rock',
      'minecraft:cobblestone',
      { cobblestone: 15, mossy_cobblestone: 17, stone: 107, andesite: 31, cobblestone_slab: 10 },
    ],
  ];
  const dir = `${REFERENCE_DIR}/samples`;

  it.skipIf(!existsSync(dir)).each(samples)('reads %s', (file, count, min, max, name, atOrigin, perName) => {
    const schematic = readAxiom(new Uint8Array(readFileSync(`${dir}/${file}`)));
    const { volume } = schematic;
    expect(volume.count()).toBe(count);
    expect(schematic.origin).toEqual(min);
    expect(min.map((c, axis) => c + volume.size[axis] - 1)).toEqual(max);
    expect(schematic.name).toBe(name);
    expect(schematic.author).toBe('Mr_wizz');
    // These are from an old revision of the format: no data version, header version 0.
    expect(schematic.dataVersion).toBeUndefined();
    expect(Array.from(schematic.thumbnail!.subarray(0, 8))).toEqual(PNG_SIGNATURE);
    expect(schematic.warnings).toEqual([]);

    const blocks = blocksOf(volume);
    expect(blocks[`${-min[0]},${-min[1]},${-min[2]}`]).toBe(atOrigin);
    const counted: Record<string, number> = {};
    for (const block of Object.values(blocks)) {
      const short = block.replace(/\[.*/, '').replace('minecraft:', '');
      counted[short] = (counted[short] ?? 0) + 1;
    }
    expect(counted).toEqual(perName);
  });
});

describe('the bytes of a written blueprint', () => {
  const volume = volumeOf(7, 5, 3, states(24));
  const bytes = writeAxiom(schematicOf(volume), options);
  const { header, thumbnail, blockData, end } = parts(bytes);

  it('starts with the magic number', () => {
    expect(Array.from(bytes.subarray(0, 4))).toEqual([0x0a, 0xe5, 0xbb, 0x36]);
  });

  it('has three length-prefixed parts that add up to the file size', () => {
    expect(end).toBe(bytes.length);
    expect(4 + 4 + header.length + 4 + thumbnail.length + 4 + blockData.length).toBe(bytes.length);
  });

  it('has an uncompressed NBT header', () => {
    expect(isGzip(header)).toBe(false);
    expect(header[0]).toBe(10); // a compound tag
    const file = readNbt(header);
    expect(file.name).toBe('');
    expect(file.length).toBe(header.length);
  });

  it('has a PNG thumbnail', () => {
    expect(Array.from(thumbnail.subarray(0, 8))).toEqual(PNG_SIGNATURE);
  });

  it('has gzip-compressed NBT block data', () => {
    expect(isGzip(blockData)).toBe(true);
    expect(readNbt(blockData).name).toBe('');
  });

  it('writes the header fields with the types Axiom uses', () => {
    const root = readNbt(header).root;
    expect(plain(root)).toEqual({
      Name: 'Test build',
      Author: 'Tester',
      Tags: [],
      ThumbnailYaw: 135,
      ThumbnailPitch: 30,
      LockedThumbnail: 0,
      BlockCount: volume.count(),
      Version: 1n,
      ContainsAir: 0,
    });
    expect(typesOf(root)).toEqual({
      Name: 'string',
      Author: 'string',
      Tags: 'list',
      ThumbnailYaw: 'float',
      ThumbnailPitch: 'float',
      LockedThumbnail: 'byte',
      BlockCount: 'int',
      Version: 'long',
      ContainsAir: 'byte',
    });
  });

  it('writes the data version and the block entity list beside the sections', () => {
    const root = readNbt(blockData).root;
    expect(typesOf(root)).toEqual({ DataVersion: 'int', BlockRegion: 'list', BlockEntities: 'list' });
    expect(plain(root.value.get('DataVersion')!)).toBe(5136);
  });
});

describe('sections', () => {
  const sectionsOf = (bytes: Uint8Array) => getCompoundList(readNbt(parts(bytes).blockData).root, 'BlockRegion');

  it('centres the build on the origin in x and z and starts it at y = 0', () => {
    // 37 wide: x runs from -18 to 18, which is sections -2 to 1. 5 long: z from -2 to 2, sections -1 and 0.
    const volume = volumeOf(37, 17, 5, states(30));
    const coords = sectionsOf(writeAxiom(schematicOf(volume), options)).map((s) => [plain(s.value.get('X')!), plain(s.value.get('Y')!), plain(s.value.get('Z')!)]);
    expect(new Set(coords.map((c) => c[0]))).toEqual(new Set([-2, -1, 0, 1]));
    expect(new Set(coords.map((c) => c[1]))).toEqual(new Set([0, 1]));
    expect(new Set(coords.map((c) => c[2]))).toEqual(new Set([-1, 0]));
    const read = readAxiom(writeAxiom(schematicOf(volume), options));
    expect(read.origin).toEqual([-18, 0, -2]);
    expect(read.volume.size).toEqual([37, 17, 5]);
    expect(read.volume.data).toEqual(volume.data);
  });

  it('puts an even size half below the origin', () => {
    const volume = volumeOf(6, 2, 4, states(5));
    const read = readAxiom(writeAxiom(schematicOf(volume), options));
    expect(read.origin).toEqual([-3, 0, -2]);
    expect(read.volume.data).toEqual(volume.data);
  });

  it('writes structure_void for the cells without a block, always with a data array', () => {
    const volume = new Volume(1, 1, 1);
    volume.set(0, 0, 0, stateId('stone'));
    const [only, ...rest] = sectionsOf(writeAxiom(schematicOf(volume), options));
    expect(rest).toEqual([]);
    const blockStates = getCompound(only, 'BlockStates')!;
    expect(plain(blockStates.value.get('palette')!)).toEqual([
      { id: 'minecraft:structure_void', Name: 'minecraft:structure_void' },
      { id: 'minecraft:stone', Name: 'minecraft:stone' },
    ]);
    const data = plain(blockStates.value.get('data')!) as bigint[];
    expect(data.length).toBe(256);
    expect(data[0]).toBe(1n); // cell 0 is the stone, everything else entry 0
    expect(data.slice(1).every((long) => long === 0n)).toBe(true);
  });

  it('writes both key styles from Minecraft 26.3 on and only Name and Properties before', () => {
    const volume = new Volume(1, 1, 1);
    volume.set(0, 0, 0, stateId('oak_log', { axis: 'x' }));
    const palette = (dataVersion: number) => {
      const bytes = writeAxiom(schematicOf(volume), { target: { id: 'x', dataVersion }, now: NOW });
      return (plain(getCompound(sectionsOf(bytes)[0], 'BlockStates')!.value.get('palette')!) as Plain[])[1];
    };
    const both = { id: 'minecraft:oak_log', properties: { axis: 'x' }, Name: 'minecraft:oak_log', Properties: { axis: 'x' } };
    expect(palette(5136)).toEqual(both);
    expect(palette(5023)).toEqual(both);
    expect(palette(4903)).toEqual({ Name: 'minecraft:oak_log', Properties: { axis: 'x' } });
    expect(palette(OLD_KEYS.dataVersion)).toEqual({ Name: 'minecraft:oak_log', Properties: { axis: 'x' } });
  });

  it('uses more than 4 bits when one section has more than 16 palette entries', () => {
    // 40 states and structure_void make 41 entries: 6 bits, 10 entries per long.
    const volume = volumeOf(8, 8, 8, states(40), 3, 0.3);
    const bytes = writeAxiom(schematicOf(volume), options);
    for (const s of sectionsOf(bytes)) {
      const blockStates = getCompound(s, 'BlockStates')!;
      const entries = (plain(blockStates.value.get('palette')!) as Plain[]).length;
      const bits = Math.max(4, Math.ceil(Math.log2(entries)));
      expect((plain(blockStates.value.get('data')!) as bigint[]).length).toBe(Math.ceil(4096 / Math.floor(64 / bits)));
    }
    expect(Math.max(...sectionsOf(bytes).map((s) => (plain(getCompound(s, 'BlockStates')!.value.get('palette')!) as Plain[]).length))).toBeGreaterThan(16);
    expect(readAxiom(bytes).volume.data).toEqual(volume.data);
  });

  it('leaves out sections without blocks', () => {
    // Two blocks 40 apart in y: the section between them is empty.
    const volume = new Volume(1, 41, 1);
    volume.set(0, 0, 0, stateId('stone'));
    volume.set(0, 40, 0, stateId('dirt'));
    const bytes = writeAxiom(schematicOf(volume), options);
    expect(sectionsOf(bytes).map((s) => plain(s.value.get('Y')!))).toEqual([0, 2]);
    expect(readAxiom(bytes).volume.data).toEqual(volume.data);
  });
});

describe('round trip', () => {
  it('keeps every block of a build that spans many sections', () => {
    const volume = volumeOf(40, 35, 33, states(300), 7);
    const read = readAxiom(writeAxiom(schematicOf(volume), options));
    expect(read.volume.size).toEqual([40, 35, 33]);
    expect(read.origin).toEqual([-20, 0, -16]);
    expect(read.volume.data).toEqual(volume.data);
    expect(read).toMatchObject({ name: 'Test build', author: 'Tester', description: '', dataVersion: 5136, warnings: [] });
  });

  it('reads back only the box around the blocks', () => {
    const volume = new Volume(9, 9, 9);
    volume.set(2, 3, 4, stateId('stone'));
    volume.set(5, 3, 6, stateId('dirt'));
    const read = readAxiom(writeAxiom(schematicOf(volume), options));
    expect(read.volume.size).toEqual([4, 1, 3]);
    expect(read.origin).toEqual([2 - 4, 3, 4 - 4]);
    expect(blocksOf(read.volume)).toEqual({ '0,0,0': 'minecraft:stone', '3,0,2': 'minecraft:dirt' });
  });

  it('keeps block entity data, written with lowercase x, y, z in blueprint coordinates', () => {
    const volume = volumeOf(7, 3, 9, states(10));
    volume.set(1, 2, 8, stateId('chest'));
    const data = chestData();
    volume.blockEntities.set(volume.index(1, 2, 8), data);
    const bytes = writeAxiom(schematicOf(volume), options);
    const written = plain(readNbt(parts(bytes).blockData).root.value.get('BlockEntities')!);
    expect(written).toEqual([{ x: 1 - 3, y: 2, z: 8 - 4, id: 'minecraft:chest', Items: [{ Slot: 0, id: 'minecraft:diamond', count: 3 }] }]);
    expect([...data.value.keys()]).toEqual(['id', 'Items']);
    const read = readAxiom(bytes);
    expect([...read.volume.blockEntities.keys()]).toEqual([volume.index(1, 2, 8)]);
    expect(plain(read.volume.blockEntities.get(volume.index(1, 2, 8))!)).toEqual(plain(chestData()));
  });
});

describe('thumbnail', () => {
  const volume = volumeOf(2, 2, 2, states(2));
  const picture = Uint8Array.from([...PNG_SIGNATURE, 1, 2, 3, 4]);

  it('writes the picture it is given and reads it back', () => {
    const bytes = writeAxiom(schematicOf(volume), { ...options, thumbnail: picture });
    expect(parts(bytes).thumbnail).toEqual(picture);
    expect(readAxiom(bytes).thumbnail).toEqual(picture);
  });

  it('falls back to the picture the build came with', () => {
    const bytes = writeAxiom(schematicOf(volume, { thumbnail: picture }), options);
    expect(parts(bytes).thumbnail).toEqual(picture);
  });

  it('writes a 96 × 96 placeholder PNG when there is no picture', () => {
    const { thumbnail } = parts(writeAxiom(schematicOf(volume), options));
    expect(Array.from(thumbnail.subarray(0, 8))).toEqual(PNG_SIGNATURE);
    const view = new DataView(thumbnail.buffer, thumbnail.byteOffset, thumbnail.byteLength);
    expect(String.fromCharCode(...thumbnail.subarray(12, 16))).toBe('IHDR');
    expect([view.getUint32(16), view.getUint32(20)]).toEqual([96, 96]);
    expect(String.fromCharCode(...thumbnail.subarray(thumbnail.length - 8, thumbnail.length - 4))).toBe('IEND');
  });

  it('refuses a picture that is not a PNG', () => {
    expect(() => writeAxiom(schematicOf(volume), { ...options, thumbnail: Uint8Array.from([1, 2, 3]) })).toThrow('not a PNG');
  });

  it('reads a blueprint whose picture is not a PNG as having no picture', () => {
    const blockData = nbt.compound({ BlockRegion: nbt.list('compound', [section(0, 0, 0, [named('minecraft:stone')])]) });
    expect(readAxiom(blueprint(nbt.compound(), blockData, Uint8Array.from([1, 2, 3]))).thumbnail).toBeUndefined();
    expect(readAxiom(blueprint(nbt.compound(), blockData, new Uint8Array(0))).thumbnail).toBeUndefined();
  });
});

describe('reading', () => {
  const stone = named('minecraft:stone');
  const empty = named('minecraft:structure_void');

  it('reads a header from an old revision, with fields missing', () => {
    const header = nbt.compound({ Name: nbt.string('Old one'), Version: nbt.long(0) });
    const read = readAxiom(blueprint(header, nbt.compound({ BlockRegion: nbt.list('compound', [section(0, 0, 0, [empty, stone], { 0: 1 })]) })));
    expect(read).toMatchObject({ name: 'Old one', author: '', dataVersion: undefined, origin: [0, 0, 0], warnings: [] });
    expect(blocksOf(read.volume)).toEqual({ '0,0,0': 'minecraft:stone' });
  });

  it('reads a section without data as its first palette entry everywhere', () => {
    const sections = [section(-1, 0, 2, [stone]), section(5, 5, 5, [empty])];
    const read = readAxiom(blueprint(nbt.compound(), nbt.compound({ BlockRegion: nbt.list('compound', sections) })));
    expect(read.volume.size).toEqual([16, 16, 16]);
    expect(read.origin).toEqual([-16, 0, 32]);
    expect(read.volume.count()).toBe(4096);
  });

  it('reads air and structure_void as no block, and palettes written with id and properties', () => {
    const palette = [
      nbt.compound({ id: nbt.string('minecraft:air') }),
      nbt.compound({ id: nbt.string('minecraft:structure_void') }),
      nbt.compound({ id: nbt.string('minecraft:oak_log'), properties: nbt.compound({ axis: nbt.string('z') }) }),
    ];
    const cells = { [cell(3, 4, 5)]: 2, [cell(6, 4, 5)]: 2, [cell(0, 0, 0)]: 1 };
    const read = readAxiom(blueprint(nbt.compound(), nbt.compound({ BlockRegion: nbt.list('compound', [section(-1, 0, -1, palette, cells)]) })));
    expect(read.origin).toEqual([-16 + 3, 4, -16 + 5]);
    expect(blocksOf(read.volume)).toEqual({ '0,0,0': 'minecraft:oak_log[axis=z]', '3,0,0': 'minecraft:oak_log[axis=z]' });
  });

  it('reads the data version and warns about entities', () => {
    const blockData = nbt.compound({
      DataVersion: nbt.int(4189),
      BlockRegion: nbt.list('compound', [section(0, 0, 0, [empty, stone], { 5: 1 })]),
      Entities: nbt.list('compound', [nbt.compound(), nbt.compound()]),
    });
    const read = readAxiom(blueprint(nbt.compound(), blockData));
    expect(read.dataVersion).toBe(4189);
    expect(read.warnings).toEqual(['2 entities were not imported']);
  });

  it('gives an empty volume for a blueprint without blocks', () => {
    const read = readAxiom(blueprint(nbt.compound(), nbt.compound({ BlockRegion: nbt.list('compound', [section(0, 0, 0, [empty])]) })));
    expect(read.volume.size).toEqual([0, 0, 0]);
    expect(read.origin).toBeUndefined();
  });

  it('skips block entities outside the build or on an empty cell', () => {
    const at = (x: number, y: number, z: number) => nbt.compound({ id: nbt.string('minecraft:chest'), x: nbt.int(x), y: nbt.int(y), z: nbt.int(z) });
    const blockData = nbt.compound({
      BlockRegion: nbt.list('compound', [section(0, 0, 0, [empty, stone], { [cell(1, 0, 0)]: 1, [cell(3, 0, 0)]: 1 })]),
      BlockEntities: nbt.list('compound', [at(1, 0, 0), at(2, 0, 0), at(99, 0, 0), nbt.compound({ id: nbt.string('minecraft:chest') })]),
    });
    const read = readAxiom(blueprint(nbt.compound(), blockData));
    expect([...read.volume.blockEntities.keys()]).toEqual([0]);
    expect(plain(read.volume.blockEntities.get(0)!)).toEqual({ id: 'minecraft:chest' });
  });

  it('refuses a file that is cut off', () => {
    const bytes = writeAxiom(schematicOf(volumeOf(4, 4, 4, states(4))), options);
    expect(() => readAxiom(bytes.subarray(0, 6))).toThrow('the file ends before its header does');
    expect(() => readAxiom(bytes.subarray(0, bytes.length - 10))).toThrow('the file ends before its block data does');
    expect(() => readAxiom(Uint8Array.from([1, 2, 3, 4, 5]))).toThrow('not an Axiom blueprint');
  });

  it('refuses block data that is not gzip-compressed NBT', () => {
    const bytes = blueprint(nbt.compound(), nbt.compound());
    const { end, blockData } = parts(bytes);
    bytes.fill(0xff, end - blockData.length + 12, end);
    expect(() => readAxiom(bytes)).toThrow('its block data cannot be read');
  });

  it('refuses a section with less data than its palette needs', () => {
    const short = section(0, 0, 0, [empty, stone], { 0: 1 });
    getCompound(short, 'BlockStates')!.value.set('data', nbt.longArray(new BigInt64Array(10)));
    expect(() => readAxiom(blueprint(nbt.compound(), nbt.compound({ BlockRegion: nbt.list('compound', [short]) })))).toThrow('less block data than its palette needs');
  });

  it('refuses sections so far apart that the build would be too large', () => {
    const far = [section(-100_000_000, 0, 0, [stone]), section(100_000_000, 0, 0, [stone])];
    expect(() => readAxiom(blueprint(nbt.compound(), nbt.compound({ BlockRegion: nbt.list('compound', far) })))).toThrow('too large');
  });

  it('refuses more sections than the largest build can hold, before it reads them', () => {
    const one = section(0, 0, 0, [stone]);
    const many = nbt.list('compound', new Array<NbtCompound>(125_001).fill(one));
    expect(() => readAxiom(blueprint(nbt.compound(), nbt.compound({ BlockRegion: many })))).toThrow('more sections than the largest build can hold');
  });

  it('reads a palette index outside the palette as no block and says so', () => {
    const read = readAxiom(blueprint(nbt.compound(), nbt.compound({ BlockRegion: nbt.list('compound', [section(0, 0, 0, [empty, stone], { 0: 1, 1: 7 })]) })));
    expect(read.volume.count()).toBe(1);
    expect(read.warnings).toEqual(['1 block had damaged data and was left out']);
  });
});

describe('writing', () => {
  it('refuses a build without blocks', () => {
    expect(() => writeAxiom(schematicOf(new Volume(0, 0, 0)), options)).toThrow('There are no blocks to export');
    expect(() => writeAxiom(schematicOf(new Volume(3, 3, 3)), options)).toThrow('There are no blocks to export');
  });

  it('names the blueprint "Unnamed" when the build has no name', () => {
    const bytes = writeAxiom(schematicOf(volumeOf(2, 2, 2, states(2)), { name: '' }), options);
    expect(plain(readNbt(parts(bytes).header).root)).toMatchObject({ Name: 'Unnamed' });
  });
});
