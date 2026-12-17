// Block appearance data: block definitions, models and the texture atlas.
//
// The game's own models and textures are not part of this project. They are fetched at run time
// from the public mcmeta mirror of the game's assets and kept in the browser's cache. When that
// is not possible the editor falls back to plain coloured blocks.

import colorsJson from '../data/colors.json';
import { DATA_VERSION_ID } from '../core/blocks';

const MIRROR = 'https://raw.githubusercontent.com/misode/mcmeta';
const CACHE_NAME = 'blockwright-assets-v1';
const EXTRA_ROWS = 16; // rows of 16-pixel tiles appended below the atlas for generated tiles

export type TextureRef = string | { sprite: string; force_translucent?: boolean };

export interface ModelFace {
  texture: string;
  uv?: [number, number, number, number];
  cullface?: string;
  rotation?: number;
  tintindex?: number;
}

export interface ModelElement {
  from: [number, number, number];
  to: [number, number, number];
  rotation?: {
    origin: [number, number, number];
    axis?: 'x' | 'y' | 'z';
    angle?: number;
    rescale?: boolean;
    x?: number;
    y?: number;
    z?: number;
  };
  shade?: boolean;
  shade_direction_override?: string;
  light_emission?: number;
  faces: Record<string, ModelFace>;
}

export interface ModelJson {
  parent?: string;
  textures?: Record<string, TextureRef>;
  elements?: ModelElement[];
  ambientocclusion?: boolean;
}

export interface ModelVariant {
  model: string;
  x?: number;
  y?: number;
  z?: number;
  uvlock?: boolean;
  weight?: number;
}

export type WhenClause = { OR?: WhenClause[]; AND?: WhenClause[] } & Record<string, unknown>;

export interface BlockDefinition {
  variants?: Record<string, ModelVariant | ModelVariant[]>;
  multipart?: { when?: WhenClause; apply: ModelVariant | ModelVariant[] }[];
}

export interface Sprite {
  /** Normalised atlas coordinates of the first frame; v runs downwards. */
  u0: number;
  v0: number;
  u1: number;
  v1: number;
  /** Has fully transparent pixels. */
  cutout: boolean;
  /** Is mostly made of partly transparent pixels. */
  translucent: boolean;
}

const COLORS = colorsJson as Record<string, number>;

export function blockColor(block: string): number {
  return COLORS[block] ?? 0x9a9aa3;
}

export class Assets {
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  private ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  private sprites = new Map<string, Sprite>();
  private pixels: Uint8ClampedArray | null = null;
  private atlasHeight: number;
  private nextExtra = 0;
  /** Bumped when a generated tile is drawn, so the GPU texture can be refreshed. */
  textureVersion = 0;

  constructor(
    readonly version: string,
    readonly blockDefs: Record<string, BlockDefinition>,
    readonly models: Record<string, ModelJson>,
    private rects: Record<string, [number, number, number, number]>,
    image: CanvasImageSource | null,
    width: number,
    height: number,
    /** True when the game's assets could not be loaded and blocks are drawn as plain colours. */
    readonly fallback: boolean,
  ) {
    this.atlasHeight = height;
    const totalHeight = height + EXTRA_ROWS * 16;
    this.canvas =
      typeof OffscreenCanvas !== 'undefined'
        ? new OffscreenCanvas(width, totalHeight)
        : Object.assign(document.createElement('canvas'), { width, height: totalHeight });
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D;
    this.ctx.imageSmoothingEnabled = false;
    if (image) this.ctx.drawImage(image, 0, 0);
    this.missing = this.makeTile('missing', (ctx, x, y) => {
      ctx.fillStyle = '#f800f8';
      ctx.fillRect(x, y, 16, 16);
      ctx.fillStyle = '#000000';
      ctx.fillRect(x, y, 8, 8);
      ctx.fillRect(x + 8, y + 8, 8, 8);
    });
    this.white = this.makeTile('white', (ctx, x, y) => {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(x, y, 16, 16);
    });
  }

  readonly missing: Sprite;
  readonly white: Sprite;

  get width(): number {
    return this.canvas.width;
  }

  get height(): number {
    return this.canvas.height;
  }

  private getPixels(): Uint8ClampedArray {
    if (!this.pixels) this.pixels = this.ctx.getImageData(0, 0, this.width, this.atlasHeight || 1).data;
    return this.pixels;
  }

