import { describe, expect, it } from 'vitest';
import { AIR, parseState, stateOf } from '../../src/core/blocks';
import { connectedState, isConnectable, type ConnectWorld } from '../../src/core/connect';
import { materialList, stackText } from '../../src/core/materials';
import { mergesIntoDoubleSlab, placementFor, type PlacementContext } from '../../src/core/placement';
import { downgradeBlockName, upgradeBlockName } from '../../src/core/renames';
import { brush, line, shape } from '../../src/core/shapes';
import { World } from '../../src/core/world';

const S = parseState;
const key = (id: number) => stateOf(id).key;
const DOWN = 0, UP = 1, NORTH = 2, SOUTH = 3, EAST = 5;

/** Clicking the top of a block while looking north. */
const onTop: PlacementContext = { face: UP, hit: [0.5, 1, 0.5], look: NORTH, lookNearest: NORTH, yaw: 0 };
const ctx = (over: Partial<PlacementContext>): PlacementContext => ({ ...onTop, ...over });

describe('placing blocks the way the game does', () => {
  it('lays logs along the clicked side', () => {
    expect(key(placementFor(S('oak_log'), onTop).id)).toBe(key(S('oak_log[axis=y]')));
    expect(key(placementFor(S('oak_log'), ctx({ face: EAST })).id)).toBe(key(S('oak_log[axis=x]')));
    expect(key(placementFor(S('oak_log'), ctx({ face: SOUTH })).id)).toBe(key(S('oak_log[axis=z]')));
  });

  it('turns stairs away from the builder and furnaces towards them', () => {
    expect(key(placementFor(S('oak_stairs'), onTop).id)).toBe(key(S('oak_stairs[facing=north]')));
    expect(key(placementFor(S('furnace'), onTop).id)).toBe(key(S('furnace[facing=south]')));
    expect(key(placementFor(S('piston'), ctx({ lookNearest: DOWN })).id)).toBe(key(S('piston[facing=up]')));
  });

  it('puts stairs and slabs in the upper half when the upper part of a side or an underside is clicked', () => {
    expect(key(placementFor(S('oak_slab'), onTop).id)).toBe(key(S('oak_slab[type=bottom]')));
    expect(key(placementFor(S('oak_slab'), ctx({ face: DOWN })).id)).toBe(key(S('oak_slab[type=top]')));
    expect(key(placementFor(S('oak_slab'), ctx({ face: EAST, hit: [1, 0.8, 0.5] })).id)).toBe(key(S('oak_slab[type=top]')));
    expect(key(placementFor(S('oak_stairs'), ctx({ face: EAST, hit: [1, 0.2, 0.5] })).id)).toBe(key(S('oak_stairs[facing=north,half=bottom]')));
    expect(key(placementFor(S('oak_stairs'), ctx({ face: DOWN })).id)).toBe(key(S('oak_stairs[facing=north,half=top]')));
  });

  it('turns torches and signs into their wall forms on the side of a block', () => {
    expect(key(placementFor(S('torch'), onTop).id)).toBe(key(S('torch')));
    expect(key(placementFor(S('torch'), ctx({ face: EAST })).id)).toBe(key(S('wall_torch[facing=east]')));
    expect(key(placementFor(S('oak_sign'), ctx({ face: SOUTH })).id)).toBe(key(S('oak_wall_sign[facing=south]')));
    expect(key(placementFor(S('lantern'), ctx({ face: DOWN })).id)).toBe(key(S('lantern[hanging=true]')));
  });

  it('places both halves of doors, tall plants and beds', () => {
    const door = placementFor(S('oak_door'), onTop);
    expect(key(door.id)).toBe(key(S('oak_door[facing=north,half=lower]')));
    expect(door.extra).toEqual([{ dx: 0, dy: 1, dz: 0, id: S('oak_door[facing=north,half=upper]') }]);
    const bed = placementFor(S('red_bed'), onTop);
    expect(key(bed.id)).toBe(key(S('red_bed[facing=north,part=foot]')));
    expect(bed.extra).toEqual([{ dx: 0, dy: 0, dz: -1, id: S('red_bed[facing=north,part=head]') }]);
    expect(placementFor(S('sunflower'), onTop).extra).toHaveLength(1);
  });

  it('merges a slab into a double slab only onto the open half of the same slab', () => {
    expect(mergesIntoDoubleSlab(S('oak_slab'), S('oak_slab[type=bottom]'), UP)).toBe(true);
    expect(mergesIntoDoubleSlab(S('oak_slab'), S('oak_slab[type=top]'), DOWN)).toBe(true);
    expect(mergesIntoDoubleSlab(S('oak_slab'), S('oak_slab[type=bottom]'), EAST)).toBe(false);
    expect(mergesIntoDoubleSlab(S('oak_slab'), S('birch_slab[type=bottom]'), UP)).toBe(false);
  });
});

