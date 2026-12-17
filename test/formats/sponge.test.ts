import { describe, expect, it } from 'vitest';
import { stateId } from '../../src/core/blocks';
import { getCompound, isGzip, nbt, readNbt, writeNbtGzip, type NbtCompound, type NbtTag } from '../../src/core/nbt';
import { Volume } from '../../src/core/volume';
import type { ExportOptions } from '../../src/formats';
import { readSponge, writeSponge } from '../../src/formats/sponge';
import { blocksOf, chestData, fixture, NOW, OLD_KEYS, plain, schematicOf, states, typesOf, volumeOf, type Plain } from './helpers';

const v3: ExportOptions = { target: OLD_KEYS, now: NOW };
const v2: ExportOptions = { target: OLD_KEYS, now: NOW, spongeVersion: 2 };

/** The `Schematic` compound of a file of either version. */
function body(bytes: Uint8Array): NbtCompound {
  const { root } = readNbt(bytes);
  return getCompound(root, 'Schematic') ?? root;
}

/** A version 2 file from a palette and one palette index per cell. */
function schem2(size: number[], palette: Record<string, number>, blockData: number[], more: Record<string, NbtTag> = {}): Uint8Array {
  return writeNbtGzip(
    nbt.compound({
      Version: nbt.int(2),
      DataVersion: nbt.int(3465),
      Width: nbt.short(size[0]),
      Height: nbt.short(size[1]),
      Length: nbt.short(size[2]),
      PaletteMax: nbt.int(Object.keys(palette).length),
      Palette: nbt.compound(Object.fromEntries(Object.entries(palette).map(([k, v]) => [k, nbt.int(v)]))),
      BlockData: nbt.byteArray(Uint8Array.from(blockData)),
      ...more,
    }),
    'Schematic',
  );
}

describe('reading a file written by mcschematic', () => {
  // test/formats/fixtures/mcschematic-5x4x3.schem with the blocks its writer was given.
  const expected = JSON.parse(new TextDecoder().decode(fixture('mcschematic-5x4x3.json'))) as { size: number[]; blocks: Record<string, string> };
  const schematic = readSponge(fixture('mcschematic-5x4x3.schem'));

  it('reads every block', () => {
    expect(schematic.volume.size).toEqual(expected.size);
    expect(blocksOf(schematic.volume)).toEqual(expected.blocks);
    expect(schematic.dataVersion).toBe(3465);
    expect(schematic.warnings).toEqual([]);
  });
});

describe('writing version 3', () => {
  const volume = volumeOf(6, 4, 5, states(30));
  volume.set(2, 1, 3, stateId('chest'));
  volume.blockEntities.set(volume.index(2, 1, 3), chestData());
  const bytes = writeSponge(schematicOf(volume, { createdAt: 1234 }), v3);

  it('is the default, gzip-compressed, with the Schematic compound inside an unnamed root', () => {
    expect(isGzip(bytes)).toBe(true);
    const file = readNbt(bytes);
    expect(file.name).toBe('');
    expect([...file.root.value.keys()]).toEqual(['Schematic']);
  });

  it('has the fields of the specification with their types', () => {
    const schem = body(bytes);
    expect(typesOf(schem)).toEqual({
      Version: 'int',
      DataVersion: 'int',
      Metadata: 'compound',
      Width: 'short',
      Height: 'short',
      Length: 'short',
      Offset: 'intArray',
      Blocks: 'compound',
    });
    expect(plain(schem)).toMatchObject({ Version: 3, DataVersion: 4189, Width: 6, Height: 4, Length: 5, Offset: [0, 0, 0] });
    expect(plain(schem.value.get('Metadata')!)).toEqual({ Name: 'Test build', Author: 'Tester', Date: 1234n });
    expect(typesOf(getCompound(schem, 'Blocks')!)).toEqual({ Palette: 'compound', Data: 'byteArray', BlockEntities: 'list' });
  });

  it('writes the palette as state text to index, air first', () => {
    const palette = plain(getCompound(getCompound(body(bytes), 'Blocks'), 'Palette')!) as Record<string, number>;
    expect(palette['minecraft:air']).toBe(0);
    expect(palette['minecraft:chest[type=single,facing=north,waterlogged=false]']).toBeGreaterThan(0);
    expect(Object.values(palette).sort((a, b) => a - b)).toEqual(Object.keys(palette).map((_, i) => i));
  });

  it('keeps a block entity as Pos, Id and Data', () => {
    const blocks = getCompound(body(bytes), 'Blocks')!;
    expect(plain(blocks.value.get('BlockEntities')!)).toEqual([
      { Pos: [2, 1, 3], Id: 'minecraft:chest', Data: { Items: [{ Slot: 0, id: 'minecraft:diamond', count: 3 }] } },
    ]);
  });
});

