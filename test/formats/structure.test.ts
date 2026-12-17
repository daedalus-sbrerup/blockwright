import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { stateId } from '../../src/core/blocks';
import { getCompoundList, isGzip, nbt, readNbt, writeNbtGzip, type NbtCompound, type NbtTag } from '../../src/core/nbt';
import { Volume } from '../../src/core/volume';
import { readStructure, writeStructure } from '../../src/formats/structure';
import { blocksOf, chestData, NEW_KEYS, NOW, OLD_KEYS, plain, REFERENCE_DIR, schematicOf, states, typesOf, volumeOf, type Plain } from './helpers';

const ints = (...values: number[]) => nbt.list('int', values.map((v) => nbt.int(v)));
const named = (name: string) => nbt.compound({ Name: nbt.string(name) });
const block = (x: number, y: number, z: number, state: number, data?: NbtCompound) =>
  nbt.compound({ pos: ints(x, y, z), state: nbt.int(state), nbt: data });

function structure(size: number[], palette: NbtCompound[], blocks: NbtCompound[], more: Record<string, NbtTag> = {}): Uint8Array {
  return writeNbtGzip(
    nbt.compound({
      DataVersion: nbt.int(4189),
      size: ints(...size),
      palette: nbt.list('compound', palette),
      blocks: nbt.list('compound', blocks),
      entities: nbt.list('compound', []),
      ...more,
    }),
  );
}

