import { inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { stateId } from '../../src/core/blocks';
import { getCompound, isGzip, nbt, readNbt, writeNbtGzip, type NbtCompound } from '../../src/core/nbt';
import { Volume } from '../../src/core/volume';
import { packTight } from '../../src/formats/bits';
import { readLitematic, writeLitematic } from '../../src/formats/litematic';
import { blocksOf, chestData, fixture, NEW_KEYS, NOW, plain, schematicOf, states, typesOf, volumeOf, type Plain } from './helpers';

const options = { target: NEW_KEYS, now: NOW };

function xyz(x: number, y: number, z: number): NbtCompound {
  return nbt.compound({ x: nbt.int(x), y: nbt.int(y), z: nbt.int(z) });
}

/** A region the way Litematica writes it, from palette indices in y, z, x order. */
function region(position: number[], size: number[], palette: NbtCompound[], cells: number[], more: Record<string, NbtCompound[]> = {}): NbtCompound {
  const bits = Math.max(2, Math.ceil(Math.log2(palette.length)));
  return nbt.compound({
    Position: xyz(position[0], position[1], position[2]),
    Size: xyz(size[0], size[1], size[2]),
    BlockStatePalette: nbt.list('compound', palette),
    BlockStates: nbt.longArray(packTight(cells, bits)),
    TileEntities: nbt.list('compound', more.TileEntities ?? []),
    Entities: nbt.list('compound', more.Entities ?? []),
    PendingBlockTicks: nbt.list('compound', []),
    PendingFluidTicks: nbt.list('compound', []),
  });
}

function litematic(regions: Record<string, NbtCompound>, metadata: NbtCompound = nbt.compound()): Uint8Array {
  return writeNbtGzip(
    nbt.compound({
      MinecraftDataVersion: nbt.int(4189),
      Version: nbt.int(7),
      SubVersion: nbt.int(1),
      Metadata: metadata,
      Regions: nbt.compound(regions),
    }),
  );
}

const named = (name: string) => nbt.compound({ Name: nbt.string(name) });

describe('reading a file written by litemapy', () => {
  // test/formats/fixtures/litemapy-two-regions.litematic: region "main" at 0,0,0 with size 4,3,5
  // and region "flipped" at 8,2,-1 with size -3,2,-2. The positions below count from the lowest
  // corner of the box around both, which is 0,0,-2.
  const schematic = readLitematic(fixture('litemapy-two-regions.litematic'));

  it('reads the metadata', () => {
    expect(schematic.name).toBe('Fixture');
    expect(schematic.author).toBe('litemapy');
    expect(schematic.description).toBe('Two regions, one with negative sizes');
    expect(schematic.dataVersion).toBe(2975);
    expect(schematic.createdAt).toBe(1_700_000_000_000);
    expect(schematic.modifiedAt).toBe(1_700_000_360_000);
    expect(schematic.thumbnail).toBeUndefined();
    expect(schematic.warnings).toEqual([]);
  });

  it('merges the regions into one volume', () => {
    expect(schematic.volume.size).toEqual([9, 4, 7]);
    expect(schematic.origin).toEqual([0, 0, -2]);
    const floor: Record<string, string> = {};
    for (let x = 0; x < 4; x++) for (let z = 2; z < 7; z++) floor[`${x},0,${z}`] = 'minecraft:stone';
    expect(blocksOf(schematic.volume)).toEqual({
      ...floor,
      '0,0,2': 'minecraft:cobblestone',
      '1,1,3': 'minecraft:oak_log[axis=x]',
      '2,1,3': 'minecraft:oak_stairs[facing=east,half=top,shape=straight,waterlogged=false]',
      '2,2,4': 'minecraft:spruce_leaves[distance=3,persistent=true,waterlogged=false]',
      '3,2,6': 'minecraft:glass',
      '0,1,6': 'minecraft:chest[facing=west,type=single,waterlogged=false]',
      // the region with negative sizes
      '8,2,1': 'minecraft:gold_block',
      '6,3,0': 'minecraft:iron_block',
      '7,2,0': 'minecraft:redstone_wire[east=side,north=none,power=7,south=up,west=none]',
    });
  });

  it('keeps the chest data, without its position', () => {
    const { volume } = schematic;
    expect([...volume.blockEntities.keys()]).toEqual([volume.index(0, 1, 6)]);
    expect(plain(volume.blockEntities.get(volume.index(0, 1, 6))!)).toEqual({
      id: 'minecraft:chest',
      Items: [{ Slot: 0, id: 'minecraft:diamond', count: 3 }],
    });
  });
});

describe('writing', () => {
  it('writes gzip-compressed NBT with an unnamed root', () => {
    const bytes = writeLitematic(schematicOf(volumeOf(3, 3, 3, states(3))), options);
    expect(isGzip(bytes)).toBe(true);
    expect(readNbt(bytes).name).toBe('');
  });

  it('writes the versions Litematica uses for the target', () => {
    const volume = volumeOf(3, 3, 3, states(3));
    const versions = (dataVersion: number) => {
      const root = plain(readNbt(writeLitematic(schematicOf(volume), { target: { id: 'x', dataVersion }, now: NOW })).root) as Record<string, Plain>;
      return [root.MinecraftDataVersion, root.Version, root.SubVersion];
    };
    expect(versions(5136)).toEqual([5136, 7, 1]);
    expect(versions(3837)).toEqual([3837, 7, 1]); // 1.20.5
    expect(versions(3700)).toEqual([3700, 6, 1]); // 1.20.4
  });

  it('writes the metadata', () => {
    const volume = volumeOf(7, 5, 3, states(24));
    const root = readNbt(writeLitematic(schematicOf(volume, { createdAt: 1_600_000_000_000 }), options)).root;
    const meta = getCompound(root, 'Metadata')!;
    expect(plain(meta)).toEqual({
      Name: 'Test build',
      Author: 'Tester',
      Description: 'A build for the tests',
      RegionCount: 1,
      TotalBlocks: volume.count(),
      TotalVolume: 105,
      TimeCreated: 1_600_000_000_000n,
      TimeModified: BigInt(NOW),
      EnclosingSize: { x: 7, y: 5, z: 3 },
    });
    expect(typesOf(meta)).toMatchObject({ RegionCount: 'int', TotalBlocks: 'int', TotalVolume: 'int', TimeCreated: 'long', TimeModified: 'long' });
  });

  it('writes one region named after the build, at 0,0,0 with positive sizes', () => {
    const volume = volumeOf(7, 5, 3, states(24));
    const root = readNbt(writeLitematic(schematicOf(volume), options)).root;
    const regions = getCompound(root, 'Regions')!;
    expect([...regions.value.keys()]).toEqual(['Test build']);
    const written = getCompound(regions, 'Test build')!;
    expect(typesOf(written)).toEqual({
      Position: 'compound',
      Size: 'compound',
      BlockStatePalette: 'list',
      BlockStates: 'longArray',
      TileEntities: 'list',
      Entities: 'list',
      PendingBlockTicks: 'list',
      PendingFluidTicks: 'list',
    });
    expect(plain(written.value.get('Position')!)).toEqual({ x: 0, y: 0, z: 0 });
    expect(plain(written.value.get('Size')!)).toEqual({ x: 7, y: 5, z: 3 });
  });

  it('names the region "Unnamed" when the build has no name', () => {
    const root = readNbt(writeLitematic(schematicOf(volumeOf(2, 2, 2, states(2)), { name: '' }), options)).root;
    expect([...getCompound(root, 'Regions')!.value.keys()]).toEqual(['Unnamed']);
    expect(plain(getCompound(root, 'Metadata')!)).toMatchObject({ Name: 'Unnamed' });
  });

  it('writes the palette with Name and Properties on every target, air first', () => {
    const stairs = stateId('oak_stairs', { facing: 'east', half: 'top' });
    const volume = new Volume(2, 1, 1);
    volume.set(1, 0, 0, stairs);
    for (const target of [NEW_KEYS, { id: '1.20.4', dataVersion: 3700 }]) {
      const root = readNbt(writeLitematic(schematicOf(volume), { target, now: NOW })).root;
      const palette = plain(getCompound(getCompound(root, 'Regions'), 'Test build')!.value.get('BlockStatePalette')!);
      expect(palette).toEqual([
        { Name: 'minecraft:air' },
        {
          Name: 'minecraft:oak_stairs',
          Properties: { facing: 'east', half: 'top', shape: 'straight', waterlogged: 'false' },
        },
      ]);
    }
  });

  it('packs with at least 2 bits and as many longs as the bits need', () => {
    const longs = (volume: Volume) => {
      const root = readNbt(writeLitematic(schematicOf(volume), options)).root;
      return (plain(getCompound(getCompound(root, 'Regions'), 'Test build')!.value.get('BlockStates')!) as bigint[]).length;
    };
    expect(longs(volumeOf(3, 3, 3, states(1)))).toBe(1); // 27 cells of 2 bits
    expect(longs(volumeOf(4, 4, 4, states(3)))).toBe(2); // 64 cells of 2 bits, ending exactly on a long
    expect(longs(volumeOf(7, 5, 3, states(24)))).toBe(9); // 105 cells of 5 bits = 525 bits
    expect(longs(volumeOf(9, 7, 5, states(40)))).toBe(30); // 315 cells of 6 bits = 1890 bits
  });

  it('writes tile entities with their position in the region', () => {
    const volume = new Volume(3, 4, 5);
    volume.set(2, 1, 3, stateId('chest'));
    const data = chestData();
    volume.blockEntities.set(volume.index(2, 1, 3), data);
    const root = readNbt(writeLitematic(schematicOf(volume), options)).root;
    const tiles = plain(getCompound(getCompound(root, 'Regions'), 'Test build')!.value.get('TileEntities')!);
    expect(tiles).toEqual([{ x: 2, y: 1, z: 3, id: 'minecraft:chest', Items: [{ Slot: 0, id: 'minecraft:diamond', count: 3 }] }]);
    expect([...data.value.keys()]).toEqual(['id', 'Items']);
  });

  it('refuses a build without blocks', () => {
    expect(() => writeLitematic(schematicOf(new Volume(0, 0, 0)), options)).toThrow('There are no blocks to export');
    expect(() => writeLitematic(schematicOf(new Volume(4, 4, 4)), options)).toThrow('There are no blocks to export');
  });
});

describe('round trip', () => {
  it.each([
    ['2 bits', 3, 3, 3, 1],
    ['5 bits, 525 bits in all', 7, 5, 3, 24],
    ['6 bits, 1890 bits in all', 9, 7, 5, 40],
    ['9 bits', 12, 9, 11, 300],
  ])('keeps every block (%s)', (_, sx, sy, sz, count) => {
    const volume = volumeOf(sx, sy, sz, states(count, sx));
    const read = readLitematic(writeLitematic(schematicOf(volume, { createdAt: 5 }), options));
    expect(read.volume.size).toEqual([sx, sy, sz]);
    expect(read.volume.data).toEqual(volume.data);
    expect(read).toMatchObject({
      name: 'Test build',
      author: 'Tester',
      description: 'A build for the tests',
      dataVersion: 5136,
      origin: [0, 0, 0],
      createdAt: 5,
      modifiedAt: NOW,
      warnings: [],
    });
  });

  it('keeps block entity data', () => {
    const volume = volumeOf(4, 3, 5, states(10));
    volume.set(1, 2, 4, stateId('chest'));
    volume.blockEntities.set(volume.index(1, 2, 4), chestData());
    const read = readLitematic(writeLitematic(schematicOf(volume), options));
    expect([...read.volume.blockEntities.keys()]).toEqual([volume.index(1, 2, 4)]);
    expect(plain(read.volume.blockEntities.get(volume.index(1, 2, 4))!)).toEqual(plain(chestData()));
  });
});

describe('reading', () => {
  it('reads palettes written with id and properties', () => {
    const palette = [
      nbt.compound({ id: nbt.string('minecraft:air') }),
      nbt.compound({ id: nbt.string('minecraft:oak_log'), properties: nbt.compound({ axis: nbt.string('z') }) }),
    ];
    const read = readLitematic(litematic({ a: region([0, 0, 0], [2, 1, 1], palette, [1, 0]) }));
    expect(blocksOf(read.volume)).toEqual({ '0,0,0': 'minecraft:oak_log[axis=z]' });
  });

  it('counts a region with negative sizes down from its position', () => {
    // Size -2,1,-3 at 5,0,5 covers x 4..5 and z 3..5; cell 0 is the lowest corner 4,0,3.
    const palette = [named('minecraft:air'), named('minecraft:stone'), named('minecraft:dirt')];
    const read = readLitematic(litematic({ a: region([5, 0, 5], [-2, 1, -3], palette, [1, 0, 0, 0, 0, 2]) }));
    expect(read.volume.size).toEqual([2, 1, 3]);
    expect(read.origin).toEqual([4, 0, 3]);
    expect(blocksOf(read.volume)).toEqual({ '0,0,0': 'minecraft:stone', '1,0,2': 'minecraft:dirt' });
  });

  it('lets a later region overwrite an earlier one, except with air', () => {
    const palette = [named('minecraft:air'), named('minecraft:stone'), named('minecraft:dirt')];
    const chest = [named('minecraft:air'), named('minecraft:chest')];
    const tile = nbt.compound({ id: nbt.string('minecraft:chest'), x: nbt.int(1), y: nbt.int(0), z: nbt.int(0) });
    const read = readLitematic(
      litematic({
        first: region([0, 0, 0], [3, 1, 1], chest, [0, 1, 1], { TileEntities: [tile, recomposeAt(tile, 2)] }),
        second: region([1, 0, 0], [3, 1, 1], palette, [2, 0, 1]),
      }),
    );
    expect(read.volume.size).toEqual([4, 1, 1]);
    expect(blocksOf(read.volume)).toEqual({
      '1,0,0': 'minecraft:dirt',
      '2,0,0': 'minecraft:chest[facing=north,type=single,waterlogged=false]',
      '3,0,0': 'minecraft:stone',
    });
    // The chest that was overwritten loses its data; the one under the second region's air keeps it.
    expect([...read.volume.blockEntities.keys()]).toEqual([2]);
  });

  it('warns about entities, which are not kept', () => {
    const palette = [named('minecraft:air'), named('minecraft:stone')];
    const entity = nbt.compound({ id: nbt.string('minecraft:pig') });
    const one = readLitematic(litematic({ a: region([0, 0, 0], [1, 1, 1], palette, [1], { Entities: [entity] }) }));
    expect(one.warnings).toEqual(['1 entity was not imported']);
    const many = readLitematic(
      litematic({
        a: region([0, 0, 0], [1, 1, 1], palette, [1], { Entities: [entity, entity] }),
        b: region([1, 0, 0], [1, 1, 1], palette, [1], { Entities: new Array(10).fill(entity) }),
      }),
    );
    expect(many.warnings).toEqual(['12 entities were not imported']);
  });

  it('turns the preview picture into a PNG', () => {
    const meta = nbt.compound({ PreviewImageData: nbt.intArray([0xffff0000 | 0, 0xff00ff00 | 0, 0xff0000ff | 0, 0x80ffffff | 0]) });
    const palette = [named('minecraft:air'), named('minecraft:stone')];
    const png = readLitematic(litematic({ a: region([0, 0, 0], [1, 1, 1], palette, [1]) }, meta)).thumbnail!;
    expect(Array.from(png.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
    expect([view.getUint32(16), view.getUint32(20)]).toEqual([2, 2]);
    // IHDR is 25 bytes after the signature; the IDAT data follows its own 8-byte chunk header.
    const idat = png.subarray(8 + 25 + 8, 8 + 25 + 8 + view.getUint32(8 + 25));
    expect(Array.from(inflateSync(idat))).toEqual([
      0, 255, 0, 0, 255, 0, 255, 0, 255,
      0, 0, 0, 255, 255, 255, 255, 255, 128,
    ]);
  });

  it('reads a palette index outside the palette as air and says so', () => {
    const palette = [named('minecraft:air'), named('minecraft:stone'), named('minecraft:dirt')];
    const read = readLitematic(litematic({ a: region([0, 0, 0], [3, 1, 1], palette, [1, 3, 2]) }));
    expect(blocksOf(read.volume)).toEqual({ '0,0,0': 'minecraft:stone', '2,0,0': 'minecraft:dirt' });
    expect(read.warnings).toEqual(['1 block had damaged data and was left out']);
  });

  it('refuses a region with less block data than its size needs', () => {
    const palette = [named('minecraft:air'), named('minecraft:stone')];
    const short = region([0, 0, 0], [8, 8, 8], palette, [1, 1, 1]);
    expect(() => readLitematic(litematic({ a: short }))).toThrow('region "a" has less block data than its size needs');
  });

  it('refuses sizes that are too large before allocating anything', () => {
    const palette = [named('minecraft:air'), named('minecraft:stone')];
    expect(() => readLitematic(litematic({ a: region([0, 0, 0], [2000, 2000, 2000], palette, [1]) }))).toThrow('too large');
    // Two small regions very far apart make a huge box as well.
    const far = { a: region([0, 0, 0], [1, 1, 1], palette, [1]), b: region([2_000_000_000, 0, 2_000_000_000], [1, 1, 1], palette, [1]) };
    expect(() => readLitematic(litematic(far))).toThrow('too large');
  });

  it('refuses NBT without regions', () => {
    expect(() => readLitematic(writeNbtGzip(nbt.compound({ Version: nbt.int(7) })))).toThrow('not a Litematica schematic');
  });
});

/** The same tile entity at another x. */
function recomposeAt(tile: NbtCompound, x: number): NbtCompound {
  const copy = nbt.compound(Object.fromEntries(tile.value));
  copy.value.set('x', nbt.int(x));
  return copy;
}