  /** Draws a generated 16×16 tile below the atlas and returns its sprite. */
  private makeTile(
    name: string,
    draw: (ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, x: number, y: number) => void,
  ): Sprite {
    const perRow = Math.floor(this.width / 16);
    if (this.nextExtra >= perRow * EXTRA_ROWS) return this.sprites.get('missing')!;
    const x = (this.nextExtra % perRow) * 16;
    const y = this.atlasHeight + Math.floor(this.nextExtra / perRow) * 16;
    this.nextExtra++;
    draw(this.ctx, x, y);
    this.textureVersion++;
    const sprite: Sprite = {
      u0: x / this.width,
      v0: y / this.height,
      u1: (x + 16) / this.width,
      v1: (y + 16) / this.height,
      cutout: false,
      translucent: false,
    };
    this.sprites.set(name, sprite);
    return sprite;
  }

  /** A flat tile in a block's representative colour, with a little grain so faces read as blocks. */
  colorTile(block: string): Sprite {
    const name = `color/${block}`;
    const existing = this.sprites.get(name);
    if (existing) return existing;
    const color = blockColor(block);
    const r = (color >> 16) & 255;
    const g = (color >> 8) & 255;
    const b = color & 255;
    let seed = 0;
    for (let i = 0; i < block.length; i++) seed = (seed * 31 + block.charCodeAt(i)) | 0;
    return this.makeTile(name, (ctx, x, y) => {
      const img = ctx.createImageData(16, 16);
      for (let i = 0; i < 256; i++) {
        seed = (Math.imul(seed, 1103515245) + 12345) | 0;
        const px = i & 15;
        const py = i >> 4;
        const edge = px === 0 || py === 0 || px === 15 || py === 15 ? -10 : 0;
        const n = ((seed >>> 16) & 15) - 8 + edge;
        img.data[i * 4] = Math.max(0, Math.min(255, r + n));
        img.data[i * 4 + 1] = Math.max(0, Math.min(255, g + n));
        img.data[i * 4 + 2] = Math.max(0, Math.min(255, b + n));
        img.data[i * 4 + 3] = 255;
      }
      ctx.putImageData(img, x, y);
    });
  }

  /** The sprite of a texture id such as "block/stone" or "minecraft:block/stone". */
  sprite(texture: string): Sprite | undefined {
    const id = texture.startsWith('minecraft:') ? texture.slice(10) : texture;
    const cached = this.sprites.get(id);
    if (cached) return cached;
    const rect = this.rects[id];
    if (!rect) return undefined;
    const [x, y, w, h0] = rect;
    const h = h0 > w && h0 % w === 0 ? w : h0; // animated strips: first frame
    const data = this.getPixels();
    let clear = 0;
    let partial = 0;
    for (let py = y; py < y + h; py++) {
      for (let px = x; px < x + w; px++) {
        const a = data[(py * this.width + px) * 4 + 3];
        if (a < 16) clear++;
        else if (a < 240) partial++;
      }
    }
    const sprite: Sprite = {
      u0: x / this.width,
      v0: y / this.height,
      u1: (x + w) / this.width,
      v1: (y + h) / this.height,
      cutout: clear > 0,
      translucent: partial > (w * h) / 4,
    };
    this.sprites.set(id, sprite);
    return sprite;
  }
}

async function cachedFetch(url: string): Promise<Response> {
  let cache: Cache | undefined;
  try {
    cache = typeof caches !== 'undefined' ? await caches.open(CACHE_NAME) : undefined;
  } catch {
    cache = undefined;
  }
  const hit = await cache?.match(url);
  if (hit) return hit;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  if (cache) {
    try {
      await cache.put(url, res.clone());
    } catch {
      // A full or unavailable cache only costs a download next time.
    }
  }
  return res;
}

export function makeFallbackAssets(): Assets {
  return new Assets(DATA_VERSION_ID, {}, {}, {}, null, 1024, 0, true);
}

/** Loads the block models and textures for the editor's game version; falls back to plain colours. */
export async function loadAssets(onStatus?: (text: string) => void): Promise<Assets> {
  const version = DATA_VERSION_ID;
  try {
    onStatus?.('Loading block models and textures…');
    const [defs, models, rects, atlas] = await Promise.all([
      cachedFetch(`${MIRROR}/${version}-summary/assets/block_definition/data.min.json`).then((r) => r.json()),
      cachedFetch(`${MIRROR}/${version}-summary/assets/model/data.min.json`).then((r) => r.json()),
      cachedFetch(`${MIRROR}/${version}-atlas/blocks/data.min.json`).then((r) => r.json()),
      cachedFetch(`${MIRROR}/${version}-atlas/blocks/atlas.png`).then((r) => r.blob()),
    ]);
    const image = await createImageBitmap(atlas);
    return new Assets(version, defs, models, rects, image, image.width, image.height, false);
  } catch (err) {
    console.warn('Block models and textures could not be loaded; using plain colours.', err);
    return makeFallbackAssets();
  }
}