describe('joining neighbours', () => {
  const view = (w: World): ConnectWorld => ({ get: (x, y, z) => w.get(x, y, z), isFull: (id) => id !== AIR && !isConnectable(id) && !stateOf(id).block.endsWith('_slab') });
  const settle = (w: World, x: number, y: number, z: number) => key(connectedState(w.get(x, y, z), x, y, z, view(w)));

  it('joins fences to fences and to full blocks, but not to walls or other fences of the nether kind', () => {
    const w = new World();
    w.set(0, 0, 0, S('oak_fence'));
    w.set(1, 0, 0, S('spruce_fence'));
    w.set(0, 0, 1, S('stone'));
    w.set(-1, 0, 0, S('cobblestone_wall'));
    w.set(0, 0, -1, S('nether_brick_fence'));
    expect(settle(w, 0, 0, 0)).toBe(key(S('oak_fence[east=true,south=true]')));
  });

  it('joins glass panes to panes, bars and full blocks', () => {
    const w = new World();
    w.set(0, 0, 0, S('glass_pane'));
    w.set(1, 0, 0, S('iron_bars'));
    w.set(-1, 0, 0, S('stone'));
    expect(settle(w, 0, 0, 0)).toBe(key(S('glass_pane[east=true,west=true]')));
  });

  it('gives a straight wall no post and a corner or end a post', () => {
    const w = new World();
    for (let x = 0; x < 3; x++) w.set(x, 0, 0, S('cobblestone_wall'));
    w.set(2, 0, 1, S('cobblestone_wall'));
    expect(settle(w, 1, 0, 0)).toBe(key(S('cobblestone_wall[east=low,west=low,up=false]')));
    expect(settle(w, 2, 0, 0)).toBe(key(S('cobblestone_wall[west=low,south=low,up=true]')));
    expect(settle(w, 0, 0, 0)).toBe(key(S('cobblestone_wall[east=low,up=true]')));
  });

  it('raises a wall under a block to full height', () => {
    const w = new World();
    for (let x = 0; x < 3; x++) w.set(x, 0, 0, S('cobblestone_wall'));
    for (let x = 0; x < 3; x++) w.set(x, 1, 0, S('stone'));
    expect(settle(w, 1, 0, 0)).toBe(key(S('cobblestone_wall[east=tall,west=tall,up=false]')));
  });

  it('bends stairs around a corner', () => {
    const w = new World();
    // Stairs rising to the north, with stairs rising to the east behind them: an outer corner.
    w.set(0, 0, 0, S('oak_stairs[facing=north]'));
    w.set(0, 0, -1, S('oak_stairs[facing=east]'));
    expect(settle(w, 0, 0, 0)).toBe(key(S('oak_stairs[facing=north,shape=outer_right]')));
    // The same stairs in front of them instead: an inner corner.
    const v = new World();
    v.set(0, 0, 0, S('oak_stairs[facing=north]'));
    v.set(0, 0, 1, S('oak_stairs[facing=east]'));
    expect(settle(v, 0, 0, 0)).toBe(key(S('oak_stairs[facing=north,shape=inner_right]')));
    // Alone they are straight.
    const u = new World();
    u.set(0, 0, 0, S('oak_stairs[facing=north,shape=inner_left]'));
    expect(settle(u, 0, 0, 0)).toBe(key(S('oak_stairs[facing=north]')));
  });
});

