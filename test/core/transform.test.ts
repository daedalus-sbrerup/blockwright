import { describe, expect, it } from 'vitest';
import { blockDefs, parseState, stateId, stateOf } from '../../src/core/blocks';
import { mirrorState, rotateState } from '../../src/core/transform';
import { Volume } from '../../src/core/volume';

const key = (id: number) => stateOf(id).key;
const S = parseState;

/** Every block with a sample of its states: the default, and states with other property values. */
function sampleStates(): number[] {
  const out: number[] = [];
  let seed = 7;
  const rand = () => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 0x100000000;
  for (const def of blockDefs.values()) {
    out.push(stateId(def.name));
    for (let n = 0; n < 3; n++) {
      const props: Record<string, string> = {};
      for (const [k, values] of Object.entries(def.props)) props[k] = values[Math.floor(rand() * values.length)];
      out.push(stateId(def.name, props));
    }
  }
  return out;
}

describe('turning blocks', () => {
  it('turns facing clockwise seen from above: north, east, south, west', () => {
    expect(key(rotateState(S('oak_stairs[facing=north]'), 1))).toBe(key(S('oak_stairs[facing=east]')));
    expect(key(rotateState(S('oak_stairs[facing=east]'), 1))).toBe(key(S('oak_stairs[facing=south]')));
    expect(key(rotateState(S('furnace[facing=west]'), 1))).toBe(key(S('furnace[facing=north]')));
    expect(key(rotateState(S('piston[facing=up]'), 1))).toBe(key(S('piston[facing=up]')));
    expect(key(rotateState(S('oak_stairs[facing=north]'), 3))).toBe(key(S('oak_stairs[facing=west]')));
  });

  it('turns axes, connections, sign rotations and rails', () => {
    expect(key(rotateState(S('oak_log[axis=x]'), 1))).toBe(key(S('oak_log[axis=z]')));
    expect(key(rotateState(S('oak_log[axis=y]'), 1))).toBe(key(S('oak_log[axis=y]')));
    expect(key(rotateState(S('oak_fence[east=true]'), 1))).toBe(key(S('oak_fence[south=true]')));
    expect(key(rotateState(S('cobblestone_wall[north=tall,east=low]'), 1))).toBe(key(S('cobblestone_wall[east=tall,south=low]')));
    expect(key(rotateState(S('oak_sign[rotation=0]'), 1))).toBe(key(S('oak_sign[rotation=4]')));
    expect(key(rotateState(S('oak_sign[rotation=14]'), 1))).toBe(key(S('oak_sign[rotation=2]')));
    expect(key(rotateState(S('rail[shape=north_south]'), 1))).toBe(key(S('rail[shape=east_west]')));
    expect(key(rotateState(S('rail[shape=ascending_north]'), 1))).toBe(key(S('rail[shape=ascending_east]')));
    expect(key(rotateState(S('rail[shape=south_east]'), 1))).toBe(key(S('rail[shape=south_west]')));
  });

  it('mirrors facing and swaps left and right', () => {
    expect(key(mirrorState(S('oak_stairs[facing=east]'), 'x'))).toBe(key(S('oak_stairs[facing=west]')));
    expect(key(mirrorState(S('oak_stairs[facing=north]'), 'x'))).toBe(key(S('oak_stairs[facing=north]')));
    expect(key(mirrorState(S('oak_stairs[facing=north,shape=inner_left]'), 'x'))).toBe(key(S('oak_stairs[facing=north,shape=inner_right]')));
    expect(key(mirrorState(S('oak_door[facing=north,hinge=left]'), 'x'))).toBe(key(S('oak_door[facing=north,hinge=right]')));
    expect(key(mirrorState(S('chest[facing=north,type=left]'), 'x'))).toBe(key(S('chest[facing=north,type=right]')));
    expect(key(mirrorState(S('oak_fence[east=true,north=true]'), 'z'))).toBe(key(S('oak_fence[east=true,south=true]')));
    expect(key(mirrorState(S('oak_slab[type=bottom]'), 'y'))).toBe(key(S('oak_slab[type=top]')));
    expect(key(mirrorState(S('oak_stairs[half=bottom]'), 'y'))).toBe(key(S('oak_stairs[half=top]')));
    expect(key(mirrorState(S('piston[facing=up]'), 'y'))).toBe(key(S('piston[facing=down]')));
  });

  it('comes back to the same state after four quarter turns, for every block', () => {
    for (const id of sampleStates()) {
      let r = id;
      for (let i = 0; i < 4; i++) r = rotateState(r, 1);
      if (r !== id) throw new Error(`${key(id)} became ${key(r)} after four turns`);
      expect(rotateState(rotateState(id, 3), 1)).toBe(id);
      expect(rotateState(id, 2)).toBe(rotateState(rotateState(id, 1), 1));
    }
  });

  it('comes back to the same state after mirroring twice, for every block', () => {
    for (const id of sampleStates()) {
      for (const axis of ['x', 'y', 'z'] as const) {
        const twice = mirrorState(mirrorState(id, axis), axis);
        if (twice !== id) throw new Error(`${key(id)} became ${key(twice)} after mirroring ${axis} twice`);
      }
    }
  });

  it('agrees that mirroring both ways is a half turn, for every block', () => {
    for (const id of sampleStates()) {
      const both = mirrorState(mirrorState(id, 'x'), 'z');
      const half = rotateState(id, 2);
      if (both !== half) throw new Error(`${key(id)}: mirrored both ways ${key(both)}, half turn ${key(half)}`);
    }
  });
});

describe('turning a volume', () => {
  const build = () => {
    const v = new Volume(3, 2, 2);
    v.set(0, 0, 0, S('oak_stairs[facing=north]'));
    v.set(2, 1, 1, S('oak_log[axis=x]'));
    v.set(1, 0, 1, S('stone'));
    return v;
  };

  it('moves blocks and turns their states together', () => {
    const r = build().rotated(1);
    expect(r.size).toEqual([2, 2, 3]);
    // A quarter turn clockwise takes (x, z) to (-z, x): the block in the north-west corner ends up north-east.
    expect(key(r.get(1, 0, 0))).toBe(key(S('oak_stairs[facing=east]')));
    expect(key(r.get(0, 1, 2))).toBe(key(S('oak_log[axis=z]')));
    expect(key(r.get(0, 0, 1))).toBe(key(S('stone')));
  });

  it('is unchanged after four turns and after flipping twice', () => {
    const v = build();
    let r = v;
    for (let i = 0; i < 4; i++) r = r.rotated(1);
    expect([...r.data]).toEqual([...v.data]);
    expect(r.size).toEqual(v.size);
    for (const axis of ['x', 'y', 'z'] as const) expect([...v.flipped(axis).flipped(axis).data]).toEqual([...v.data]);
    expect([...v.rotated(2).data]).toEqual([...v.flipped('x').flipped('z').data]);
  });
});
