// Edits and undo. A transaction applies changes to the world as they are made and remembers,
// per position, the state before its first change and after its last.

import { AIR } from './blocks';
import type { NbtCompound } from './nbt';
import { posKey, type Box, type World } from './world';

export class Transaction {
  private slots = new Map<number, number>();
  private xs = new Int32Array(64);
  private ys = new Int32Array(64);
  private zs = new Int32Array(64);
  private before = new Uint16Array(64);
  private after = new Uint16Array(64);
  private beBefore = new Map<number, NbtCompound | undefined>();
  private beAfter = new Map<number, NbtCompound | undefined>();
  private n = 0;

  constructor(
    readonly world: World,
    public label: string,
  ) {}

  /** Number of positions touched. */
  get size(): number {
    return this.n;
  }

  private grow() {
    const cap = this.xs.length * 2;
    const grow32 = (a: Int32Array) => {
      const b = new Int32Array(cap);
      b.set(a);
      return b;
    };
    const grow16 = (a: Uint16Array) => {
      const b = new Uint16Array(cap);
      b.set(a);
      return b;
    };
    this.xs = grow32(this.xs);
    this.ys = grow32(this.ys);
    this.zs = grow32(this.zs);
    this.before = grow16(this.before);
    this.after = grow16(this.after);
  }

  /** Sets a block, optionally with block entity data. Returns false when nothing changed. */
  set(x: number, y: number, z: number, id: number, blockEntity?: NbtCompound): boolean {
    const world = this.world;
    const old = world.get(x, y, z);
    const key = posKey(x, y, z);
    const oldBe = world.blockEntities.get(key);
    if (old === id && oldBe === blockEntity) return false;
    let slot = this.slots.get(key);
    if (slot === undefined) {
      if (this.n === this.xs.length) this.grow();
      slot = this.n++;
      this.slots.set(key, slot);
      this.xs[slot] = x;
      this.ys[slot] = y;
      this.zs[slot] = z;
      this.before[slot] = old;
      if (oldBe) this.beBefore.set(slot, oldBe);
    }
    this.after[slot] = id;
    if (old !== id) world.set(x, y, z, id);
    if (world.get(x, y, z) !== id) {
      // Outside the supported range: nothing was written.
      this.after[slot] = world.get(x, y, z);
      return false;
    }
    if (blockEntity) {
      world.setBlockEntity(x, y, z, blockEntity);
      this.beAfter.set(slot, blockEntity);
    } else {
      if (oldBe) world.setBlockEntity(x, y, z, undefined);
      this.beAfter.delete(slot);
    }
    return true;
  }

  /** Whether this transaction has changed the position. */
  touched(x: number, y: number, z: number): boolean {
    return this.slots.has(posKey(x, y, z));
  }

  /** The state a position had before this transaction touched it. */
  original(x: number, y: number, z: number): number {
    const slot = this.slots.get(posKey(x, y, z));
    return slot === undefined ? this.world.get(x, y, z) : this.before[slot];
  }

  /** True when no position ended up different from how it started. */
  get isNoop(): boolean {
    for (let i = 0; i < this.n; i++) {
      if (this.before[i] !== this.after[i] || this.beBefore.get(i) !== this.beAfter.get(i)) return false;
    }
    return true;
  }

  forEach(cb: (x: number, y: number, z: number, before: number, after: number) => void) {
    for (let i = 0; i < this.n; i++) cb(this.xs[i], this.ys[i], this.zs[i], this.before[i], this.after[i]);
  }

  bounds(): Box | null {
    if (this.n === 0) return null;
    const min: [number, number, number] = [Infinity, Infinity, Infinity];
    const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < this.n; i++) {
      min[0] = Math.min(min[0], this.xs[i]);
      min[1] = Math.min(min[1], this.ys[i]);
      min[2] = Math.min(min[2], this.zs[i]);
      max[0] = Math.max(max[0], this.xs[i]);
      max[1] = Math.max(max[1], this.ys[i]);
      max[2] = Math.max(max[2], this.zs[i]);
    }
    return { min, max };
  }

  undo() {
    const world = this.world;
    for (let i = this.n - 1; i >= 0; i--) {
      world.set(this.xs[i], this.ys[i], this.zs[i], this.before[i]);
      if (this.beBefore.has(i) || this.beAfter.has(i)) {
        world.setBlockEntity(this.xs[i], this.ys[i], this.zs[i], this.beBefore.get(i));
      }
    }
  }

  redo() {
    const world = this.world;
    for (let i = 0; i < this.n; i++) {
      world.set(this.xs[i], this.ys[i], this.zs[i], this.after[i]);
      if (this.beBefore.has(i) || this.beAfter.has(i)) {
        world.setBlockEntity(this.xs[i], this.ys[i], this.zs[i], this.beAfter.get(i));
      }
    }
  }

  /** Puts the world back and forgets every change (for cancelling a stroke). */
  rollback() {
    this.undo();
    this.slots.clear();
    this.beBefore.clear();
    this.beAfter.clear();
    this.n = 0;
  }

  /** Blocks added minus blocks removed. */
  get delta(): number {
    let d = 0;
    for (let i = 0; i < this.n; i++) {
      if (this.before[i] === AIR && this.after[i] !== AIR) d++;
      else if (this.before[i] !== AIR && this.after[i] === AIR) d--;
    }
    return d;
  }
}

export class History {
  private undoStack: Transaction[] = [];
  private redoStack: Transaction[] = [];
  private stored = 0;

  constructor(
    private maxEntries = 200,
    private maxPositions = 40_000_000,
  ) {}

  push(tx: Transaction) {
    if (tx.size === 0 || tx.isNoop) return;
    this.undoStack.push(tx);
    this.stored += tx.size;
    this.redoStack.length = 0;
    while (this.undoStack.length > 1 && (this.undoStack.length > this.maxEntries || this.stored > this.maxPositions)) {
      this.stored -= this.undoStack.shift()!.size;
    }
  }

  undo(): Transaction | undefined {
    const tx = this.undoStack.pop();
    if (!tx) return undefined;
    tx.undo();
    this.stored -= tx.size;
    this.redoStack.push(tx);
    return tx;
  }

  redo(): Transaction | undefined {
    const tx = this.redoStack.pop();
    if (!tx) return undefined;
    tx.redo();
    this.stored += tx.size;
    this.undoStack.push(tx);
    return tx;
  }

  clear() {
    this.undoStack.length = 0;
    this.redoStack.length = 0;
    this.stored = 0;
  }

  get canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  get canRedo(): boolean {
    return this.redoStack.length > 0;
  }

  get undoLabel(): string | undefined {
    return this.undoStack[this.undoStack.length - 1]?.label;
  }

  get redoLabel(): string | undefined {
    return this.redoStack[this.redoStack.length - 1]?.label;
  }

  /** Labels of the undo stack, oldest first. */
  labels(): string[] {
    return this.undoStack.map((t) => t.label);
  }
}