describe('shapes', () => {
  const cells = (run: (emit: (x: number, y: number, z: number) => void) => void) => {
    const out: string[] = [];
    run((x, y, z) => out.push(`${x},${y},${z}`));
    return out;
  };

  it('draws a line with one block per step along its longest side, ends included', () => {
    const l = cells((e) => line([0, 0, 0], [7, 3, -2], e));
    expect(l).toHaveLength(8);
    expect(l[0]).toBe('0,0,0');
    expect(l[7]).toBe('7,3,-2');
    expect(new Set(l).size).toBe(8);
    expect(cells((e) => line([2, 2, 2], [2, 2, 2], e))).toEqual(['2,2,2']);
  });

  it('fills, hollows and frames a box', () => {
    const box = { min: [0, 0, 0] as [number, number, number], max: [4, 3, 5] as [number, number, number] };
    expect(cells((e) => shape('box', 'solid', box, e))).toHaveLength(5 * 4 * 6);
    expect(cells((e) => shape('box', 'hollow', box, e))).toHaveLength(5 * 4 * 6 - 3 * 2 * 4);
    expect(cells((e) => shape('box', 'frame', box, e))).toHaveLength(4 * (5 + 4 + 6) - 16);
  });

  it('makes round shapes that are the same on both sides and stay inside the box', () => {
    const box = { min: [-4, 0, -4] as [number, number, number], max: [4, 8, 4] as [number, number, number] };
    for (const kind of ['ellipsoid', 'cylinder', 'cone', 'pyramid'] as const) {
      const set = new Set(cells((e) => shape(kind, 'solid', box, e)));
      expect(set.size).toBeGreaterThan(20);
      for (const c of set) {
        const [x, y, z] = c.split(',').map(Number);
        expect(set.has(`${-x},${y},${z}`)).toBe(true);
        expect(set.has(`${x},${y},${-z}`)).toBe(true);
        expect(Math.abs(x) <= 4 && Math.abs(z) <= 4 && y >= 0 && y <= 8).toBe(true);
      }
      const hollow = cells((e) => shape(kind, 'hollow', box, e));
      expect(hollow.length).toBeLessThan(set.size);
      for (const c of hollow) expect(set.has(c)).toBe(true);
    }
    // A sphere touches the middle of each side of its box and leaves the corners empty.
    const sphere = new Set(cells((e) => shape('ellipsoid', 'solid', box, e)));
    expect(sphere.has('4,4,0') && sphere.has('0,8,0') && sphere.has('0,4,-4')).toBe(true);
    expect(sphere.has('4,8,4')).toBe(false);
  });

  it('sizes brushes by their diameter', () => {
    expect(cells((e) => brush('cube', 0, 0, 0, 3, e))).toHaveLength(27);
    expect(cells((e) => brush('cube', 0, 0, 0, 1, e))).toEqual(['0,0,0']);
    expect(cells((e) => brush('sphere', 0, 0, 0, 1, e))).toEqual(['0,0,0']);
    // Three across: everything but the eight corners.
    expect(cells((e) => brush('sphere', 0, 0, 0, 3, e))).toHaveLength(19);
    expect(cells((e) => brush('diamond', 0, 0, 0, 3, e))).toHaveLength(7);
    expect(cells((e) => brush('disc', 0, 0, 0, 5, e)).every((c) => c.split(',')[1] === '0')).toBe(true);
    expect(cells((e) => brush('cube', 0, 0, 0, 4, e))).toHaveLength(64);
  });
});

describe('material list', () => {
  it('counts items rather than blocks', () => {
    const list = materialList(
      new Map([
        [S('oak_door[half=lower]'), 2],
        [S('oak_door[half=upper]'), 2],
        [S('oak_slab[type=double]'), 3],
        [S('oak_slab[type=top]'), 1],
        [S('wall_torch[facing=east]'), 4],
        [S('torch'), 1],
        [S('oak_fence[waterlogged=true]'), 1],
        [S('water[level=0]'), 2],
        [S('water[level=3]'), 5],
        [S('potted_poppy'), 1],
        [S('red_bed[part=head]'), 1],
        [S('red_bed[part=foot]'), 1],
      ]),
    );
    const counts = Object.fromEntries(list.map((m) => [m.item, m.count]));
    expect(counts).toEqual({ oak_slab: 7, torch: 5, water_bucket: 3, oak_door: 2, oak_fence: 1, flower_pot: 1, poppy: 1, red_bed: 1 });
    expect(list[0].item).toBe('oak_slab');
  });

  it('writes counts as shulker boxes, stacks and loose items', () => {
    expect(stackText(63)).toBe('63');
    expect(stackText(64)).toBe('1 stack');
    expect(stackText(200)).toBe('3 stacks + 8');
    expect(stackText(64 * 27)).toBe('1 shulker box');
    expect(stackText(64 * 27 * 2 + 64 + 1)).toBe('2 shulker boxes + 1 stack + 1');
  });
});

describe('renamed blocks', () => {
  it('uses the name of the version in question', () => {
    expect(upgradeBlockName('minecraft:grass', 3465)).toBe('minecraft:short_grass');
    expect(upgradeBlockName('minecraft:grass_path', 2586)).toBe('minecraft:dirt_path');
    expect(upgradeBlockName('minecraft:chain', undefined)).toBe('minecraft:iron_chain');
    expect(downgradeBlockName('minecraft:short_grass', 3465)).toBe('minecraft:grass');
    expect(downgradeBlockName('minecraft:short_grass', 3700)).toBe('minecraft:short_grass');
    expect(downgradeBlockName('minecraft:iron_chain', 4189)).toBe('minecraft:chain');
    expect(downgradeBlockName('minecraft:stone', 2586)).toBe('minecraft:stone');
  });
});
