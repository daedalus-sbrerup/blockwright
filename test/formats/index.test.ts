import { crc32, inflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { stateId } from '../../src/core/blocks';
import { nbt, writeNbt, writeNbtGzip } from '../../src/core/nbt';
import { Volume } from '../../src/core/volume';
import { detectFormat, exportSchematic, FORMATS, importSchematic, type FormatId } from '../../src/formats';
import { placeholderPng } from '../../src/formats/png';
import { blocksOf, chestData, fixture, NEW_KEYS, NOW, OLD_KEYS, plain, schematicOf, states, volumeOf } from './helpers';

const options = { target: NEW_KEYS, now: NOW };
const ALL: FormatId[] = ['litematic', 'axiom', 'sponge', 'structure'];
const UNKNOWN = 'This file is not a schematic the editor can read (.litematic, .bp, .schem, .nbt)';

describe('FORMATS', () => {
  it('lists the four formats with their extensions', () => {
    expect(FORMATS.map((f) => [f.id, f.extension])).toEqual([
      ['litematic', '.litematic'],
      ['axiom', '.bp'],
      ['sponge', '.schem'],
      ['structure', '.nbt'],
    ]);
    for (const format of FORMATS) {
      expect(format.label).not.toBe('');
      expect(format.description).not.toBe('');
    }
  });
});

describe('detectFormat', () => {
  const volume = volumeOf(4, 3, 5, states(8));
  const written = Object.fromEntries(ALL.map((format) => [format, exportSchematic(format, schematicOf(volume), options)])) as Record<FormatId, Uint8Array>;

  it.each(ALL)('recognises %s by its content, whatever the file is called', (format) => {
    expect(detectFormat('build.dat', written[format])).toBe(format);
    expect(detectFormat('build', written[format])).toBe(format);
    expect(detectFormat('build.litematic', written[format])).toBe(format);
    expect(detectFormat('build.nbt', written[format])).toBe(format);
  });

  it('recognises both versions of Sponge schematics', () => {
    expect(detectFormat('a.schem', exportSchematic('sponge', schematicOf(volume), { ...options, spongeVersion: 2 }))).toBe('sponge');
    expect(detectFormat('a.schem', exportSchematic('sponge', schematicOf(volume), { ...options, spongeVersion: 3 }))).toBe('sponge');
  });

  it('recognises files that other programs wrote', () => {
    expect(detectFormat('x', fixture('litemapy-two-regions.litematic'))).toBe('litematic');
    expect(detectFormat('x', fixture('mcschematic-5x4x3.schem'))).toBe('sponge');
  });

  it('lets the file name decide only between formats the content allows', () => {
    // Keys of a Litematica file and of a structure file in one compound.
    const both = writeNbtGzip(
      nbt.compound({
        Regions: nbt.compound(),
        size: nbt.list('int', [nbt.int(1), nbt.int(1), nbt.int(1)]),
        palette: nbt.list('compound', []),
        blocks: nbt.list('compound', []),
      }),
    );
    expect(detectFormat('a.litematic', both)).toBe('litematic');
    expect(detectFormat('a.nbt', both)).toBe('structure');
    expect(detectFormat('a.NBT', both)).toBe('structure');
    expect(detectFormat('a.schem', both)).toBe('litematic');
    expect(detectFormat('a', both)).toBe('litematic');
  });

  it('gives null for anything else', () => {
    expect(detectFormat('a.litematic', new Uint8Array(0))).toBeNull();
    expect(detectFormat('a.schem', Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]))).toBeNull();
    expect(detectFormat('a.nbt', writeNbtGzip(nbt.compound({ Data: nbt.compound() })))).toBeNull(); // a level.dat
    expect(detectFormat('a.bp', new TextEncoder().encode('not a blueprint'))).toBeNull();
    expect(detectFormat('a.bp', written.litematic.subarray(0, 40))).toBeNull();
  });
});

