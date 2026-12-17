// Named Binary Tag reading and writing (Java Edition, big-endian), with every tag type kept
// so that data passing through the editor (block entities) is written back unchanged.

import { Gunzip, gzipSync } from 'fflate';

export type NbtType =
  | 'end'
  | 'byte'
  | 'short'
  | 'int'
  | 'long'
  | 'float'
  | 'double'
  | 'byteArray'
  | 'string'
  | 'list'
  | 'compound'
  | 'intArray'
  | 'longArray';

const TYPE_IDS: NbtType[] = [
  'end',
  'byte',
  'short',
  'int',
  'long',
  'float',
  'double',
  'byteArray',
  'string',
  'list',
  'compound',
  'intArray',
  'longArray',
];
const ID_OF = new Map<NbtType, number>(TYPE_IDS.map((t, i) => [t, i]));

export type NbtByte = { type: 'byte'; value: number };
export type NbtShort = { type: 'short'; value: number };
export type NbtInt = { type: 'int'; value: number };
export type NbtLong = { type: 'long'; value: bigint };
export type NbtFloat = { type: 'float'; value: number };
export type NbtDouble = { type: 'double'; value: number };
export type NbtByteArray = { type: 'byteArray'; value: Int8Array };
export type NbtString = { type: 'string'; value: string };
export type NbtList = { type: 'list'; elementType: NbtType; value: NbtTag[] };
export type NbtCompound = { type: 'compound'; value: Map<string, NbtTag> };
export type NbtIntArray = { type: 'intArray'; value: Int32Array };
export type NbtLongArray = { type: 'longArray'; value: BigInt64Array };

export type NbtTag =
  | NbtByte
  | NbtShort
  | NbtInt
  | NbtLong
  | NbtFloat
  | NbtDouble
  | NbtByteArray
  | NbtString
  | NbtList
  | NbtCompound
  | NbtIntArray
  | NbtLongArray;

// ---------------------------------------------------------------- constructors

export const nbt = {
  byte: (value: number | boolean): NbtByte => ({ type: 'byte', value: typeof value === 'boolean' ? (value ? 1 : 0) : value }),
  short: (value: number): NbtShort => ({ type: 'short', value }),
  int: (value: number): NbtInt => ({ type: 'int', value }),
  long: (value: bigint | number): NbtLong => ({ type: 'long', value: BigInt(value) }),
  float: (value: number): NbtFloat => ({ type: 'float', value }),
  double: (value: number): NbtDouble => ({ type: 'double', value }),
  string: (value: string): NbtString => ({ type: 'string', value }),
  byteArray: (value: Int8Array | Uint8Array): NbtByteArray => ({
    type: 'byteArray',
    value: value instanceof Int8Array ? value : new Int8Array(value.buffer, value.byteOffset, value.byteLength),
  }),
  intArray: (value: Int32Array | number[]): NbtIntArray => ({
    type: 'intArray',
    value: value instanceof Int32Array ? value : Int32Array.from(value),
  }),
  longArray: (value: BigInt64Array): NbtLongArray => ({ type: 'longArray', value }),
  list: (elementType: NbtType, value: NbtTag[]): NbtList => ({
    type: 'list',
    elementType: value.length === 0 ? 'end' : elementType,
    value,
  }),
  /** A compound from an object; entries whose value is undefined are left out. */
  compound: (entries: Record<string, NbtTag | undefined> = {}): NbtCompound => {
    const value = new Map<string, NbtTag>();
    for (const [k, v] of Object.entries(entries)) if (v !== undefined) value.set(k, v);
    return { type: 'compound', value };
  },
};

// ---------------------------------------------------------------- accessors

export function get(tag: NbtCompound | undefined, key: string): NbtTag | undefined {
  return tag?.value.get(key);
}

/** Any numeric tag as a number (longs are converted), or the fallback. */
export function getNumber(tag: NbtCompound | undefined, key: string, fallback = 0): number {
  const t = tag?.value.get(key);
  if (!t) return fallback;
  switch (t.type) {
    case 'byte':
    case 'short':
    case 'int':
    case 'float':
    case 'double':
      return t.value;
    case 'long':
      return Number(t.value);
    default:
      return fallback;
  }
}

export function getString(tag: NbtCompound | undefined, key: string, fallback = ''): string {
  const t = tag?.value.get(key);
  return t?.type === 'string' ? t.value : fallback;
}

export function getCompound(tag: NbtCompound | undefined, key: string): NbtCompound | undefined {
  const t = tag?.value.get(key);
  return t?.type === 'compound' ? t : undefined;
}

export function getList(tag: NbtCompound | undefined, key: string): NbtTag[] {
  const t = tag?.value.get(key);
  return t?.type === 'list' ? t.value : [];
}

