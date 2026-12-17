import { gzipSync } from 'fflate';
import { describe, expect, it } from 'vitest';
import { getCompound, getList, getNumber, getString, gunzipIfNeeded, nbt, readNbt, writeNbt, writeNbtGzip } from '../../src/core/nbt';

describe('NBT', () => {
  const sample = () =>
    nbt.compound({
      byte: nbt.byte(-5),
      flag: nbt.byte(true),
      short: nbt.short(-12345),
      int: nbt.int(0x7fffffff),
      long: nbt.long(-9007199254740993n),
      float: nbt.float(1.5),
      double: nbt.double(Math.PI),
      text: nbt.string('Blåbærgrød ☃ 🧱 \u0000 end'),
      bytes: nbt.byteArray(new Int8Array([-128, 0, 127])),
      ints: nbt.intArray([-1, 0, 1, 0x7fffffff]),
      longs: nbt.longArray(BigInt64Array.from([-1n, 0n, 0x7fffffffffffffffn])),
      list: nbt.list('compound', [nbt.compound({ x: nbt.int(1) }), nbt.compound({ x: nbt.int(2), name: nbt.string('two') })]),
      empty: nbt.list('int', []),
      nested: nbt.compound({ deeper: nbt.compound({ value: nbt.string('here') }) }),
    });

  it('reads back exactly what it wrote, plain and compressed', () => {
    for (const write of [writeNbt, writeNbtGzip]) {
      const file = readNbt(write(sample(), 'root'));
      expect(file.name).toBe('root');
      expect(file.root).toEqual(sample());
    }
  });

  it('writes the bytes the game expects for a small file', () => {
    const bytes = writeNbt(nbt.compound({ a: nbt.byte(1), s: nbt.string('é') }), '');
    // compound "", byte "a" = 1, string "s" = "é" (two bytes in modified UTF-8), end
    expect([...bytes]).toEqual([10, 0, 0, 1, 0, 1, 97, 1, 8, 0, 1, 115, 0, 2, 0xc3, 0xa9, 0]);
  });

  it('gives typed access with fallbacks', () => {
    const root = sample();
    expect(getNumber(root, 'int')).toBe(0x7fffffff);
    expect(getNumber(root, 'missing', 7)).toBe(7);
    expect(getString(root, 'text')).toContain('☃');
    expect(getString(getCompound(getCompound(root, 'nested'), 'deeper'), 'value')).toBe('here');
    expect(getList(root, 'list')).toHaveLength(2);
    expect(getList(root, 'missing')).toEqual([]);
  });

  it('refuses a file that unpacks to more than the limit, and unpacks one below it', () => {
    const zeros = gzipSync(new Uint8Array(4_000_000));
    expect(zeros.length).toBeLessThan(10_000);
    expect(() => gunzipIfNeeded(zeros, 1_000_000)).toThrow(/more data than the editor can hold/);
    expect(gunzipIfNeeded(zeros, 4_000_000)).toHaveLength(4_000_000);
    const plain = new Uint8Array([10, 0, 0, 0]);
    expect(gunzipIfNeeded(plain)).toBe(plain);
  });

  it('fails with an error on a file that is cut short', () => {
    const bytes = writeNbt(sample(), '');
    expect(() => readNbt(bytes.subarray(0, bytes.length - 20))).toThrow();
  });
});