describe('writing version 2', () => {
  const volume = volumeOf(6, 4, 5, states(30));
  volume.set(2, 1, 3, stateId('chest'));
  volume.blockEntities.set(volume.index(2, 1, 3), chestData());
  const bytes = writeSponge(schematicOf(volume), v2);

  it('has a root compound named Schematic with the fields of the specification', () => {
    expect(readNbt(bytes).name).toBe('Schematic');
    const schem = body(bytes);
    expect(typesOf(schem)).toEqual({
      Version: 'int',
      DataVersion: 'int',
      Metadata: 'compound',
      Width: 'short',
      Height: 'short',
      Length: 'short',
      Offset: 'intArray',
      PaletteMax: 'int',
      Palette: 'compound',
      BlockData: 'byteArray',
      BlockEntities: 'list',
    });
    const palette = plain(schem.value.get('Palette')!) as Record<string, number>;
    expect(plain(schem)).toMatchObject({ Version: 2, PaletteMax: Object.keys(palette).length, Offset: [0, 0, 0] });
    expect(plain(schem.value.get('Metadata')!)).toEqual({
      Name: 'Test build',
      Author: 'Tester',
      Date: BigInt(NOW),
      WEOffsetX: 0,
      WEOffsetY: 0,
      WEOffsetZ: 0,
    });
  });

  it('keeps a block entity as Pos and Id with its data beside them', () => {
    expect(plain(body(bytes).value.get('BlockEntities')!)).toEqual([
      { Pos: [2, 1, 3], Id: 'minecraft:chest', Items: [{ Slot: 0, id: 'minecraft:diamond', count: 3 }] },
    ]);
  });
});

describe('round trip', () => {
  it.each([
    ['version 3', v3],
    ['version 2', v2],
  ])('keeps blocks, block entities and metadata (%s)', (_, options) => {
    const volume = volumeOf(7, 5, 3, states(24));
    volume.set(4, 2, 1, stateId('chest', { facing: 'east' }));
    volume.blockEntities.set(volume.index(4, 2, 1), chestData());
    const read = readSponge(writeSponge(schematicOf(volume, { createdAt: 99 }), options));
    expect(read.volume.size).toEqual([7, 5, 3]);
    expect(read.volume.data).toEqual(volume.data);
    expect([...read.volume.blockEntities.keys()]).toEqual([volume.index(4, 2, 1)]);
    expect(plain(read.volume.blockEntities.get(volume.index(4, 2, 1))!)).toEqual(plain(chestData()));
    expect(read).toMatchObject({ name: 'Test build', author: 'Tester', dataVersion: 4189, origin: [0, 0, 0], createdAt: 99, warnings: [] });
  });

  it.each([
    ['version 3', v3],
    ['version 2', v2],
  ])('writes palette indices above 127 as varints of two bytes (%s)', (_, options) => {
    const volume = volumeOf(12, 9, 11, states(400));
    const bytes = writeSponge(schematicOf(volume), options);
    const schem = body(bytes);
    const data = plain((getCompound(schem, 'Blocks') ?? schem).value.get(options.spongeVersion === 2 ? 'BlockData' : 'Data')!) as number[];
    expect(data.length).toBeGreaterThan(volume.data.length);
    // The first 400 cells hold the 400 states in order, so cell i has palette index i + 1 (air is 0):
    // one byte each up to 127, then 128 as 0x80 0x01 and 129 as 0x81 0x01.
    expect(data.slice(0, 127)).toEqual(Array.from({ length: 127 }, (_, i) => i + 1));
    expect(data.slice(127, 131).map((b) => b & 0xff)).toEqual([0x80, 0x01, 0x81, 0x01]);
    expect(readSponge(bytes).volume.data).toEqual(volume.data);
  });

  it('keeps sides longer than 32767, which do not fit a signed short', () => {
    const volume = new Volume(40000, 1, 1);
    volume.set(0, 0, 0, stateId('stone'));
    volume.set(39999, 0, 0, stateId('dirt'));
    const bytes = writeSponge(schematicOf(volume), v3);
    expect(plain(body(bytes).value.get('Width')!)).toBe(40000 - 65536);
    const read = readSponge(bytes);
    expect(read.volume.size).toEqual([40000, 1, 1]);
    expect(blocksOf(read.volume)).toEqual({ '0,0,0': 'minecraft:stone', '39999,0,0': 'minecraft:dirt' });
  });
});

