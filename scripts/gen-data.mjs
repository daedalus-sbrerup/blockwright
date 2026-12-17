// Regenerates the block data in src/data from the mcmeta mirror of Minecraft's data reports.
//
//   node scripts/gen-data.mjs [version]        (default: the newest release)
//
// Writes:
//   blocks.json    every block with its properties and default values
//   colors.json    one representative colour per block (average of its main texture)
//   versions.json  the releases the editor can export for, with their data versions,
//                  and for each block added after the oldest of them: the release it arrived in
//
// Only facts derived from the game data are stored here; textures and models are not.

import { inflateSync } from 'node:zlib';
import { writeFile, mkdir } from 'node:fs/promises';

const MIRROR = 'https://raw.githubusercontent.com/misode/mcmeta';
const OLDEST_TARGET = '1.18.2';
const OUT = new URL('../src/data/', import.meta.url);

async function getJson(ref, path) {
  const res = await fetch(`${MIRROR}/${ref}/${path}`);
  if (!res.ok) throw new Error(`${res.status} for ${ref}/${path}`);
  return res.json();
}

async function getBytes(ref, path) {
  const res = await fetch(`${MIRROR}/${ref}/${path}`);
  if (!res.ok) throw new Error(`${res.status} for ${ref}/${path}`);
  return new Uint8Array(await res.arrayBuffer());
}

/** Minimal PNG decoder: 8-bit RGBA or RGB, not interlaced. Returns RGBA bytes. */
function decodePng(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let off = 8;
  let width = 0;
  let height = 0;
  let colorType = 0;
  const idat = [];
  while (off < bytes.length) {
    const len = view.getUint32(off);
    const type = String.fromCharCode(...bytes.subarray(off + 4, off + 8));
    const data = bytes.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = view.getUint32(off + 8);
      height = view.getUint32(off + 12);
      const depth = data[8];
      colorType = data[9];
      if (depth !== 8 || (colorType !== 6 && colorType !== 2) || data[12] !== 0) {
        throw new Error(`unsupported PNG (depth ${depth}, colour type ${colorType}, interlace ${data[12]})`);
      }
    } else if (type === 'IDAT') {
      idat.push(data);
    }
    off += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idat));
  const bpp = colorType === 6 ? 4 : 3;
  const stride = width * bpp;
  const out = new Uint8Array(width * height * 4);
  const prev = new Uint8Array(stride);
  const cur = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let i = 0; i < stride; i++) {
      const a = i >= bpp ? cur[i - bpp] : 0;
      const b = prev[i];
      const c = i >= bpp ? prev[i - bpp] : 0;
      let v = line[i];
      if (filter === 1) v += a;
      else if (filter === 2) v += b;
      else if (filter === 3) v += (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      }
      cur[i] = v & 255;
    }
    for (let x = 0; x < width; x++) {
      out[(y * width + x) * 4] = cur[x * bpp];
      out[(y * width + x) * 4 + 1] = cur[x * bpp + 1];
      out[(y * width + x) * 4 + 2] = cur[x * bpp + 2];
      out[(y * width + x) * 4 + 3] = bpp === 4 ? cur[x * bpp + 3] : 255;
    }
    prev.set(cur);
  }
  return { width, height, data: out };
}

const GRASS = [0x91, 0xbd, 0x59];
const FOLIAGE = [0x77, 0xab, 0x2f];
const TINTS = [
  [/^(grass_block|short_grass|tall_grass|fern|large_fern|potted_fern|sugar_cane|bush)$/, GRASS],
  [/^(oak|jungle|acacia|dark_oak|mangrove)_leaves$|^vine$/, FOLIAGE],
  [/^birch_leaves$/, [0x80, 0xa7, 0x55]],
  [/^spruce_leaves$/, [0x61, 0x99, 0x61]],
  [/^(water|bubble_column|water_cauldron)$/, [0x3f, 0x76, 0xe4]],
  [/^lily_pad$/, [0x20, 0x80, 0x30]],
];
const PREFER_TOP = /^(grass_block|mycelium|podzol|dirt_path|farmland|.*_nylium)$/;
const KEY_ORDER = ['all', 'side', 'top', 'texture', 'cross', 'plant', 'front', 'end', 'wall', 'particle'];

function firstModel(def, defaults) {
  if (def.variants) {
    for (const [key, value] of Object.entries(def.variants)) {
      const ok = key === '' || key.split(',').every((kv) => {
        const [k, v] = kv.split('=');
        return defaults[k] === undefined || defaults[k] === v;
      });
      if (ok) return (Array.isArray(value) ? value[0] : value).model;
    }
  }
  if (def.multipart) {
    const apply = def.multipart[0].apply;
    return (Array.isArray(apply) ? apply[0] : apply).model;
  }
  return undefined;
}