export function getCompoundList(tag: NbtCompound | undefined, key: string): NbtCompound[] {
  return getList(tag, key).filter((t): t is NbtCompound => t.type === 'compound');
}

/** Three numbers from a list tag, an int array, or a compound with x/y/z. */
export function getVec3(tag: NbtCompound | undefined, key: string): [number, number, number] | undefined {
  const t = tag?.value.get(key);
  if (!t) return undefined;
  if (t.type === 'intArray' && t.value.length >= 3) return [t.value[0], t.value[1], t.value[2]];
  if (t.type === 'list' && t.value.length >= 3) {
    const n = t.value.map((e) => ('value' in e && typeof e.value === 'number' ? e.value : 0));
    return [n[0], n[1], n[2]];
  }
  if (t.type === 'compound') return [getNumber(t, 'x'), getNumber(t, 'y'), getNumber(t, 'z')];
  return undefined;
}

export function cloneTag<T extends NbtTag>(tag: T): T {
  switch (tag.type) {
    case 'compound': {
      const value = new Map<string, NbtTag>();
      for (const [k, v] of tag.value) value.set(k, cloneTag(v));
      return { type: 'compound', value } as T;
    }
    case 'list':
      return { type: 'list', elementType: tag.elementType, value: tag.value.map(cloneTag) } as T;
    case 'byteArray':
      return { type: 'byteArray', value: tag.value.slice() } as T;
    case 'intArray':
      return { type: 'intArray', value: tag.value.slice() } as T;
    case 'longArray':
      return { type: 'longArray', value: tag.value.slice() } as T;
    default:
      return { ...tag };
  }
}

// ---------------------------------------------------------------- modified UTF-8

function decodeMutf8(bytes: Uint8Array): string {
  let ascii = true;
  for (let i = 0; i < bytes.length; i++) {
    if (bytes[i] >= 0x80 || bytes[i] === 0) {
      ascii = false;
      break;
    }
  }
  if (ascii) return String.fromCharCode(...(bytes.length < 4096 ? bytes : Array.from(bytes)));
  const units: number[] = [];
  let i = 0;
  while (i < bytes.length) {
    const a = bytes[i++];
    if (a < 0x80) units.push(a);
    else if ((a & 0xe0) === 0xc0) units.push(((a & 0x1f) << 6) | (bytes[i++] & 0x3f));
    else if ((a & 0xf0) === 0xe0) {
      const b = bytes[i++] & 0x3f;
      const c = bytes[i++] & 0x3f;
      units.push(((a & 0x0f) << 12) | (b << 6) | c);
    } else {
      // Not valid modified UTF-8 (a four-byte sequence): decode it as standard UTF-8.
      const b = bytes[i++] & 0x3f;
      const c = bytes[i++] & 0x3f;
      const d = bytes[i++] & 0x3f;
      const cp = (((a & 0x07) << 18) | (b << 12) | (c << 6) | d) - 0x10000;
      units.push(0xd800 + (cp >> 10), 0xdc00 + (cp & 0x3ff));
    }
  }
  let out = '';
  for (let j = 0; j < units.length; j += 8192) out += String.fromCharCode(...units.slice(j, j + 8192));
  return out;
}

function encodeMutf8(s: string): Uint8Array {
  let len = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    len += c >= 1 && c <= 0x7f ? 1 : c <= 0x7ff ? 2 : 3;
  }
  const out = new Uint8Array(len);
  let o = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c >= 1 && c <= 0x7f) out[o++] = c;
    else if (c <= 0x7ff) {
      out[o++] = 0xc0 | (c >> 6);
      out[o++] = 0x80 | (c & 0x3f);
    } else {
      out[o++] = 0xe0 | (c >> 12);
      out[o++] = 0x80 | ((c >> 6) & 0x3f);
      out[o++] = 0x80 | (c & 0x3f);
    }
  }
  return out;
}

// ---------------------------------------------------------------- reading

