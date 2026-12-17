// Reading and writing builds as files: which format a file is, and one way in and out for all of them.

import { get, getCompound, readNbt, type NbtCompound } from '../core/nbt';
import type { Schematic } from '../core/volume';
import { isBlueprint, readAxiom, writeAxiom } from './axiom';
import { FormatError, hasBlocks, type ExportOptions } from './common';
import { litematicFromNbt, writeLitematic } from './litematic';
import { spongeFromNbt, writeSponge } from './sponge';
import { structureFromNbt, writeStructure } from './structure';

export { FormatError, type ExportOptions } from './common';
export { readAxiom, writeAxiom } from './axiom';
export { readLitematic, writeLitematic } from './litematic';
export { readSponge, writeSponge } from './sponge';
export { readStructure, writeStructure } from './structure';

export type FormatId = 'litematic' | 'axiom' | 'sponge' | 'structure';

export interface FormatInfo {
  id: FormatId;
  label: string;
  /** With the dot, such as ".litematic". */
  extension: string;
  description: string;
}

export const FORMATS: FormatInfo[] = [
  {
    id: 'litematic',
    label: 'Litematica',
    extension: '.litematic',
    description: 'Schematic for the Litematica mod',
  },
  {
    id: 'axiom',
    label: 'Axiom blueprint',
    extension: '.bp',
    description: 'Blueprint for the Axiom mod',
  },
  {
    id: 'sponge',
    label: 'Sponge schematic',
    extension: '.schem',
    description: 'Schematic for WorldEdit and FastAsyncWorldEdit',
  },
  {
    id: 'structure',
    label: 'Vanilla structure',
    extension: '.nbt',
    description: 'Structure for the game itself: structure blocks and the /place command',
  },
];

/** What a file of each format is called in a sentence. */
const FILE_NOUN: Record<FormatId, string> = {
  litematic: 'Litematica schematic',
  axiom: 'Axiom blueprint',
  sponge: 'Sponge schematic',
  structure: 'structure file',
};

const UNKNOWN_FILE = `This file is not a schematic the editor can read (${FORMATS.map((f) => f.extension).join(', ')})`;

function extensionOf(fileName: string): string {
  const dot = fileName.lastIndexOf('.');
  return dot < 0 ? '' : fileName.slice(dot).toLowerCase();
}

function baseName(fileName: string): string {
  const name = fileName.slice(Math.max(fileName.lastIndexOf('/'), fileName.lastIndexOf('\\')) + 1);
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(0, dot) : name;
}

/** The format a file name's extension stands for (".schematic" is a common name for Sponge files too). */
function formatOfExtension(fileName: string): FormatInfo | undefined {
  const extension = extensionOf(fileName);
  return FORMATS.find((f) => f.extension === extension || (f.id === 'sponge' && extension === '.schematic'));
}

/** Every format whose root keys the NBT has, most telling first. */
function formatsOfRoot(root: NbtCompound): FormatId[] {
  const formats: FormatId[] = [];
  if (getCompound(root, 'Regions')) formats.push('litematic');
  if (getCompound(root, 'Schematic') || getCompound(root, 'Blocks') || (getCompound(root, 'Palette') && root.value.has('BlockData'))) {
    formats.push('sponge');
  }
  if ((root.value.has('palette') || root.value.has('palettes')) && get(root, 'blocks')?.type === 'list' && root.value.has('size')) {
    formats.push('structure');
  }
  return formats;
}

interface Sniffed {
  format: FormatId | null;
  /** The parsed file, when it is NBT, so that reading it does not parse it a second time. */
  root?: NbtCompound;
  /** Why there is no format, when more can be said than "unknown". */
  problem?: string;
}

function sniff(fileName: string, bytes: Uint8Array): Sniffed {
  if (isBlueprint(bytes)) return { format: 'axiom' };
  const byName = formatOfExtension(fileName);
  let root: NbtCompound;
  try {
    root = readNbt(bytes).root;
  } catch {
    return { format: null, problem: byName ? `This ${byName.extension} file is damaged and cannot be read` : undefined };
  }
  const formats = formatsOfRoot(root);
  if (formats.length === 0) {
    // The MCEdit format of Minecraft 1.12 and older: numeric block ids in a `Blocks` byte array.
    const legacy = get(root, 'Blocks')?.type === 'byteArray' && root.value.has('Data');
    return {
      format: null,
      problem: legacy
        ? 'This is a schematic in the old MCEdit format (Minecraft 1.12 and older), which the editor cannot read'
        : undefined,
    };
  }
  // The content decides; the file name only chooses between formats the content allows.
  const format = byName && formats.includes(byName.id) ? byName.id : formats[0];
  return { format, root };
}

/** The format of a file, judged by its content first and its name second. Null when it is none of ours. */
export function detectFormat(fileName: string, bytes: Uint8Array): FormatId | null {
  return sniff(fileName, bytes).format;
}

/** Reads a file in any supported format. Throws an Error whose message can be shown to the user. */
export function importSchematic(fileName: string, bytes: Uint8Array): Schematic {
  const { format, root, problem } = sniff(fileName, bytes);
  if (!format) throw new FormatError(problem ?? UNKNOWN_FILE);
  let schematic: Schematic;
  try {
    if (format === 'axiom') schematic = readAxiom(bytes);
    else if (format === 'litematic') schematic = litematicFromNbt(root!);
    else if (format === 'sponge') schematic = spongeFromNbt(root!);
    else schematic = structureFromNbt(root!);
  } catch (error) {
    if (error instanceof FormatError) throw error;
    const detail = error instanceof Error && error.message ? ` (${error.message})` : '';
    throw new FormatError(`This ${FILE_NOUN[format]} is damaged and cannot be read${detail}`, { cause: error });
  }
  if (!hasBlocks(schematic.volume)) throw new FormatError('There are no blocks in this file');
  if (!schematic.name) schematic.name = baseName(fileName);
  return schematic;
}

/** Writes a build in the given format. Throws an Error when there is nothing to write. */
export function exportSchematic(format: FormatId, schematic: Schematic, options: ExportOptions): Uint8Array {
  switch (format) {
    case 'litematic':
      return writeLitematic(schematic, options);
    case 'axiom':
      return writeAxiom(schematic, options);
    case 'sponge':
      return writeSponge(schematic, options);
    case 'structure':
      return writeStructure(schematic, options);
    default:
      throw new FormatError(`Unknown file format "${String(format)}"`);
  }
}
