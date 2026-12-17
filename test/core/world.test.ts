import { describe, expect, it } from 'vitest';
import { AIR, parseState, stateId, stateOf } from '../../src/core/blocks';
import { History, Transaction } from '../../src/core/history';
import { Volume } from '../../src/core/volume';
import { MAX_XZ, MAX_Y, MIN_Y, World, keyToPos, posKey } from '../../src/core/world';

const STONE = stateId('stone');
const DIRT = stateId('dirt');

describe('block states', () => {
  it('fills in default properties and gives equal states the same id', () => {
    const a = parseState('oak_stairs[facing=east]');
    const b = stateId('minecraft:oak_stairs', { facing: 'east', half: 'bottom', shape: 'straight', waterlogged: 'false' });
    expect(a).toBe(b);
    expect(stateOf(a).props).toEqual({ facing: 'east', half: 'bottom', shape: 'straight', waterlogged: 'false' });
  });

  it('treats every kind of air as empty', () => {
    expect(stateId('air')).toBe(AIR);
    expect(stateId('minecraft:cave_air')).toBe(AIR);
    expect(stateId('void_air')).toBe(AIR);
  });

  it('keeps blocks it does not know, with their properties', () => {
    const id = stateId('somemod:glow_brick', { lit: 'true' });
    expect(stateOf(id).name).toBe('somemod:glow_brick');
    expect(stateOf(id).props).toEqual({ lit: 'true' });
    expect(stateOf(id).def).toBeUndefined();
  });
});

describe('world', () => {
  it('stores blocks across chunk borders and at negative positions', () => {
    const w = new World();
    const cells: [number, number, number][] = [
      [0, 0, 0],
      [15, 15, 15],
      [16, 16, 16],
      [-1, -1, -1],
      [-16, -17, -33],
      [1000, 200, -1000],
    ];
    cells.forEach(([x, y, z], i) => w.set(x, y, z, i % 2 ? STONE : DIRT));
    cells.forEach(([x, y, z], i) => expect(w.get(x, y, z)).toBe(i % 2 ? STONE : DIRT));
    expect(w.count).toBe(cells.length);
    expect(w.bounds()).toEqual({ min: [-16, -17, -1000], max: [1000, 200, 16] });
    w.set(1000, 200, -1000, AIR);
    expect(w.count).toBe(cells.length - 1);
    expect(w.bounds()).toEqual({ min: [-16, -17, -33], max: [16, 16, 16] });
  });

  it('ignores positions outside the supported range', () => {
    const w = new World();
    w.set(MAX_XZ + 1, 0, 0, STONE);
    w.set(0, MAX_Y + 1, 0, STONE);
    w.set(0, MIN_Y - 1, 0, STONE);
    expect(w.count).toBe(0);
    w.set(MAX_XZ - 1, MAX_Y, -MAX_XZ, STONE);
    expect(w.get(MAX_XZ - 1, MAX_Y, -MAX_XZ)).toBe(STONE);
  });

  it('packs positions into numbers and back without loss', () => {
    for (const p of [[0, 0, 0], [-1, -1, -1], [MAX_XZ - 1, MAX_Y, -MAX_XZ], [-MAX_XZ, MIN_Y, MAX_XZ - 1], [123456, -777, -654321]]) {
      expect(keyToPos(posKey(p[0], p[1], p[2]))).toEqual(p);
    }
  });

  it('counts blocks per state, optionally inside a box', () => {
    const w = new World();
    for (let x = 0; x < 10; x++) w.set(x, 0, 0, x < 4 ? STONE : DIRT);
    expect(w.histogram()).toEqual(new Map([[STONE, 4], [DIRT, 6]]));
    expect(w.histogram({ min: [2, 0, 0], max: [5, 0, 0] })).toEqual(new Map([[STONE, 2], [DIRT, 2]]));
  });
});

describe('undo', () => {
  it('undoes and redoes a transaction exactly', () => {
    const w = new World();
    w.set(0, 0, 0, STONE);
    const tx = new Transaction(w, 'Edit');
    tx.set(0, 0, 0, DIRT);
    tx.set(1, 0, 0, STONE);
    tx.set(1, 0, 0, DIRT); // a second change of the same cell keeps the first original
    expect(w.get(0, 0, 0)).toBe(DIRT);
    expect(tx.original(1, 0, 0)).toBe(AIR);
    tx.undo();
    expect([w.get(0, 0, 0), w.get(1, 0, 0)]).toEqual([STONE, AIR]);
    tx.redo();
    expect([w.get(0, 0, 0), w.get(1, 0, 0)]).toEqual([DIRT, DIRT]);
    expect(tx.delta).toBe(1);
  });

  it('knows when nothing really changed', () => {
    const w = new World();
    w.set(0, 0, 0, STONE);
    const tx = new Transaction(w, 'Edit');
    tx.set(0, 0, 0, DIRT);
    tx.set(0, 0, 0, STONE);
    expect(tx.isNoop).toBe(true);
  });

  it('drops the redo steps when a new edit is made', () => {
    const w = new World();
    const h = new History();
    for (const [i, label] of ['One', 'Two', 'Three'].entries()) {
      const tx = new Transaction(w, label);
      tx.set(i, 0, 0, STONE);
      h.push(tx);
    }
    h.undo();
    h.undo();
    expect(w.count).toBe(1);
    expect(h.redoLabel).toBe('Two');
    const tx = new Transaction(w, 'Other');
    tx.set(5, 0, 0, DIRT);
    h.push(tx);
    expect(h.canRedo).toBe(false);
    expect(h.undoLabel).toBe('Other');
    h.undo();
    h.undo();
    expect(w.count).toBe(0);
    expect(h.canUndo).toBe(false);
  });

  it('does not record an edit that changed nothing', () => {
    const w = new World();
    const h = new History();
    h.push(new Transaction(w, 'Nothing'));
    expect(h.canUndo).toBe(false);
  });
});

describe('volume', () => {
  it('copies a box out of the world and trims the empty space around the blocks', () => {
    const w = new World();
    w.set(3, 4, 5, STONE);
    w.set(6, 4, 9, DIRT);
    const v = Volume.fromWorld(w, { min: [0, 0, 0], max: [9, 9, 9] });
    expect(v.size).toEqual([10, 10, 10]);
    expect(v.count()).toBe(2);
    const t = v.trimmed()!;
    expect(t.offset).toEqual([3, 4, 5]);
    expect(t.volume.size).toEqual([4, 1, 5]);
    expect(t.volume.get(0, 0, 0)).toBe(STONE);
    expect(t.volume.get(3, 0, 4)).toBe(DIRT);
    expect(new Volume(2, 2, 2).trimmed()).toBeNull();
  });
});
