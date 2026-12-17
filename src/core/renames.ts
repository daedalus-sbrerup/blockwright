// Blocks the game has renamed. Files from older versions are brought up to the current names
// when they are read, and current names are turned back when exporting for an older version.

export interface Rename {
  from: string;
  to: string;
  /** First data version that uses the new name. */
  since: number;
}

export const RENAMES: Rename[] = [
  { from: 'grass_path', to: 'dirt_path', since: 2694 }, // 1.17
  { from: 'grass', to: 'short_grass', since: 3693 }, // 1.20.3
  { from: 'chain', to: 'iron_chain', since: 4541 }, // 1.21.9
];

const FORWARD = new Map(RENAMES.map((r) => [r.from, r]));
const BACKWARD = new Map(RENAMES.map((r) => [r.to, r]));

/** The current name of a block as it was called in a file of the given data version. */
export function upgradeBlockName(name: string, dataVersion: number | undefined): string {
  const path = name.startsWith('minecraft:') ? name.slice(10) : name.includes(':') ? null : name;
  if (path === null) return name;
  const r = FORWARD.get(path);
  if (!r || (dataVersion !== undefined && dataVersion >= r.since)) return name;
  return `minecraft:${r.to}`;
}

/** The name a current block had in the given data version. */
export function downgradeBlockName(name: string, dataVersion: number): string {
  const path = name.startsWith('minecraft:') ? name.slice(10) : name.includes(':') ? null : name;
  if (path === null) return name;
  const r = BACKWARD.get(path);
  if (!r || dataVersion >= r.since) return name;
  return `minecraft:${r.from}`;
}