class Reader {
  private view: DataView;
  pos = 0;
  constructor(private bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  private need(n: number) {
    if (this.pos + n > this.bytes.length) throw new Error('NBT data ends unexpectedly');
  }
  i8() {
    this.need(1);
    return this.view.getInt8(this.pos++);
  }
  i16() {
    this.need(2);
    const v = this.view.getInt16(this.pos);
    this.pos += 2;
    return v;
  }
  u16() {
    this.need(2);
    const v = this.view.getUint16(this.pos);
    this.pos += 2;
    return v;
  }
  i32() {
    this.need(4);
    const v = this.view.getInt32(this.pos);
    this.pos += 4;
    return v;
  }
  i64() {
    this.need(8);
    const v = this.view.getBigInt64(this.pos);
    this.pos += 8;
    return v;
  }
  f32() {
    this.need(4);
    const v = this.view.getFloat32(this.pos);
    this.pos += 4;
    return v;
  }
  f64() {
    this.need(8);
    const v = this.view.getFloat64(this.pos);
    this.pos += 8;
    return v;
  }
  length() {
    const n = this.i32();
    if (n < 0) throw new Error('NBT array has a negative length');
    return n;
  }
  string() {
    const n = this.u16();
    this.need(n);
    const s = decodeMutf8(this.bytes.subarray(this.pos, this.pos + n));
    this.pos += n;
    return s;
  }
  payload(type: NbtType, depth: number): NbtTag {
    if (depth > 512) throw new Error('NBT data is nested too deeply');
    switch (type) {
      case 'byte':
        return { type, value: this.i8() };
      case 'short':
        return { type, value: this.i16() };
      case 'int':
        return { type, value: this.i32() };
      case 'long':
        return { type, value: this.i64() };
      case 'float':
        return { type, value: this.f32() };
      case 'double':
        return { type, value: this.f64() };
      case 'string':
        return { type, value: this.string() };
      case 'byteArray': {
        const n = this.length();
        this.need(n);
        const value = new Int8Array(n);
        value.set(new Int8Array(this.bytes.buffer, this.bytes.byteOffset + this.pos, n));
        this.pos += n;
        return { type, value };
      }
      case 'intArray': {
        const n = this.length();
        this.need(n * 4);
        const value = new Int32Array(n);
        for (let i = 0; i < n; i++) value[i] = this.view.getInt32(this.pos + i * 4);
        this.pos += n * 4;
        return { type, value };
      }
      case 'longArray': {
        const n = this.length();
        this.need(n * 8);
        const value = new BigInt64Array(n);
        for (let i = 0; i < n; i++) value[i] = this.view.getBigInt64(this.pos + i * 8);
        this.pos += n * 8;
        return { type, value };
      }
      case 'list': {
        const elementType = typeOf(this.i8());
        const n = this.length();
        const value: NbtTag[] = new Array(n);
        if (elementType === 'end' && n > 0) throw new Error('NBT list of end tags is not empty');
        for (let i = 0; i < n; i++) value[i] = this.payload(elementType, depth + 1);
        return { type, elementType, value };
      }
      case 'compound': {
        const value = new Map<string, NbtTag>();
        for (;;) {
          const t = typeOf(this.i8());
          if (t === 'end') break;
          const key = this.string();
          value.set(key, this.payload(t, depth + 1));
        }
        return { type, value };
      }
      default:
        throw new Error(`Unexpected NBT tag type ${type}`);
    }
  }
}

function typeOf(id: number): NbtType {
  const t = TYPE_IDS[id];
  if (!t) throw new Error(`Unknown NBT tag type ${id}`);
  return t;
}

export function isGzip(bytes: Uint8Array): boolean {
  return bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/** The most a compressed file may unpack to (1 GiB). A file past this is not a build but a way to run out of memory. */
export const MAX_UNPACKED_BYTES = 1 << 30;

/**
 * Unpacks gzip data, and returns other data as it is. Unpacking stops with an error as soon as
 * more than `limit` bytes have come out, so that a tiny file cannot fill the memory.
 */
export function gunzipIfNeeded(bytes: Uint8Array, limit = MAX_UNPACKED_BYTES): Uint8Array {
  if (!isGzip(bytes)) return bytes;
  const parts: Uint8Array[] = [];
  let total = 0;
  const stream = new Gunzip((chunk) => {
    total += chunk.length;
    if (total > limit) throw new Error('The file unpacks to more data than the editor can hold');
    parts.push(chunk);
  });
  const STEP = 1 << 18;
  for (let at = 0; at < bytes.length; at += STEP) stream.push(bytes.subarray(at, at + STEP), at + STEP >= bytes.length);
  if (parts.length === 1) return parts[0];
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

export interface NbtFile {
  name: string;
  root: NbtCompound;
  /** Bytes consumed from the (decompressed) input. */
  length: number;
}

/** Reads one named root compound. Gzip-compressed input is decompressed first. */
export function readNbt(input: Uint8Array): NbtFile {
  const bytes = gunzipIfNeeded(input);
  const r = new Reader(bytes);
  const type = typeOf(r.i8());
  if (type !== 'compound') throw new Error('NBT data does not start with a compound tag');
  const name = r.string();
  const root = r.payload('compound', 0) as NbtCompound;
  return { name, root, length: r.pos };
}

// ---------------------------------------------------------------- writing

class Writer {
  private buf = new Uint8Array(1 << 16);
  private view = new DataView(this.buf.buffer);
  private pos = 0;
  private grow(n: number) {
    if (this.pos + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.pos + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
    this.view = new DataView(next.buffer);
  }
  i8(v: number) {
    this.grow(1);
    this.view.setInt8(this.pos++, v);
  }
  i16(v: number) {
    this.grow(2);
    this.view.setInt16(this.pos, v);
    this.pos += 2;
  }
  i32(v: number) {
    this.grow(4);
    this.view.setInt32(this.pos, v);
    this.pos += 4;
  }
  string(s: string) {
    const bytes = encodeMutf8(s);
    if (bytes.length > 65535) throw new Error('NBT string is longer than 65535 bytes');
    this.grow(2 + bytes.length);
    this.view.setUint16(this.pos, bytes.length);
    this.buf.set(bytes, this.pos + 2);
    this.pos += 2 + bytes.length;
  }
  payload(tag: NbtTag) {
    switch (tag.type) {
      case 'byte':
        this.i8(tag.value);
        break;
      case 'short':
        this.i16(tag.value);
        break;
      case 'int':
        this.i32(tag.value);
        break;
      case 'long':
        this.grow(8);
        this.view.setBigInt64(this.pos, tag.value);
        this.pos += 8;
        break;
      case 'float':
        this.grow(4);
        this.view.setFloat32(this.pos, tag.value);
        this.pos += 4;
        break;
      case 'double':
        this.grow(8);
        this.view.setFloat64(this.pos, tag.value);
        this.pos += 8;
        break;
      case 'string':
        this.string(tag.value);
        break;
      case 'byteArray':
        this.i32(tag.value.length);
        this.grow(tag.value.length);
        this.buf.set(new Uint8Array(tag.value.buffer, tag.value.byteOffset, tag.value.length), this.pos);
        this.pos += tag.value.length;
        break;
      case 'intArray':
        this.i32(tag.value.length);
        this.grow(tag.value.length * 4);
        for (let i = 0; i < tag.value.length; i++) this.view.setInt32(this.pos + i * 4, tag.value[i]);
        this.pos += tag.value.length * 4;
        break;
      case 'longArray':
        this.i32(tag.value.length);
        this.grow(tag.value.length * 8);
        for (let i = 0; i < tag.value.length; i++) this.view.setBigInt64(this.pos + i * 8, tag.value[i]);
        this.pos += tag.value.length * 8;
        break;
      case 'list': {
        const elementType = tag.value.length === 0 ? 'end' : tag.value[0].type;
        this.i8(ID_OF.get(elementType)!);
        this.i32(tag.value.length);
        for (const el of tag.value) {
          if (el.type !== elementType) throw new Error('NBT list holds tags of different types');
          this.payload(el);
        }
        break;
      }
      case 'compound':
        for (const [key, value] of tag.value) {
          this.i8(ID_OF.get(value.type)!);
          this.string(key);
          this.payload(value);
        }
        this.i8(0);
        break;
    }
  }
  bytes(): Uint8Array {
    return this.buf.slice(0, this.pos);
  }
}

/** Writes a named root compound, uncompressed. */
export function writeNbt(root: NbtCompound, name = ''): Uint8Array {
  const w = new Writer();
  w.i8(10);
  w.string(name);
  w.payload(root);
  return w.bytes();
}

export function writeNbtGzip(root: NbtCompound, name = ''): Uint8Array {
  return gzipSync(writeNbt(root, name), { level: 6, mtime: 0 });
}

// ---------------------------------------------------------------- text form

function quote(s: string): string {
  return /^[A-Za-z0-9_.+-]+$/.test(s) ? s : JSON.stringify(s);
}

/** A readable, SNBT-like rendering for showing block entity data. Not meant to be parsed back. */
export function formatNbt(tag: NbtTag, indent = ''): string {
  const next = indent + '  ';
  switch (tag.type) {
    case 'byte':
      return `${tag.value}b`;
    case 'short':
      return `${tag.value}s`;
    case 'int':
      return `${tag.value}`;
    case 'long':
      return `${tag.value}L`;
    case 'float':
      return `${tag.value}f`;
    case 'double':
      return `${tag.value}d`;
    case 'string':
      return JSON.stringify(tag.value);
    case 'byteArray':
      return `[B; ${tag.value.length} bytes]`;
    case 'intArray':
      return tag.value.length <= 8 ? `[I; ${Array.from(tag.value).join(', ')}]` : `[I; ${tag.value.length} ints]`;
    case 'longArray':
      return `[L; ${tag.value.length} longs]`;
    case 'list':
      if (tag.value.length === 0) return '[]';
      return `[\n${tag.value.map((v) => next + formatNbt(v, next)).join(',\n')}\n${indent}]`;
    case 'compound':
      if (tag.value.size === 0) return '{}';
      return `{\n${[...tag.value].map(([k, v]) => `${next}${quote(k)}: ${formatNbt(v, next)}`).join(',\n')}\n${indent}}`;
  }
}
