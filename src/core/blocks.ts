// Block states. Every distinct state the session meets (a block name plus its property values)
// is interned once and referred to by a small integer id; 0 is always air. Worlds, volumes and
// history store those ids.

import blocksJson from '../data/blocks.json';
import versionsJson from '../data/versions.json';

export interface BlockDef {
  /** Name without the "minecraft:" namespace. */
  name: string;
  props: Record<string, string[]>;
  defaults: Record<string, string>;
}

export interface BlockState {
  id: number;
  /** Full id, such as "minecraft:oak_stairs". */
  name: string;
  /** Name without the "minecraft:" namespace; the full id for other namespaces. */
  block: string;
  props: Readonly<Record<string, string>>;
  /** Canonical text form, such as "minecraft:oak_stairs[facing=north,half=bottom]". */
  key: string;
  def: BlockDef | undefined;
}

export const AIR = 0;
export const MAX_STATES = 0xffff;

const NO_PROPS: Readonly<Record<string, string>> = Object.freeze({});

export const blockDefs = new Map<string, BlockDef>();
for (const [name, [props, defaults]] of Object.entries(blocksJson as unknown as Record<string, [Record<string, string[]>, Record<string, string>]>)) {
  blockDefs.set(name, { name, props, defaults });
}

/** The game version the block data comes from. */
export const DATA_VERSION_ID: string = versionsJson.version;
export const DATA_VERSION: number = versionsJson.dataVersion;

const byKey = new Map<string, number>();
const byId: BlockState[] = [];

function fullName(name: string): string {
  return name.includes(':') ? name : `minecraft:${name}`;
}

function makeKey(name: string, props: Record<string, string>, order: string[]): string {
  if (order.length === 0) return name;
  let s = name + '[';
  for (let i = 0; i < order.length; i++) {
    if (i > 0) s += ',';
    s += order[i] + '=' + props[order[i]];
  }
  return s + ']';
}

function add(name: string, props: Readonly<Record<string, string>>, key: string, def: BlockDef | undefined): number {
  if (byId.length > MAX_STATES) throw new Error('This page has handled more different kinds of block than it can keep track of. Reload the page and try again.');
  const id = byId.length;
  const block = name.startsWith('minecraft:') ? name.slice(10) : name;
  byId.push({ id, name, block, props, key, def });
  byKey.set(key, id);
  return id;
}

add('minecraft:air', NO_PROPS, 'minecraft:air', blockDefs.get('air'));

/**
 * The id of a state. For a known block, missing properties get their default and unknown
 * properties or values are dropped; for an unknown block the properties are kept as given.
 */
export function stateId(name: string, props?: Record<string, string>): number {
  const full = fullName(name);
  if (full === 'minecraft:air' || full === 'minecraft:cave_air' || full === 'minecraft:void_air') return AIR;
  const def = full.startsWith('minecraft:') ? blockDefs.get(full.slice(10)) : undefined;
  let finalProps: Record<string, string>;
  let order: string[];
  if (def) {
    order = Object.keys(def.props);
    if (order.length === 0) {
      finalProps = NO_PROPS as Record<string, string>;
    } else {
      finalProps = {};
      for (const k of order) {
        const given = props?.[k];
        finalProps[k] = given !== undefined && def.props[k].includes(given) ? given : def.defaults[k];
      }
    }
  } else {
    order = props ? Object.keys(props).sort() : [];
    finalProps = order.length === 0 ? (NO_PROPS as Record<string, string>) : { ...props };
  }
  const key = makeKey(full, finalProps, order);
  const existing = byKey.get(key);
  if (existing !== undefined) return existing;
  return add(full, Object.freeze(finalProps), key, def);
}

export function stateOf(id: number): BlockState {
  return byId[id] ?? byId[AIR];
}

export function stateCount(): number {
  return byId.length;
}

/** Parses "minecraft:oak_stairs[facing=north,half=top]"; the namespace and the brackets are optional. */
export function parseState(text: string): number {
  const open = text.indexOf('[');
  if (open < 0) return stateId(text.trim());
  const name = text.slice(0, open).trim();
  const close = text.lastIndexOf(']');
  const body = text.slice(open + 1, close < 0 ? undefined : close);
  const props: Record<string, string> = {};
  for (const part of body.split(',')) {
    const eq = part.indexOf('=');
    if (eq > 0) props[part.slice(0, eq).trim()] = part.slice(eq + 1).trim();
  }
  return stateId(name, props);
}

export function withProps(id: number, changes: Record<string, string>): number {
  const s = stateOf(id);
  return stateId(s.name, { ...s.props, ...changes });
}

export function defaultStateId(block: string): number {
  return stateId(block);
}

/** The same properties carried over to another block, where it has them. */
export function withBlock(id: number, block: string): number {
  return stateId(block, stateOf(id).props as Record<string, string>);
}

const SMALL_WORDS = new Set(['of', 'the', 'and', 'with', 'on', 'a']);

/** "minecraft:oak_stairs" → "Oak Stairs". */
export function displayName(name: string): string {
  const path = name.includes(':') ? name.slice(name.indexOf(':') + 1) : name;
  return path
    .split('_')
    .map((w, i) => (i > 0 && SMALL_WORDS.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');
}

export interface TargetVersion {
  id: string;
  dataVersion: number;
}

/** Releases a build can be exported for, newest first. */
export const TARGET_VERSIONS: TargetVersion[] = versionsJson.targets;

const SINCE = versionsJson.since as Record<string, string>;
const targetIndex = new Map(TARGET_VERSIONS.map((t, i) => [t.id, i]));

/** Whether a block exists in the given release (blocks from other namespaces always count). */
export function existsIn(block: string, versionId: string): boolean {
  const since = SINCE[block];
  if (!since) return true;
  const a = targetIndex.get(since);
  const b = targetIndex.get(versionId);
  if (a === undefined || b === undefined) return true;
  return b <= a; // the list runs newest first
}

export function targetVersion(id: string): TargetVersion {
  return TARGET_VERSIONS.find((t) => t.id === id) ?? TARGET_VERSIONS[0];
}
