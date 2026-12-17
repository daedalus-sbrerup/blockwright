import { describe, expect, it } from 'vitest';
import {
  alignedLength,
  alignedReader,
  bitsFor,
  packAligned,
  packTight,
  tightLength,
  tightReader,
} from '../../src/formats/bits';
import { random } from './helpers';

// The same two layouts written with BigInt arithmetic, which is slow but hard to get wrong.
function referenceTight(values: number[], bits: number): bigint[] {
  let stream = 0n;
  values.forEach((v, i) => (stream |= BigInt(v) << BigInt(i * bits)));
  const longs: bigint[] = [];
  for (let i = 0; i < Math.ceil((values.length * bits) / 64); i++) longs.push(BigInt.asIntN(64, stream >> BigInt(i * 64)));
  return longs;
}

function referenceAligned(values: number[], bits: number): bigint[] {
  const perLong = Math.floor(64 / bits);
  const longs: bigint[] = [];
  for (let start = 0; start < values.length; start += perLong) {
    let long = 0n;
    for (let j = 0; j < perLong && start + j < values.length; j++) long |= BigInt(values[start + j]) << BigInt(j * bits);
    longs.push(BigInt.asIntN(64, long));
  }
  return longs;
}

function randomValues(count: number, bits: number, seed: number): number[] {
  const rand = random(seed);
  const limit = 2 ** bits;
  return Array.from({ length: count }, () => Math.floor(rand() * limit));
}

describe('bitsFor', () => {
  it('gives the bits for the highest palette index, with a minimum', () => {
    expect(bitsFor(0, 2)).toBe(2);
    expect(bitsFor(1, 2)).toBe(2);
    expect(bitsFor(4, 2)).toBe(2);
    expect(bitsFor(5, 2)).toBe(3);
    expect(bitsFor(16, 2)).toBe(4);
    expect(bitsFor(17, 2)).toBe(5);
    expect(bitsFor(1, 4)).toBe(4);
    expect(bitsFor(16, 4)).toBe(4);
    expect(bitsFor(17, 4)).toBe(5);
    expect(bitsFor(256, 4)).toBe(8);
    expect(bitsFor(257, 4)).toBe(9);
    expect(bitsFor(65536, 4)).toBe(16);
  });
});

describe('array lengths', () => {
  it('counts longs for tightly packed entries', () => {
    expect(tightLength(27, 2)).toBe(1);
    expect(tightLength(64, 2)).toBe(2);
    expect(tightLength(105, 5)).toBe(9); // 525 bits
    expect(tightLength(315, 6)).toBe(30); // 1890 bits
  });

  it('counts longs for aligned entries', () => {
    expect(alignedLength(4096, 4)).toBe(256);
    expect(alignedLength(4096, 5)).toBe(342); // 12 entries per long
    expect(alignedLength(4096, 6)).toBe(410); // 10 entries per long
    expect(alignedLength(4096, 15)).toBe(1024);
  });
});

describe('tight packing (Litematica)', () => {
  it('fills a long from its lowest bits', () => {
    expect(Array.from(packTight([1, 2, 3], 4))).toEqual([0x321n]);
  });

  it('lets an entry start in one long and end in the next', () => {
    // Thirteen 5-bit entries are 65 bits: the last entry has four bits in the first long and one in the second.
    const longs = packTight(new Array(13).fill(31), 5);
    expect(Array.from(longs)).toEqual([-1n, 1n]);
    const at = tightReader(longs, 5);
    for (let i = 0; i < 13; i++) expect(at(i)).toBe(31);
  });

  it('writes a set top bit as a negative long', () => {
    const values = new Array(16).fill(0);
    values[15] = 0xf;
    expect(Array.from(packTight(values, 4))).toEqual([-0x1000000000000000n]);
  });

  it('matches the BigInt reference for every width', () => {
    for (let bits = 1; bits <= 32; bits++) {
      const values = randomValues(203, bits, bits);
      const longs = packTight(values, bits);
      expect(Array.from(longs), `${bits} bits`).toEqual(referenceTight(values, bits));
      expect(longs.length).toBe(tightLength(values.length, bits));
      const at = tightReader(longs, bits);
      expect(values.map((_, i) => at(i)), `${bits} bits`).toEqual(values);
    }
  });

  it('reads longs it did not write', () => {
    const values = randomValues(100, 7, 5);
    const at = tightReader(BigInt64Array.from(referenceTight(values, 7)), 7);
    expect(values.map((_, i) => at(i))).toEqual(values);
  });

  it('maps values through a lookup table', () => {
    const lookup = new Uint32Array([0, 7, 3]);
    expect(Array.from(packTight(new Uint16Array([1, 2, 0, 1]), 4, lookup))).toEqual([0x7037n]);
  });
});

describe('aligned packing (chunk sections, Axiom)', () => {
  it('keeps every entry inside one long', () => {
    // Twelve 5-bit entries fill 60 bits; the thirteenth starts the next long.
    const longs = packAligned(new Array(13).fill(31), 5);
    expect(Array.from(longs)).toEqual([0x0fffffffffffffffn, 31n]);
  });

  it('reads a section saved by Axiom', () => {
    // First long of a section of pine_airy11.bp: 4 bits per entry, entry 0 is palette index 0, the rest 1.
    const at = alignedReader(BigInt64Array.of(1229782938247303440n), 4);
    expect(Array.from({ length: 16 }, (_, i) => at(i))).toEqual([0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
  });

  it('matches the BigInt reference for every width', () => {
    for (let bits = 1; bits <= 32; bits++) {
      const values = randomValues(203, bits, 100 + bits);
      const longs = packAligned(values, bits);
      expect(Array.from(longs), `${bits} bits`).toEqual(referenceAligned(values, bits));
      expect(longs.length).toBe(alignedLength(values.length, bits));
      const at = alignedReader(longs, bits);
      expect(values.map((_, i) => at(i)), `${bits} bits`).toEqual(values);
    }
  });

  it('packs a full section', () => {
    const values = randomValues(4096, 5, 9);
    const longs = packAligned(values, 5);
    expect(longs.length).toBe(342);
    const at = alignedReader(longs, 5);
    expect(values.map((_, i) => at(i))).toEqual(values);
  });
});

describe('edges', () => {
  it('reads 0 past the end of the array', () => {
    expect(tightReader(new BigInt64Array(1), 4)(1000)).toBe(0);
    expect(alignedReader(new BigInt64Array(1), 4)(1000)).toBe(0);
  });

  it('refuses widths it cannot pack', () => {
    expect(() => packTight([1], 0)).toThrow(RangeError);
    expect(() => packAligned([1], 33)).toThrow(RangeError);
    expect(() => tightReader(new BigInt64Array(1), 40)).toThrow(RangeError);
  });

  it('drops the bits of a value that does not fit', () => {
    expect(Array.from(packTight([0x1f], 4))).toEqual([0xfn]);
  });
});