describe('reading', () => {
  it('reads version 2 with multi-byte varints', () => {
    // Palette index 300 is 0xAC 0x02 as a varint.
    const read = readSponge(schem2([2, 1, 1], { 'minecraft:air': 0, 'minecraft:oak_log[axis=z]': 300 }, [0xac, 0x02, 0x00]));
    expect(blocksOf(read.volume)).toEqual({ '0,0,0': 'minecraft:oak_log[axis=z]' });
    expect(read.dataVersion).toBe(3465);
  });

  it('reads sizes as unsigned shorts', () => {
    const data = new Array(40000).fill(0);
    data[39999] = 1;
    const read = readSponge(schem2([40000 - 65536, 1, 1], { 'minecraft:air': 0, 'minecraft:stone': 1 }, data));
    expect(read.volume.size).toEqual([40000, 1, 1]);
    expect(blocksOf(read.volume)).toEqual({ '39999,0,0': 'minecraft:stone' });
  });

  it('reads the offset, the metadata and block entities of version 2', () => {
    const chest = nbt.compound({ Pos: nbt.intArray([1, 0, 0]), Id: nbt.string('minecraft:chest'), Items: nbt.list('compound', []) });
    const read = readSponge(
      schem2([2, 1, 1], { 'minecraft:air': 0, 'minecraft:chest': 1 }, [0, 1], {
        Offset: nbt.intArray([-5, 64, 12]),
        Metadata: nbt.compound({ Name: nbt.string('House'), Author: nbt.string('Someone'), Date: nbt.long(777) }),
        BlockEntities: nbt.list('compound', [chest]),
        Entities: nbt.list('compound', [nbt.compound()]),
      }),
    );
    expect(read).toMatchObject({ name: 'House', author: 'Someone', createdAt: 777, origin: [-5, 64, 12] });
    expect(plain(read.volume.blockEntities.get(1)!)).toEqual({ id: 'minecraft:chest', Items: [] });
    expect(read.warnings).toEqual(['1 entity was not imported']);
  });

  it('reads version 1, where block entities are TileEntities with a ContentVersion', () => {
    const sign = nbt.compound({ ContentVersion: nbt.int(1), Pos: nbt.intArray([0, 0, 0]), Id: nbt.string('minecraft:sign'), Text1: nbt.string('hi') });
    const bytes = writeNbtGzip(
      nbt.compound({
        Version: nbt.int(1),
        Width: nbt.short(1),
        Height: nbt.short(1),
        Length: nbt.short(1),
        PaletteMax: nbt.int(1),
        Palette: nbt.compound({ 'minecraft:oak_sign[rotation=4]': nbt.int(0) }),
        BlockData: nbt.byteArray(Uint8Array.from([0])),
        TileEntities: nbt.list('compound', [sign]),
      }),
      'Schematic',
    );
    const read = readSponge(bytes);
    expect(blocksOf(read.volume)).toEqual({ '0,0,0': 'minecraft:oak_sign[rotation=4,waterlogged=false]' });
    expect(plain(read.volume.blockEntities.get(0)!)).toEqual({ id: 'minecraft:sign', Text1: 'hi' });
    expect(read.dataVersion).toBeUndefined();
  });

  it('reads version 3 with the block entity data under Data', () => {
    const bytes = writeNbtGzip(
      nbt.compound({
        Schematic: nbt.compound({
          Version: nbt.int(3),
          DataVersion: nbt.int(4189),
          Width: nbt.short(2),
          Height: nbt.short(1),
          Length: nbt.short(1),
          Offset: nbt.intArray([1, 2, 3]),
          Blocks: nbt.compound({
            Palette: nbt.compound({ 'minecraft:chest[facing=south]': nbt.int(0), 'minecraft:air': nbt.int(1) }),
            Data: nbt.byteArray(Uint8Array.from([1, 0])),
            BlockEntities: nbt.list('compound', [
              nbt.compound({ Pos: nbt.intArray([1, 0, 0]), Id: nbt.string('minecraft:chest'), Data: nbt.compound({ Items: nbt.list('compound', []) }) }),
            ]),
          }),
          Entities: nbt.list('compound', [nbt.compound(), nbt.compound(), nbt.compound()]),
        }),
      }),
    );
    const read = readSponge(bytes);
    expect(blocksOf(read.volume)).toEqual({ '1,0,0': 'minecraft:chest[facing=south,type=single,waterlogged=false]' });
    expect(plain(read.volume.blockEntities.get(1)!)).toEqual({ id: 'minecraft:chest', Items: [] });
    expect(read.origin).toEqual([1, 2, 3]);
    expect(read.warnings).toEqual(['3 entities were not imported']);
  });

  it('reads a palette index the palette lacks as air and says so', () => {
    const read = readSponge(schem2([3, 1, 1], { 'minecraft:air': 0, 'minecraft:stone': 1 }, [1, 9, 1]));
    expect(read.volume.count()).toBe(2);
    expect(read.warnings).toEqual(['1 block had damaged data and was left out']);
  });

  it('refuses block data that is shorter than the size needs', () => {
    expect(() => readSponge(schem2([4, 4, 4], { 'minecraft:stone': 0 }, [0, 0, 0]))).toThrow('less block data than its size needs');
  });

  it('refuses block data that ends inside a varint or has an overlong one', () => {
    expect(() => readSponge(schem2([2, 1, 1], { 'minecraft:stone': 0 }, [0x00, 0x80]))).toThrow('block data cannot be decoded');
    expect(() => readSponge(schem2([1, 1, 1], { 'minecraft:stone': 0 }, [0x80, 0x80, 0x80, 0x80, 0x80, 0x00]))).toThrow('block data cannot be decoded');
  });

  it('refuses a size that is too large before allocating anything', () => {
    expect(() => readSponge(schem2([-1, -1, -1], { 'minecraft:stone': 0 }, [0]))).toThrow('too large');
  });

  it('refuses a version it does not know', () => {
    const bytes = writeNbtGzip(nbt.compound({ Schematic: nbt.compound({ Version: nbt.int(4) }) }));
    expect(() => readSponge(bytes)).toThrow('version 4');
  });
});

describe('writing', () => {
  it('refuses a build without blocks', () => {
    expect(() => writeSponge(schematicOf(new Volume(0, 0, 0)), v3)).toThrow('There are no blocks to export');
    expect(() => writeSponge(schematicOf(new Volume(2, 2, 2)), v2)).toThrow('There are no blocks to export');
  });

  it('refuses a side longer than 65535 blocks', () => {
    const volume = new Volume(65536, 1, 1);
    volume.set(0, 0, 0, stateId('stone'));
    expect(() => writeSponge(schematicOf(volume), v3)).toThrow('at most 65535 blocks');
  });

  it('names a block entity without an id after its block', () => {
    const volume = new Volume(1, 1, 1);
    volume.set(0, 0, 0, stateId('barrel'));
    volume.blockEntities.set(0, nbt.compound({ Items: nbt.list('compound', []) }));
    const blocks = getCompound(body(writeSponge(schematicOf(volume), v3)), 'Blocks')!;
    expect((plain(blocks.value.get('BlockEntities')!) as Record<string, Plain>[])[0].Id).toBe('minecraft:barrel');
  });
});
