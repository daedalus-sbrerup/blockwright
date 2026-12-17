// The two ways palette indices are packed into arrays of 64-bit longs.
//
// Tight (Litematica): the array is one stream of bits, lowest bit of the first long first.
// Entry i takes bits i*bits to i*bits + bits - 1, so it may start in one long and end in the next.
//
// Aligned (vanilla chunk sections since 1.16, Axiom blueprints): every long holds
// floor(64 / bits) whole entries from its lowest bit up; the bits left over stay zero.
//
// Both are handled as 32-bit words (low word of each long first), which keeps the work per
// entry to plain number arithmetic. An entry is at most 32 bits wide, so it touches two words
// at most.

const LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

type Values = ArrayLike<number>;

/** Bits per entry for a palette of the given size: enough for its highest index, at least `minimum`. */
export function bitsFor(paletteSize: number, minimum: number): number {
  return Math.max(minimum, paletteSize > 1 ? 32 - Math.clz32(paletteSize - 1) : 0);
}

/** Number of longs that hold `count` tightly packed entries. */
export function tightLength(count: number, bits: number): number {
  return Math.ceil((count * bits) / 64);
}

/** Number of longs that hold `count` aligned entries. */
export function alignedLength(count: number, bits: number): number {
  return Math.ceil(count / Math.floor(64 / bits));
}

function checkBits(bits: number) {
  if (!Number.isInteger(bits) || bits < 1 || bits > 32) throw new RangeError(`Cannot pack entries of ${bits} bits`);
}

function maskOf(bits: number): number {
  return bits === 32 ? 0xffffffff : (1 << bits) - 1;
}

function toWords(longs: BigInt64Array): Uint32Array {
  if (LITTLE_ENDIAN) return new Uint32Array(longs.buffer, longs.byteOffset, longs.length * 2);
  const words = new Uint32Array(longs.length * 2);
  for (let i = 0; i < longs.length; i++) {
    const v = BigInt.asUintN(64, longs[i]);
    words[i * 2] = Number(v & 0xffffffffn);
    words[i * 2 + 1] = Number(v >> 32n);
  }
  return words;
}

function toLongs(words: Uint32Array): BigInt64Array {
  if (LITTLE_ENDIAN) return new BigInt64Array(words.buffer, words.byteOffset, words.length / 2);
  const longs = new BigInt64Array(words.length / 2);
  for (let i = 0; i < longs.length; i++) {
    longs[i] = BigInt.asIntN(64, (BigInt(words[i * 2 + 1]) << 32n) | BigInt(words[i * 2]));
  }
  return longs;
}

/** Writes a value (already masked to `bits`) at a bit position counted from the start of the array. */
function put(words: Uint32Array, bit: number, bits: number, value: number) {
  const w = Math.floor(bit / 32);
  const shift = bit % 32;
  words[w] |= value << shift;
  if (shift + bits > 32) words[w + 1] |= value >>> (32 - shift);
}

function take(words: Uint32Array, bit: number, bits: number, mask: number): number {
  const w = Math.floor(bit / 32);
  const shift = bit % 32;
  let value = words[w] >>> shift;
  if (shift + bits > 32) value |= words[w + 1] << (32 - shift);
  return (value & mask) >>> 0;
}

/**
 * Packs entries tightly. With a lookup table, entry i is `lookup[values[i]]`, which saves
 * building an array of palette indices first.
 */
export function packTight(values: Values, bits: number, lookup?: Values): BigInt64Array {
  checkBits(bits);
  const mask = maskOf(bits);
  const words = new Uint32Array(tightLength(values.length, bits) * 2);
  for (let i = 0; i < values.length; i++) {
    const value = (lookup ? lookup[values[i]] : values[i]) & mask;
    if (value !== 0) put(words, i * bits, bits, value);
  }
  return toLongs(words);
}

/** Packs entries so that none crosses from one long into the next. */
export function packAligned(values: Values, bits: number, lookup?: Values): BigInt64Array {
  checkBits(bits);
  const mask = maskOf(bits);
  const perLong = Math.floor(64 / bits);
  const words = new Uint32Array(alignedLength(values.length, bits) * 2);
  for (let i = 0; i < values.length; i++) {
    const value = (lookup ? lookup[values[i]] : values[i]) & mask;
    if (value !== 0) put(words, Math.floor(i / perLong) * 64 + (i % perLong) * bits, bits, value);
  }
  return toLongs(words);
}

/** A function that returns entry i of a tightly packed array (0 past its end). */
export function tightReader(longs: BigInt64Array, bits: number): (index: number) => number {
  checkBits(bits);
  const mask = maskOf(bits);
  const words = toWords(longs);
  return (index) => take(words, index * bits, bits, mask);
}

/** A function that returns entry i of an aligned array (0 past its end). */
export function alignedReader(longs: BigInt64Array, bits: number): (index: number) => number {
  checkBits(bits);
  const mask = maskOf(bits);
  const perLong = Math.floor(64 / bits);
  const words = toWords(longs);
  return (index) => take(words, Math.floor(index / perLong) * 64 + (index % perLong) * bits, bits, mask);
}