function resolveTextures(models, modelId) {
  const textures = {};
  let id = modelId;
  for (let depth = 0; id && depth < 32; depth++) {
    const model = models[id.replace(/^minecraft:/, '')];
    if (!model) break;
    for (const [k, v] of Object.entries(model.textures ?? {})) if (!(k in textures)) textures[k] = v;
    id = model.parent;
  }
  const resolve = (v, depth = 0) => {
    if (v && typeof v === 'object') v = v.sprite; // newer models: { sprite, force_translucent }
    if (typeof v !== 'string') return undefined;
    if (v.startsWith('#')) return depth > 16 ? undefined : resolve(textures[v.slice(1)], depth + 1);
    return v.replace(/^minecraft:/, '');
  };
  const out = {};
  for (const k of Object.keys(textures)) {
    const r = resolve(textures[k]);
    if (r) out[k] = r;
  }
  return out;
}

function averageColor(png, rect) {
  const [x0, y0, w, h0] = rect;
  const h = h0 > w && h0 % w === 0 ? w : h0; // animated strip: first frame only
  let r = 0;
  let g = 0;
  let b = 0;
  let total = 0;
  for (let y = y0; y < y0 + h; y++) {
    for (let x = x0; x < x0 + w; x++) {
      const i = (y * png.width + x) * 4;
      const a = png.data[i + 3];
      r += png.data[i] * a;
      g += png.data[i + 1] * a;
      b += png.data[i + 2] * a;
      total += a;
    }
  }
  if (total === 0) return undefined;
  return [r / total, g / total, b / total];
}

async function main() {
  const versionsAll = await getJson('summary', 'versions/data.min.json');
  const releases = versionsAll.filter((v) => v.type === 'release');
  const version = process.argv[2] ?? releases[0].id;
  const current = releases.find((v) => v.id === version);
  if (!current) throw new Error(`unknown release ${version}`);
  const oldestIndex = releases.findIndex((v) => v.id === OLDEST_TARGET);
  const targets = releases.slice(releases.indexOf(current), oldestIndex + 1);
  console.log(`block data for ${version} (data version ${current.data_version}); ${targets.length} export targets`);

  const [blocks, blockDefs, models, atlasMap, atlasPng] = await Promise.all([
    getJson(`${version}-summary`, 'blocks/data.min.json'),
    getJson(`${version}-summary`, 'assets/block_definition/data.min.json'),
    getJson(`${version}-summary`, 'assets/model/data.min.json'),
    getJson(`${version}-atlas`, 'blocks/data.min.json'),
    getBytes(`${version}-atlas`, 'blocks/atlas.png'),
  ]);

  // The release each block first appears in, for blocks newer than the oldest target.
  const since = {};
  let known = null;
  for (const target of [...targets].reverse()) {
    let names;
    try {
      names = await getJson(`${target.id}-registries`, 'block/data.min.json');
    } catch (err) {
      console.warn(`  no registry for ${target.id}: ${err.message}`);
      continue;
    }
    if (known) {
      for (const name of names) if (!known.has(name) && blocks[name]) since[name] = target.id;
    }
    known = known ?? new Set();
    for (const name of names) known.add(name);
  }

  const png = decodePng(atlasPng);
  const colors = {};
  let missing = 0;
  for (const [name, [, defaults]] of Object.entries(blocks)) {
    const def = blockDefs[name];
    const modelId = def && firstModel(def, defaults);
    const textures = modelId ? resolveTextures(models, modelId) : {};
    const order = PREFER_TOP.test(name) ? ['top', ...KEY_ORDER] : KEY_ORDER;
    const candidates = [...order.map((k) => textures[k]), ...Object.values(textures)].filter(Boolean);
    let color;
    for (const tex of candidates) {
      const rect = atlasMap[tex];
      if (rect) color = averageColor(png, rect);
      if (color) break;
    }
    if (!color) {
      missing++;
      continue;
    }
    const tint = TINTS.find(([re]) => re.test(name));
    if (tint) color = color.map((c, i) => (c * tint[1][i]) / 255);
    colors[name] = (Math.round(color[0]) << 16) | (Math.round(color[1]) << 8) | Math.round(color[2]);
  }
  console.log(`colours for ${Object.keys(colors).length} blocks (${missing} without a texture)`);

  await mkdir(OUT, { recursive: true });
  const write = (name, value) => writeFile(new URL(name, OUT), JSON.stringify(value) + '\n');
  await write('blocks.json', blocks);
  await write('colors.json', colors);
  await write('versions.json', {
    version,
    dataVersion: current.data_version,
    targets: targets.map((v) => ({ id: v.id, dataVersion: v.data_version })),
    since,
  });
  console.log('wrote blocks.json, colors.json, versions.json');
}

await main();