describe('structure files saved by the game', () => {
  const dir = `${REFERENCE_DIR}/vanilla`;
  const read = (name: string) => readStructure(new Uint8Array(readFileSync(`${dir}/${name}`)));

  it.skipIf(!existsSync(dir))('reads the same blocks from a file with id/properties and one with Name/Properties', () => {
    const newer = read('v-26.4.nbt');
    const older = read('v-1.21.11.nbt');
    expect(newer.dataVersion).toBe(5136);
    expect(older.dataVersion).toBe(4671);
    expect(newer.volume.size).toEqual([7, 7, 7]);
    expect(newer.volume.count()).toBe(153);
    expect(blocksOf(newer.volume)).toEqual(blocksOf(older.volume));
    expect(newer.volume.data).toEqual(older.volume.data);
    expect(newer.warnings).toEqual([]);
    expect(older.warnings).toEqual([]);
  });

  it.skipIf(!existsSync(dir))('reads the block entity data of a jigsaw block', () => {
    const { volume } = read('v-26.4.nbt');
    const data = plain(volume.blockEntities.get(volume.index(0, 0, 3))!) as Record<string, Plain>;
    expect(blocksOf(volume)['0,0,3']).toMatch(/^minecraft:jigsaw\[/);
    expect(data.id).toBe('minecraft:jigsaw');
    expect(Object.keys(data).sort()).toEqual(['final_state', 'id', 'joint', 'name', 'pool', 'target']);
  });

  it.skipIf(!existsSync(dir))('writes a file shaped like the game writes it', () => {
    // The same keys and tag types as the game's own file for the same version: at the root, in a
    // block with and without block entity data, and in the palette.
    const shape = (bytes: Uint8Array) => {
      const root = readNbt(bytes).root;
      const blocks = getCompoundList(root, 'blocks');
      return {
        root: typesOf(root),
        block: typesOf(blocks.find((b) => !b.value.has('nbt'))!),
        blockWithData: typesOf(blocks.find((b) => b.value.has('nbt'))!),
        paletteKeys: [...new Set(getCompoundList(root, 'palette').flatMap((entry) => [...entry.value.keys()]))].sort(),
      };
    };
    const files = [
      ['v-26.4.nbt', NEW_KEYS, ['id', 'properties']],
      ['v-1.21.11.nbt', { id: '1.21.11', dataVersion: 4671 }, ['Name', 'Properties']],
    ] as const;
    for (const [file, target, paletteKeys] of files) {
      const original = new Uint8Array(readFileSync(`${dir}/${file}`));
      const written = writeStructure(read(file), { target, now: NOW });
      expect(shape(original).paletteKeys).toEqual(paletteKeys);
      expect(shape(written)).toEqual(shape(original));
      expect(readStructure(written).volume.data).toEqual(read(file).volume.data);
    }
  });
});

describe('writing', () => {
  const volume = new Volume(3, 2, 2);
  volume.set(0, 0, 0, stateId('stone'));
  volume.set(2, 1, 1, stateId('oak_log', { axis: 'x' }));
  volume.set(1, 0, 1, stateId('chest'));
  const data = chestData();
  volume.blockEntities.set(volume.index(1, 0, 1), data);

  it('writes gzip-compressed NBT with an unnamed root', () => {
    const bytes = writeStructure(schematicOf(volume), { target: NEW_KEYS });
    expect(isGzip(bytes)).toBe(true);
    expect(readNbt(bytes).name).toBe('');
  });

  it('lists only the cells with a block and leaves air out of the palette', () => {
    const root = readNbt(writeStructure(schematicOf(volume), { target: NEW_KEYS })).root;
    expect(typesOf(root)).toEqual({ DataVersion: 'int', size: 'list', palette: 'list', blocks: 'list', entities: 'list' });
    expect(plain(root)).toEqual({
      DataVersion: 5136,
      size: [3, 2, 2],
      palette: [
        { id: 'minecraft:stone' },
        { id: 'minecraft:chest', properties: { type: 'single', facing: 'north', waterlogged: 'false' } },
        { id: 'minecraft:oak_log', properties: { axis: 'x' } },
      ],
      blocks: [
        { pos: [0, 0, 0], state: 0 },
        { pos: [1, 0, 1], state: 1, nbt: { id: 'minecraft:chest', Items: [{ Slot: 0, id: 'minecraft:diamond', count: 3 }] } },
        { pos: [2, 1, 1], state: 2 },
      ],
      entities: [],
    });
    expect([...data.value.keys()]).toEqual(['id', 'Items']);
  });

  it('writes id and properties from Minecraft 26.3 on, Name and Properties before', () => {
    const palette = (dataVersion: number) => (plain(readNbt(writeStructure(schematicOf(volume), { target: { id: 'x', dataVersion } })).root) as Record<string, Plain[]>).palette[2];
    expect(palette(5136)).toEqual({ id: 'minecraft:oak_log', properties: { axis: 'x' } });
    expect(palette(5023)).toEqual({ id: 'minecraft:oak_log', properties: { axis: 'x' } });
    expect(palette(4903)).toEqual({ Name: 'minecraft:oak_log', Properties: { axis: 'x' } });
    expect(palette(4189)).toEqual({ Name: 'minecraft:oak_log', Properties: { axis: 'x' } });
  });

  it('refuses a build without blocks', () => {
    expect(() => writeStructure(schematicOf(new Volume(0, 0, 0)), { target: NEW_KEYS })).toThrow('There are no blocks to export');
    expect(() => writeStructure(schematicOf(new Volume(2, 2, 2)), { target: NEW_KEYS })).toThrow('There are no blocks to export');
  });
});

describe('round trip', () => {
  it.each([
    ['id and properties', NEW_KEYS],
    ['Name and Properties', OLD_KEYS],
  ])('keeps every block and block entity (%s)', (_, target) => {
    const volume = volumeOf(7, 5, 3, states(24));
    volume.set(3, 4, 2, stateId('chest', { facing: 'west' }));
    volume.blockEntities.set(volume.index(3, 4, 2), chestData());
    const read = readStructure(writeStructure(schematicOf(volume), { target }));
    expect(read.volume.size).toEqual([7, 5, 3]);
    expect(read.volume.data).toEqual(volume.data);
    expect([...read.volume.blockEntities.keys()]).toEqual([volume.index(3, 4, 2)]);
    expect(plain(read.volume.blockEntities.get(volume.index(3, 4, 2))!)).toEqual(plain(chestData()));
    expect(read).toMatchObject({ name: '', author: '', description: '', dataVersion: target.dataVersion, warnings: [] });
  });

  it('keeps the size of a build with air around it', () => {
    const volume = new Volume(5, 5, 5);
    volume.set(2, 2, 2, stateId('stone'));
    const read = readStructure(writeStructure(schematicOf(volume), { target: NEW_KEYS }));
    expect(read.volume.size).toEqual([5, 5, 5]);
    expect(blocksOf(read.volume)).toEqual({ '2,2,2': 'minecraft:stone' });
  });
});

describe('reading', () => {
  it('reads the air the game lists as blocks', () => {
    const read = readStructure(structure([2, 1, 1], [named('minecraft:air'), named('minecraft:stone')], [block(0, 0, 0, 0), block(1, 0, 0, 1)]));
    expect(blocksOf(read.volume)).toEqual({ '1,0,0': 'minecraft:stone' });
    expect(read.warnings).toEqual([]);
  });

  it('uses the first palette of a file with several', () => {
    const bytes = writeNbtGzip(
      nbt.compound({
        DataVersion: nbt.int(4189),
        size: ints(1, 1, 1),
        palettes: nbt.list('list', [nbt.list('compound', [named('minecraft:stone')]), nbt.list('compound', [named('minecraft:dirt')])]),
        blocks: nbt.list('compound', [block(0, 0, 0, 0)]),
        entities: nbt.list('compound', []),
      }),
    );
    expect(blocksOf(readStructure(bytes).volume)).toEqual({ '0,0,0': 'minecraft:stone' });
  });

  it('takes a position out of block entity data and warns about entities', () => {
    const chest = nbt.compound({ id: nbt.string('minecraft:chest'), x: nbt.int(5), y: nbt.int(6), z: nbt.int(7) });
    const entities = nbt.list('compound', [nbt.compound({ nbt: nbt.compound() })]);
    const read = readStructure(structure([1, 1, 1], [named('minecraft:chest')], [block(0, 0, 0, 0, chest)], { entities }));
    expect(plain(read.volume.blockEntities.get(0)!)).toEqual({ id: 'minecraft:chest' });
    expect(read.warnings).toEqual(['1 entity was not imported']);
  });

  it('leaves out blocks with a position or state that cannot be right, and says so', () => {
    const palette = [named('minecraft:stone')];
    const blocks = [block(0, 0, 0, 0), block(5, 0, 0, 0), block(0, -1, 0, 0), block(1, 0, 0, 3), block(1, 0, 0, -1)];
    const read = readStructure(structure([2, 1, 1], palette, blocks));
    expect(blocksOf(read.volume)).toEqual({ '0,0,0': 'minecraft:stone' });
    expect(read.warnings).toEqual(['4 blocks had damaged data and were left out']);
  });

  it('refuses a size that is missing, negative or too large', () => {
    expect(() => readStructure(writeNbtGzip(nbt.compound({ palette: nbt.list('compound', []) })))).toThrow('does not give a size');
    expect(() => readStructure(structure([2, -1, 2], [], []))).toThrow('not valid');
    expect(() => readStructure(structure([800, 800, 801], [], []))).toThrow('too large');
  });
});