describe('importSchematic', () => {
  const volume = volumeOf(6, 4, 5, states(20));
  volume.set(2, 1, 3, stateId('chest'));
  volume.blockEntities.set(volume.index(2, 1, 3), chestData());

  it.each(ALL)('reads back what exportSchematic wrote as %s', (format) => {
    const bytes = exportSchematic(format, schematicOf(volume), options);
    const read = importSchematic(`build${FORMATS.find((f) => f.id === format)!.extension}`, bytes);
    expect(read.volume.size).toEqual([6, 4, 5]);
    expect(read.volume.data).toEqual(volume.data);
    expect(plain(read.volume.blockEntities.get(volume.index(2, 1, 3))!)).toEqual(plain(chestData()));
    expect(read.dataVersion).toBe(5136);
    expect(read.warnings).toEqual([]);
  });

  it('names a build after its file when the file has no name inside', () => {
    const bytes = exportSchematic('structure', schematicOf(volume), options);
    expect(importSchematic('My house.nbt', bytes).name).toBe('My house');
    expect(importSchematic('C:\\builds\\tower.v2.nbt', bytes).name).toBe('tower.v2');
    expect(importSchematic('folder/keep', bytes).name).toBe('keep');
    const named = exportSchematic('litematic', schematicOf(volume), options);
    expect(importSchematic('other.litematic', named).name).toBe('Test build');
  });

  it('reads the fixtures written by other programs', () => {
    expect(importSchematic('a.litematic', fixture('litemapy-two-regions.litematic')).volume.count()).toBe(28);
    expect(importSchematic('a.schem', fixture('mcschematic-5x4x3.schem')).volume.count()).toBe(48);
  });

  it('says so when the file is not a schematic', () => {
    expect(() => importSchematic('notes.txt', new TextEncoder().encode('hello'))).toThrow(UNKNOWN);
    expect(() => importSchematic('level.dat', writeNbtGzip(nbt.compound({ Data: nbt.compound() })))).toThrow(UNKNOWN);
    expect(() => importSchematic('empty', new Uint8Array(0))).toThrow(UNKNOWN);
  });

  it('says so when a file with a known extension is damaged', () => {
    const bytes = exportSchematic('litematic', schematicOf(volume), options);
    expect(() => importSchematic('build.litematic', bytes.subarray(0, bytes.length - 20))).toThrow('This .litematic file is damaged and cannot be read');
    expect(() => importSchematic('build.schem', Uint8Array.from([0x1f, 0x8b, 1, 2, 3]))).toThrow('This .schem file is damaged and cannot be read');
  });

  it('names the old MCEdit format, which it cannot read', () => {
    const legacy = writeNbtGzip(
      nbt.compound({
        Width: nbt.short(1),
        Height: nbt.short(1),
        Length: nbt.short(1),
        Materials: nbt.string('Alpha'),
        Blocks: nbt.byteArray(Uint8Array.from([1])),
        Data: nbt.byteArray(Uint8Array.from([0])),
      }),
      'Schematic',
    );
    expect(detectFormat('old.schematic', legacy)).toBeNull();
    expect(() => importSchematic('old.schematic', legacy)).toThrow('old MCEdit format');
  });

  it('says so when a file has no blocks', () => {
    const air = writeNbtGzip(
      nbt.compound({
        DataVersion: nbt.int(4189),
        size: nbt.list('int', [nbt.int(2), nbt.int(2), nbt.int(2)]),
        palette: nbt.list('compound', [nbt.compound({ Name: nbt.string('minecraft:air') })]),
        blocks: nbt.list('compound', [
          nbt.compound({ pos: nbt.list('int', [nbt.int(0), nbt.int(0), nbt.int(0)]), state: nbt.int(0) }),
        ]),
        entities: nbt.list('compound', []),
      }),
    );
    expect(() => importSchematic('air.nbt', air)).toThrow('There are no blocks in this file');
  });

  it('passes on a reader\'s own message', () => {
    const huge = writeNbtGzip(
      nbt.compound({
        size: nbt.list('int', [nbt.int(800), nbt.int(800), nbt.int(801)]),
        palette: nbt.list('compound', []),
        blocks: nbt.list('compound', []),
      }),
    );
    expect(() => importSchematic('huge.nbt', huge)).toThrow('The build is too large to open: 800 × 800 × 801 blocks is more than 512 million cells');
  });

  it('always throws an Error with a message, also for input that breaks a reader', () => {
    // A blueprint whose three parts are there but hold nonsense.
    const header = writeNbt(nbt.compound());
    const bytes = new Uint8Array(4 + 4 + header.length + 4 + 4 + 3);
    bytes.set([0x0a, 0xe5, 0xbb, 0x36]);
    new DataView(bytes.buffer).setInt32(4, header.length);
    bytes.set(header, 8);
    new DataView(bytes.buffer).setInt32(8 + header.length + 4, 3);
    bytes.set([9, 9, 9], 8 + header.length + 8);
    let error: unknown;
    try {
      importSchematic('broken.bp', bytes);
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe('This blueprint is damaged: its block data cannot be read');
  });
});

describe('exportSchematic', () => {
  it.each(ALL)('refuses to write %s without blocks', (format) => {
    expect(() => exportSchematic(format, schematicOf(new Volume(0, 0, 0)), options)).toThrow('There are no blocks to export');
    expect(() => exportSchematic(format, schematicOf(new Volume(0, 5, 5)), options)).toThrow('There are no blocks to export');
    expect(() => exportSchematic(format, schematicOf(new Volume(3, 3, 3)), options)).toThrow('There are no blocks to export');
  });

  it.each(ALL)('writes the same bytes for the same build and time (%s)', (format) => {
    const volume = volumeOf(5, 5, 5, states(12));
    expect(exportSchematic(format, schematicOf(volume), options)).toEqual(exportSchematic(format, schematicOf(volume), options));
  });

  it.each(ALL)('writes every block state the build has, old key style included (%s)', (format) => {
    const volume = volumeOf(10, 10, 10, states(600, 4), 2, 0.1);
    const read = importSchematic('x', exportSchematic(format, schematicOf(volume), { target: OLD_KEYS, now: NOW }));
    expect(blocksOf(read.volume)).toEqual(blocksOf(volume));
  });

  it('does not change the build it writes', () => {
    const volume = volumeOf(4, 4, 4, states(6));
    volume.blockEntities.set(0, chestData());
    const before = volume.data.slice();
    for (const format of ALL) exportSchematic(format, schematicOf(volume), options);
    expect(volume.data).toEqual(before);
    expect(plain(volume.blockEntities.get(0)!)).toEqual(plain(chestData()));
  });
});

describe('the placeholder picture', () => {
  const png = placeholderPng();
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);

  it('is a PNG whose chunks have the right checksums', () => {
    expect(Array.from(png.subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const types: string[] = [];
    let pos = 8;
    while (pos < png.length) {
      const length = view.getUint32(pos);
      types.push(String.fromCharCode(...png.subarray(pos + 4, pos + 8)));
      expect(view.getUint32(pos + 8 + length)).toBe(crc32(png.subarray(pos + 4, pos + 8 + length)));
      pos += 12 + length;
    }
    expect(types).toEqual(['IHDR', 'IDAT', 'IEND']);
    expect(pos).toBe(png.length);
  });

  it('holds 96 rows of 96 opaque pixels', () => {
    expect([view.getUint32(16), view.getUint32(20), png[24], png[25]]).toEqual([96, 96, 8, 6]);
    const pixels = inflateSync(png.subarray(8 + 25 + 8, 8 + 25 + 8 + view.getUint32(8 + 25)));
    expect(pixels.length).toBe(96 * (1 + 96 * 4));
    expect(pixels[0]).toBe(0); // the first row's filter type
    expect(pixels[4]).toBe(255); // the first pixel's alpha
  });
});
