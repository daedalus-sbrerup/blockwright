// The editor: owns the world, the undo history, the 3D view and the tools, and carries out
// every command the interface offers.

import { AIR, blockDefs, displayName, stateId, stateOf, targetVersion, withBlock, DATA_VERSION_ID, existsIn, TARGET_VERSIONS } from '../core/blocks';
import { connectedState, isConnectable } from '../core/connect';
import { History, Transaction } from '../core/history';
import { placementFor, type Placement, type PlacementContext } from '../core/placement';
import { downgradeBlockName, upgradeBlockName } from '../core/renames';
import { mirrorState, type Axis } from '../core/transform';
import { Volume, type Schematic } from '../core/volume';
import { boxFromCorners, boxSize, boxVolume, keyToPos, posKey, World, type Box } from '../core/world';
import { exportSchematic, FORMATS, importSchematic, type FormatId } from '../formats';
import { loadAssets } from '../render/assets';
import { IconSheet } from '../render/icons';
import { Bakery, DIR_VEC } from '../render/models';
import type { RayHit, RayOptions } from '../render/raycast';
import { Viewport, type PointerInfo } from '../render/viewport';
import { idbGet, idbSet } from './storage';
import { DEFAULT_OPTIONS, useEditor, type DialogId, type EditorState, type ToolId, type ToolOptions } from './store';
import { createTools, type Tool } from './tools';

const DEFAULT_HOTBAR = [
  'stone',
  'oak_planks',
  'stone_bricks',
  'cobblestone',
  'oak_log',
  'glass',
  'white_concrete',
  'grass_block',
  'oak_stairs',
];

/** The release builds are exported for unless the user picks another. */
const DEFAULT_TARGET = '26.3';
const MAX_GHOST_CELLS = 6_000_000;
const AUTOSAVE_KEY = 'autosave-v1';
const SETTINGS_KEY = 'blockwright-settings-v1';

interface Floating {
  volume: Volume;
  x: number;
  y: number;
  z: number;
  /** The transaction that removed the blocks being moved, when this is a move. */
  tx: Transaction | null;
  label: string;
}

interface SavedSettings {
  hotbar?: string[];
  slot?: number;
  recent?: string[];
  options?: Partial<ToolOptions>;
  target?: string;
  author?: string;
  gridVisible?: boolean;
}

interface Autosave {
  bytes: Uint8Array;
  origin: [number, number, number];
  doc: EditorState['doc'];
  camera: { target: [number, number, number]; yaw: number; pitch: number; distance: number };
}

/** An edit in progress: changes go to the world at once, mirrored when a mirror is on. */
export class Stroke {
  readonly tx: Transaction;
  private yMin = -Infinity;
  private yMax = Infinity;

  constructor(
    ed: Editor,
    label: string,
    private symmetric = true,
  ) {
    this.tx = new Transaction(ed.world, label);
    // Tools change only the layers that are shown.
    const layers = useEditor.getState().layers;
    if (layers.enabled) {
      this.yMax = layers.y;
      if (layers.single) this.yMin = layers.y;
    }
  }

  /** Whether this height is among the layers shown, and so can be changed. */
  allows(y: number): boolean {
    return y >= this.yMin && y <= this.yMax;
  }

  set(x: number, y: number, z: number, id: number) {
    if (!this.allows(y)) return;
    this.tx.set(x, y, z, id);
    if (!this.symmetric) return;
    const m = useEditor.getState().mirror;
    if (!m.x && !m.z) return;
    const mx = Math.round(2 * m.px) - x - 1;
    const mz = Math.round(2 * m.pz) - z - 1;
    if (m.x && mx !== x) this.tx.set(mx, y, z, mirrorState(id, 'x'));
    if (m.z && mz !== z) this.tx.set(x, y, mz, mirrorState(id, 'z'));
    if (m.x && m.z && mx !== x && mz !== z) this.tx.set(mx, y, mz, mirrorState(mirrorState(id, 'x'), 'z'));
  }
}

let toastId = 0;

export class Editor {
  readonly world = new World();
  readonly history = new History();
  viewport!: Viewport;
  bakery!: Bakery;
  icons: IconSheet | null = null;
  clipboard: Volume | null = null;

  private tools!: Record<ToolId, Tool>;
  private floating: Floating | null = null;
  private floatGrab: [number, number, number] | null = null;
  private floatMoved = false;
  private lastPointer: PointerInfo | null = null;
  private held = new Set<string>();
  private statsQueued = false;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private savedRevision = -1;
  private hoverQueued = false;
  private disposers: (() => void)[] = [];

  get state(): EditorState {
    return useEditor.getState();
  }

  private patch(partial: Partial<EditorState>) {
    useEditor.setState(partial);
  }

  // ------------------------------------------------------------------ start-up

  async init(container: HTMLElement) {
    const assets = await loadAssets((text) => this.patch({ loadingText: text }));
    this.bakery = new Bakery(assets);
    this.viewport = new Viewport(container, this.world, this.bakery);
    this.tools = createTools(this);
    this.loadSettings();
    this.patch({ fallbackAssets: assets.fallback, loadingText: 'Restoring your build…' });
    await this.restoreAutosave();
    this.bindViewport();
    this.bindKeys();
    this.refreshStats();
    this.patch({ ready: true, loadingText: '' });
    this.startIcons();
    if (assets.fallback) {
      this.toast('Block textures could not be downloaded, so blocks are shown as plain colours. Editing and exporting work as usual.', 'info');
    }
  }

  dispose() {
    for (const d of this.disposers) d();
    this.viewport?.dispose();
  }

  /** Blocks whose pictures are drawn first, in this order (the palette's order). */
  iconOrder: string[] = [];

  private startIcons() {
    // What is on screen first: the hotbar, then the palette from the top.
    const first = [...this.state.hotbar, ...this.state.recent].map((id) => stateOf(id).block);
    const blocks = [...new Set([...first, ...this.iconOrder, ...blockDefs.keys()])].filter((b) => blockDefs.has(b));
    this.icons = this.viewport.createIconSheet(blocks);
    this.icons.onUpdate = (url, done, total) => this.patch({ icons: { url, done, total } });
    this.icons.start();
  }

  private loadSettings() {
    let saved: SavedSettings = {};
    try {
      saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') as SavedSettings;
    } catch {
      saved = {};
    }
    const toIds = (keys: string[] | undefined) =>
      (keys ?? []).map((k) => {
        const open = k.indexOf('[');
        const name = open < 0 ? k : k.slice(0, open);
        const props: Record<string, string> = {};
        if (open >= 0) {
          for (const kv of k.slice(open + 1, -1).split(',')) {
            const eq = kv.indexOf('=');
            if (eq > 0) props[kv.slice(0, eq)] = kv.slice(eq + 1);
          }
        }
        return stateId(name, props);
      });
    let hotbar = toIds(saved.hotbar);
    if (hotbar.length !== 9) hotbar = DEFAULT_HOTBAR.map((b) => stateId(b));
    const target = TARGET_VERSIONS.some((t) => t.id === saved.target) ? saved.target! : targetVersion(DEFAULT_TARGET).id;
    this.patch({
      hotbar,
      slot: Math.min(8, Math.max(0, saved.slot ?? 0)),
      recent: toIds(saved.recent).slice(0, 18),
      options: { ...DEFAULT_OPTIONS, ...saved.options },
      target,
      gridVisible: saved.gridVisible ?? true,
      doc: { ...this.state.doc, author: saved.author ?? '' },
    });
    this.viewport.setGridVisible(this.state.gridVisible);
  }

  saveSettings() {
    const s = this.state;
    const data: SavedSettings = {
      hotbar: s.hotbar.map((id) => stateOf(id).key),
      slot: s.slot,
      recent: s.recent.map((id) => stateOf(id).key),
      options: s.options,
      target: s.target,
      author: s.doc.author,
      gridVisible: s.gridVisible,
    };
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(data));
    } catch {
      // Private browsing: settings just do not persist.
    }
  }

  // ------------------------------------------------------------------ messages

  toast(text: string, kind: 'info' | 'error' | 'success' = 'info') {
    const id = ++toastId;
    this.patch({ toasts: [...this.state.toasts.slice(-3), { id, text, kind }] });
    setTimeout(() => this.dismissToast(id), kind === 'error' ? 9000 : 5000);
  }

  dismissToast(id: number) {
    this.patch({ toasts: this.state.toasts.filter((t) => t.id !== id) });
  }

  setHint(hint: string) {
    if (this.state.hint !== hint) this.patch({ hint });
  }

  openDialog(dialog: DialogId | null) {
    this.patch({ dialog });
  }

  // ------------------------------------------------------------------ blocks and tools

  /** The block that tools place. */
  currentBlock(): number {
    return this.state.hotbar[this.state.slot] ?? AIR;
  }

  setCurrentBlock(id: number) {
    if (id === AIR) return;
    const s = this.state;
    const hotbar = s.hotbar.slice();
    const existing = hotbar.indexOf(id);
    if (existing >= 0) {
      this.patch({ slot: existing });
    } else {
      hotbar[s.slot] = id;
      this.patch({ hotbar });
    }
    this.remember(id);
    this.saveSettings();
    this.refreshHover();
  }

  /** Changes the state in the active hotbar slot (used by the properties panel). */
  setSlotState(id: number) {
    const hotbar = this.state.hotbar.slice();
    hotbar[this.state.slot] = id;
    this.patch({ hotbar });
    this.saveSettings();
    this.refreshHover();
  }

  private remember(id: number) {
    const block = stateOf(id).block;
    const recent = [id, ...this.state.recent.filter((r) => stateOf(r).block !== block)].slice(0, 18);
    this.patch({ recent });
  }

  setSlot(slot: number) {
    this.patch({ slot });
    this.saveSettings();
    this.refreshHover();
  }

  setTool(tool: ToolId) {
    if (this.state.tool === tool) return;
    this.tools[this.state.tool].deactivate();
    this.viewport.setHover(null);
    this.viewport.setGhost(null);
    this.viewport.setPreviewBox(null);
    this.patch({ tool, hint: '' });
    this.refreshHover();
  }

  setOptions(options: Partial<ToolOptions>) {
    this.patch({ options: { ...this.state.options, ...options } });
    this.saveSettings();
    this.refreshHover();
  }

  get tool(): Tool {
    return this.tools[this.state.tool];
  }

  // ------------------------------------------------------------------ picking helpers

  pick(e: PointerInfo, options?: RayOptions): RayHit | null {
    return this.viewport.pick(e.x, e.y, options);
  }

  /** The cell next to the side of the block that was hit: where a new block goes. */
  adjacent(hit: RayHit): [number, number, number] {
    const d = DIR_VEC[hit.face];
    return [hit.x + d[0], hit.y + d[1], hit.z + d[2]];
  }

  /** How the view is turned, for orienting placed blocks. */
  placementContext(hit: RayHit): PlacementContext {
    const v = this.viewport;
    const fx = -Math.sin(v.yaw);
    const fz = -Math.cos(v.yaw);
    const look = Math.abs(fx) > Math.abs(fz) ? (fx > 0 ? 5 : 4) : fz > 0 ? 3 : 2;
    const lookNearest = v.pitch > 1.05 ? 0 : v.pitch < -1.05 ? 1 : look;
    return {
      face: hit.face,
      hit: [hit.point[0] - hit.x, hit.point[1] - hit.y, hit.point[2] - hit.z],
      look,
      lookNearest,
      yaw: v.yaw,
    };
  }

  /** The state (and companion blocks) the current block gets when placed against a hit. */
  placement(hit: RayHit): Placement {
    const id = this.currentBlock();
    if (!this.state.options.autoOrient) return { id, extra: [] };
    return placementFor(id, this.placementContext(hit));
  }

  pickBlockAt(e: PointerInfo) {
    const hit = this.pick(e);
    if (!hit || hit.ground) return;
    this.setCurrentBlock(hit.id);
    this.toast(`Picked ${displayName(stateOf(hit.id).name)}`, 'info');
  }

  // ------------------------------------------------------------------ edits

  begin(label: string, symmetric = true): Stroke {
    return new Stroke(this, label, symmetric);
  }

  /** Finishes an edit: joins up neighbours, records it for undo and refreshes the interface. */
  commit(stroke: Stroke | Transaction, reconnect = true) {
    const tx = stroke instanceof Stroke ? stroke.tx : stroke;
    if (reconnect && this.state.options.autoConnect) this.reconnect(tx);
    this.history.push(tx);
    this.afterChange();
  }

  cancel(stroke: Stroke) {
    stroke.tx.rollback();
    this.afterChange();
  }

  private reconnect(tx: Transaction) {
    if (tx.size === 0 || tx.size > 400_000) return;
    const world = this.world;
    const bakery = this.bakery;
    const view = {
      get: (x: number, y: number, z: number) => world.get(x, y, z),
      isFull: (id: number) => bakery.model(id).full,
    };
    let candidates = new Set<number>();
    tx.forEach((x, y, z) => {
      candidates.add(posKey(x, y, z));
      candidates.add(posKey(x + 1, y, z));
      candidates.add(posKey(x - 1, y, z));
      candidates.add(posKey(x, y, z + 1));
      candidates.add(posKey(x, y, z - 1));
      candidates.add(posKey(x, y - 1, z));
    });
    for (let pass = 0; pass < 2 && candidates.size > 0; pass++) {
      const next = new Set<number>();
      for (const key of candidates) {
        const [x, y, z] = keyToPos(key);
        const id = world.get(x, y, z);
        if (id === AIR || !isConnectable(id)) continue;
        const fixed = connectedState(id, x, y, z, view);
        if (fixed !== id) {
          tx.set(x, y, z, fixed);
          next.add(posKey(x, y - 1, z));
        }
      }
      candidates = next;
    }
  }

  undo() {
    if (this.floating) {
      this.cancelFloating();
      return;
    }
    const tx = this.history.undo();
    if (tx) {
      this.afterChange();
      this.setHint('');
    }
  }

  redo() {
    if (this.floating) return;
    if (this.history.redo()) this.afterChange();
  }

  /** Call after the world changed: refreshes statistics, history buttons and the autosave. */
  afterChange() {
    this.viewport.invalidate();
    this.patch({
      history: {
        canUndo: this.history.canUndo,
        canRedo: this.history.canRedo,
        undoLabel: this.history.undoLabel,
        redoLabel: this.history.redoLabel,
      },
    });
    this.refreshStats();
    this.scheduleAutosave();
  }

  private refreshStats() {
    if (this.statsQueued) return;
    this.statsQueued = true;
    requestAnimationFrame(() => {
      this.statsQueued = false;
      const bounds = this.world.bounds();
      this.patch({
        stats: { blocks: this.world.count, size: bounds ? boxSize(bounds) : null, revision: this.world.revision },
      });
      if (this.state.mirror.x || this.state.mirror.z) this.showMirror();
    });
  }

  // ------------------------------------------------------------------ selection

  setSelection(box: Box | null) {
    this.patch({ selection: box });
    this.viewport.setSelection(box);
  }

  selectAll() {
    const bounds = this.world.bounds();
    if (bounds) this.setSelection(bounds);
  }

  /** The selection, or the whole build when nothing is selected. */
  scope(): Box | null {
    return this.state.selection ?? this.world.bounds();
  }

  nudgeSelection(dx: number, dy: number, dz: number) {
    const sel = this.state.selection;
    if (!sel) return;
    this.setSelection({
      min: [sel.min[0] + dx, sel.min[1] + dy, sel.min[2] + dz],
      max: [sel.max[0] + dx, sel.max[1] + dy, sel.max[2] + dz],
    });
  }

  private eachCell(box: Box, cb: (x: number, y: number, z: number) => void) {
    for (let y = box.min[1]; y <= box.max[1]; y++) {
      for (let z = box.min[2]; z <= box.max[2]; z++) {
        for (let x = box.min[0]; x <= box.max[0]; x++) cb(x, y, z);
      }
    }
  }

  private tooLarge(box: Box, what: string): boolean {
    if (boxVolume(box) > 64_000_000) {
      this.toast(`That selection is too large to ${what} in one go.`, 'error');
      return true;
    }
    return false;
  }

  deleteSelection() {
    const sel = this.state.selection;
    if (!sel || this.tooLarge(sel, 'clear')) return;
    const tx = new Transaction(this.world, 'Clear selection');
    this.eachCell(sel, (x, y, z) => {
      if (this.world.get(x, y, z) !== AIR) tx.set(x, y, z, AIR);
    });
    this.commit(tx);
  }

  fillSelection() {
    const sel = this.state.selection;
    if (!sel || this.tooLarge(sel, 'fill')) return;
    const id = this.currentBlock();
    const tx = new Transaction(this.world, `Fill with ${displayName(stateOf(id).name)}`);
    this.eachCell(sel, (x, y, z) => tx.set(x, y, z, id));
    this.commit(tx);
  }

  /** Keeps only the outer shell of the blocks in the selection. */
  hollowSelection() {
    const sel = this.state.selection;
    if (!sel || this.tooLarge(sel, 'hollow out')) return;
    const world = this.world;
    const buried: [number, number, number][] = [];
    const full = (x: number, y: number, z: number) => {
      const id = world.get(x, y, z);
      return id !== AIR && this.bakery.model(id).full;
    };
    this.eachCell(sel, (x, y, z) => {
      if (world.get(x, y, z) === AIR) return;
      if (full(x + 1, y, z) && full(x - 1, y, z) && full(x, y + 1, z) && full(x, y - 1, z) && full(x, y, z + 1) && full(x, y, z - 1)) {
        buried.push([x, y, z]);
      }
    });
    const tx = new Transaction(world, 'Hollow out');
    for (const [x, y, z] of buried) tx.set(x, y, z, AIR);
    this.commit(tx, false);
    this.toast(`Removed ${buried.length.toLocaleString()} hidden blocks.`, 'success');
  }

  /**
   * Replaces blocks. `from` is a block name (every state of it) and `to` a block name or "air".
   * With `keepProperties`, facing, half and the like carry over to the new block.
   */
  replaceBlocks(from: string, to: string, keepProperties: boolean, inSelection: boolean): number {
    const box = inSelection ? this.state.selection : this.world.bounds();
    if (!box) return 0;
    const toId = to === 'air' ? AIR : stateId(to);
    const mapped = new Map<number, number>();
    const map = (id: number): number => {
      let out = mapped.get(id);
      if (out === undefined) {
        const s = stateOf(id);
        if (s.block !== from && s.name !== from) out = id;
        else out = toId === AIR ? AIR : keepProperties ? withBlock(id, to) : toId;
        mapped.set(id, out);
      }
      return out;
    };
    const tx = new Transaction(this.world, `Replace ${displayName(from)}`);
    let n = 0;
    const visit = (x: number, y: number, z: number, id: number) => {
      const out = map(id);
      if (out !== id) {
        tx.set(x, y, z, out);
        n++;
      }
    };
    if (inSelection) {
      this.eachCell(box, (x, y, z) => {
        const id = this.world.get(x, y, z);
        if (id !== AIR) visit(x, y, z, id);
      });
    } else {
      const hits: [number, number, number, number][] = [];
      this.world.forEach((x, y, z, id) => {
        if (map(id) !== id) hits.push([x, y, z, id]);
      });
      for (const [x, y, z, id] of hits) visit(x, y, z, id);
    }
    this.commit(tx, false);
    return n;
  }

  // ------------------------------------------------------------------ clipboard and moving

  copy(): boolean {
    const sel = this.state.selection;
    if (!sel) {
      this.toast('Select an area first (Select tool, or Ctrl+A for the whole build).', 'info');
      return false;
    }
    if (this.tooLarge(sel, 'copy')) return false;
    this.clipboard = Volume.fromWorld(this.world, sel);
    this.patch({ hasClipboard: true });
    this.toast(`Copied ${this.clipboard.count().toLocaleString()} blocks.`, 'success');
    return true;
  }

  cut() {
    if (this.copy()) this.deleteSelection();
  }

  paste() {
    if (!this.clipboard) return;
    this.cancelFloating();
    const volume = this.clipboard.clone();
    const [x, y, z] = this.dropPoint(volume);
    this.startFloating(volume, x, y, z, 'Paste', null);
  }

  /** Where a new floating volume appears: under the pointer, or in the middle of the view. */
  private dropPoint(volume: Volume): [number, number, number] {
    let cell: [number, number, number] | null = null;
    if (this.lastPointer) {
      const hit = this.pick(this.lastPointer);
      if (hit) cell = this.adjacent(hit);
    }
    if (!cell) {
      const t = this.viewport.target;
      cell = [Math.round(t.x), this.state.gridY, Math.round(t.z)];
    }
    return [cell[0] - Math.floor(volume.sx / 2), cell[1], cell[2] - Math.floor(volume.sz / 2)];
  }

  /** Lifts the selected blocks so they can be moved; they are put down again with Enter. */
  moveSelection() {
    const sel = this.state.selection;
    if (!sel || this.tooLarge(sel, 'move')) return;
    this.cancelFloating();
    const volume = Volume.fromWorld(this.world, sel);
    if (volume.count() === 0) {
      this.toast('There are no blocks in the selection.', 'info');
      return;
    }
    const tx = new Transaction(this.world, 'Move');
    this.eachCell(sel, (x, y, z) => {
      if (this.world.get(x, y, z) !== AIR) tx.set(x, y, z, AIR);
    });
    this.startFloating(volume, sel.min[0], sel.min[1], sel.min[2], 'Move', tx);
    this.viewport.invalidate();
  }

  duplicateSelection() {
    const sel = this.state.selection;
    if (!sel || this.tooLarge(sel, 'duplicate')) return;
    this.cancelFloating();
    this.startFloating(Volume.fromWorld(this.world, sel), sel.min[0], sel.min[1], sel.min[2], 'Duplicate', null);
  }

  private startFloating(volume: Volume, x: number, y: number, z: number, label: string, tx: Transaction | null) {
    this.floating = { volume, x, y, z, tx, label };
    this.tool.deactivate();
    this.viewport.setHover(null);
    this.setSelection(null);
    this.showFloating(true);
  }

  private showFloating(remesh: boolean) {
    const f = this.floating;
    if (!f) return;
    const cells = f.volume.sx * f.volume.sy * f.volume.sz;
    if (remesh) this.viewport.setGhost(cells <= MAX_GHOST_CELLS ? f.volume : null, f.x, f.y, f.z);
    else this.viewport.moveGhost(f.x, f.y, f.z);
    this.viewport.setPreviewBox({ min: [f.x, f.y, f.z], max: [f.x + f.volume.sx - 1, f.y + f.volume.sy - 1, f.z + f.volume.sz - 1] });
    this.patch({ floating: { label: f.label, size: f.volume.size, pos: [f.x, f.y, f.z] } });
  }

  get isFloating(): boolean {
    return this.floating !== null;
  }

  moveFloating(dx: number, dy: number, dz: number) {
    const f = this.floating;
    if (!f) return;
    f.x += dx;
    f.y += dy;
    f.z += dz;
    this.showFloating(false);
  }

  rotateFloating(turns: number) {
    const f = this.floating;
    if (!f) return;
    const cx = f.x + f.volume.sx / 2;
    const cz = f.z + f.volume.sz / 2;
    f.volume = f.volume.rotated(turns);
    f.x = Math.round(cx - f.volume.sx / 2);
    f.z = Math.round(cz - f.volume.sz / 2);
    this.showFloating(true);
  }

  flipFloating(axis: Axis) {
    const f = this.floating;
    if (!f) return;
    f.volume = f.volume.flipped(axis);
    this.showFloating(true);
  }

  /** Puts the floating blocks into the world. With `keep`, they stay floating for another stamp. */
  placeFloating(keep = false) {
    const f = this.floating;
    if (!f) return;
    const tx = f.tx ?? new Transaction(this.world, f.label);
    const includeAir = this.state.options.pasteAir;
    const v = f.volume;
    let i = 0;
    for (let y = 0; y < v.sy; y++) {
      for (let z = 0; z < v.sz; z++) {
        for (let x = 0; x < v.sx; x++, i++) {
          const id = v.data[i];
          if (id === AIR && !includeAir) continue;
          tx.set(f.x + x, f.y + y, f.z + z, id, v.blockEntities.get(i));
        }
      }
    }
    this.history.push(tx);
    const box: Box = { min: [f.x, f.y, f.z], max: [f.x + v.sx - 1, f.y + v.sy - 1, f.z + v.sz - 1] };
    if (keep) {
      f.tx = null;
      f.label = 'Paste';
      this.patch({ floating: { label: f.label, size: v.size, pos: [f.x, f.y, f.z] } });
    } else {
      this.endFloating();
      this.setSelection(box);
    }
    this.afterChange();
  }

  cancelFloating() {
    const f = this.floating;
    if (!f) return;
    if (f.tx) f.tx.rollback();
    this.endFloating();
    this.afterChange();
  }

  private endFloating() {
    this.floating = null;
    this.floatGrab = null;
    this.viewport.setGhost(null);
    this.viewport.setPreviewBox(null);
    this.patch({ floating: null });
  }

  /** Turns or mirrors the selected blocks in place. */
  transformSelection(kind: 'cw' | 'ccw' | 'flipX' | 'flipY' | 'flipZ') {
    const sel = this.state.selection;
    if (!sel || this.tooLarge(sel, 'transform')) return;
    const source = Volume.fromWorld(this.world, sel);
    if (source.count() === 0) return;
    const result =
      kind === 'cw' ? source.rotated(1) : kind === 'ccw' ? source.rotated(3) : source.flipped(kind === 'flipX' ? 'x' : kind === 'flipY' ? 'y' : 'z');
    const label = kind === 'cw' || kind === 'ccw' ? 'Rotate' : 'Flip';
    const tx = new Transaction(this.world, label);
    this.eachCell(sel, (x, y, z) => {
      if (this.world.get(x, y, z) !== AIR) tx.set(x, y, z, AIR);
    });
    const ox = Math.round(sel.min[0] + source.sx / 2 - result.sx / 2);
    const oz = Math.round(sel.min[2] + source.sz / 2 - result.sz / 2);
    let i = 0;
    for (let y = 0; y < result.sy; y++) {
      for (let z = 0; z < result.sz; z++) {
        for (let x = 0; x < result.sx; x++, i++) {
          const id = result.data[i];
          if (id !== AIR) tx.set(ox + x, sel.min[1] + y, oz + z, id, result.blockEntities.get(i));
        }
      }
    }
    this.commit(tx, false);
    this.setSelection({ min: [ox, sel.min[1], oz], max: [ox + result.sx - 1, sel.max[1], oz + result.sz - 1] });
  }

  /** Repeats the selection a number of times along a direction (0..5 as down, up, north, south, west, east). */
  stackSelection(dir: number, count: number, gap: number) {
    const sel = this.state.selection;
    if (!sel || count < 1) return;
    const source = Volume.fromWorld(this.world, sel);
    if (source.count() * count > 20_000_000) {
      this.toast('That would place too many blocks at once.', 'error');
      return;
    }
    const d = DIR_VEC[dir];
    const size = boxSize(sel);
    const tx = new Transaction(this.world, 'Stack');
    for (let n = 1; n <= count; n++) {
      const ox = sel.min[0] + d[0] * (size[0] + gap) * n;
      const oy = sel.min[1] + d[1] * (size[1] + gap) * n;
      const oz = sel.min[2] + d[2] * (size[2] + gap) * n;
      let i = 0;
      for (let y = 0; y < source.sy; y++) {
        for (let z = 0; z < source.sz; z++) {
          for (let x = 0; x < source.sx; x++, i++) {
            const id = source.data[i];
            if (id !== AIR) tx.set(ox + x, oy + y, oz + z, id, source.blockEntities.get(i));
          }
        }
      }
    }
    this.commit(tx, false);
  }

  // ------------------------------------------------------------------ view settings

  setLayers(layers: Partial<EditorState['layers']>) {
    const next = { ...this.state.layers, ...layers };
    this.patch({ layers: next });
    if (next.enabled) this.viewport.setLayerRange(next.single ? next.y : -Infinity, next.y);
    else this.viewport.setLayerRange(-Infinity, Infinity);
    this.refreshHover();
  }

  /** Whether a height is among the layers shown. */
  layerShown(y: number): boolean {
    const l = this.state.layers;
    return !l.enabled || (y <= l.y && (!l.single || y === l.y));
  }

  stepLayer(delta: number) {
    const l = this.state.layers;
    if (!l.enabled) {
      const bounds = this.world.bounds();
      this.setLayers({ enabled: true, y: bounds ? (delta > 0 ? bounds.min[1] : bounds.max[1]) : 0 });
    } else {
      this.setLayers({ y: l.y + delta });
    }
  }

  setMirror(mirror: Partial<EditorState['mirror']>) {
    this.patch({ mirror: { ...this.state.mirror, ...mirror } });
    this.showMirror();
  }

  /** Puts the mirror planes through the middle of the selection or the build. */
  centerMirror() {
    const box = this.scope();
    if (!box) return;
    this.setMirror({ px: (box.min[0] + box.max[0] + 1) / 2, pz: (box.min[2] + box.max[2] + 1) / 2 });
  }

  private showMirror() {
    const m = this.state.mirror;
    this.viewport.setMirrorPlanes({ x: m.x ? m.px : undefined, z: m.z ? m.pz : undefined }, this.world.bounds());
  }

  setGridVisible(visible: boolean) {
    this.patch({ gridVisible: visible });
    this.viewport.setGridVisible(visible);
    this.saveSettings();
  }

  setGridY(y: number) {
    this.patch({ gridY: y });
    this.viewport.setGridY(y);
  }

  focus() {
    this.viewport.focus(this.state.selection ?? this.world.bounds());
  }

  setDoc(doc: Partial<EditorState['doc']>) {
    this.patch({ doc: { ...this.state.doc, ...doc } });
    if (doc.author !== undefined) this.saveSettings();
    this.scheduleAutosave(true);
  }

  setTarget(target: string) {
    this.patch({ target });
    this.saveSettings();
  }

  // ------------------------------------------------------------------ documents and files

  newDocument() {
    this.cancelFloating();
    this.world.clear();
    this.history.clear();
    this.setSelection(null);
    this.patch({ doc: { name: 'Untitled build', author: this.state.doc.author, description: '' } });
    this.setLayers({ enabled: false });
    this.viewport.focus(null);
    this.afterChange();
  }

  /** Brings a schematic's block names up to date with the editor's game version. */
  private upgrade(schematic: Schematic) {
    const data = schematic.volume.data;
    const map = new Map<number, number>();
    for (let i = 0; i < data.length; i++) {
      const id = data[i];
      if (id === AIR) continue;
      let out = map.get(id);
      if (out === undefined) {
        const s = stateOf(id);
        const name = upgradeBlockName(s.name, schematic.dataVersion);
        out = name === s.name ? id : stateId(name, s.props as Record<string, string>);
        map.set(id, out);
      }
      if (out !== id) data[i] = out;
    }
  }

  async importFile(file: File, mode?: 'replace' | 'insert') {
    let schematic: Schematic;
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      schematic = importSchematic(file.name, bytes);
      this.upgrade(schematic);
    } catch (err) {
      this.toast(err instanceof Error ? err.message : 'The file could not be read.', 'error');
      return;
    }
    const empty = this.world.count === 0;
    if (!mode && !empty) {
      this.pendingImport = schematic;
      this.openDialog('import');
      return;
    }
    this.loadSchematic(schematic, mode ?? 'replace');
  }

  /** A schematic waiting for the user to choose between opening and inserting. */
  pendingImport: Schematic | null = null;

  loadSchematic(schematic: Schematic, mode: 'replace' | 'insert') {
    this.pendingImport = null;
    const volume = schematic.volume;
    const unknown = new Set<string>();
    for (const id of volume.histogram().keys()) {
      const s = stateOf(id);
      if (!s.def) unknown.add(s.name);
    }
    if (mode === 'insert') {
      const [x, y, z] = this.dropPoint(volume);
      this.startFloating(volume, x, y, z, 'Insert', null);
    } else {
      this.cancelFloating();
      this.world.clear();
      this.history.clear();
      this.setSelection(null);
      let i = 0;
      for (let y = 0; y < volume.sy; y++) {
        for (let z = 0; z < volume.sz; z++) {
          for (let x = 0; x < volume.sx; x++, i++) {
            const id = volume.data[i];
            if (id === AIR) continue;
            this.world.set(x, y, z, id);
            const be = volume.blockEntities.get(i);
            if (be) this.world.setBlockEntity(x, y, z, be);
          }
        }
      }
      this.patch({
        doc: {
          name: schematic.name || 'Untitled build',
          author: schematic.author || this.state.doc.author,
          description: schematic.description || '',
        },
      });
      this.setLayers({ enabled: false });
      this.viewport.focus(this.world.bounds());
      this.afterChange();
    }
    const notes = [...(schematic.warnings ?? [])];
    if (unknown.size > 0) {
      const names = [...unknown].slice(0, 4).join(', ');
      notes.push(`${unknown.size} block ${unknown.size === 1 ? 'type is' : 'types are'} not known in Minecraft ${DATA_VERSION_ID} and shown as a placeholder (${names}${unknown.size > 4 ? ', …' : ''}). They are kept as they are.`);
    }
    this.toast(`Loaded ${volume.count().toLocaleString()} blocks (${volume.sx} × ${volume.sy} × ${volume.sz}).`, 'success');
    for (const note of notes) this.toast(note, 'info');
  }

  /** Blocks in the build (or selection) that do not exist in the target release. */
  missingInTarget(inSelection: boolean): { block: string; count: number }[] {
    const box = inSelection ? this.state.selection : null;
    const counts = this.world.histogram(box ?? undefined);
    const byBlock = new Map<string, number>();
    for (const [id, n] of counts) {
      const s = stateOf(id);
      if (s.def && !existsIn(s.block, this.state.target)) byBlock.set(s.block, (byBlock.get(s.block) ?? 0) + n);
    }
    return [...byBlock].map(([block, count]) => ({ block, count })).sort((a, b) => b.count - a.count);
  }

  /** Builds the file for an export. Throws with a readable message when there is nothing to export. */
  async buildExport(format: FormatId, inSelection: boolean, spongeVersion: 2 | 3 = 3): Promise<{ bytes: Uint8Array; fileName: string }> {
    const box = inSelection ? this.state.selection : this.world.bounds();
    if (!box) throw new Error('There are no blocks to export.');
    const trimmed = Volume.fromWorld(this.world, box).trimmed();
    if (!trimmed) throw new Error('There are no blocks to export.');
    const volume = trimmed.volume.clone();
    const target = targetVersion(this.state.target);

    // Names the target release knew under another name.
    const map = new Map<number, number>();
    for (let i = 0; i < volume.data.length; i++) {
      const id = volume.data[i];
      if (id === AIR) continue;
      let out = map.get(id);
      if (out === undefined) {
        const s = stateOf(id);
        const name = downgradeBlockName(s.name, target.dataVersion);
        out = name === s.name ? id : stateId(name, s.props as Record<string, string>);
        map.set(id, out);
      }
      volume.data[i] = out;
    }

    const doc = this.state.doc;
    const realBox: Box = {
      min: [box.min[0] + trimmed.offset[0], box.min[1] + trimmed.offset[1], box.min[2] + trimmed.offset[2]],
      max: [0, 0, 0],
    };
    realBox.max = [realBox.min[0] + volume.sx - 1, realBox.min[1] + volume.sy - 1, realBox.min[2] + volume.sz - 1];
    let thumbnail: Uint8Array | undefined;
    if (format === 'axiom') {
      const layers = this.state.layers;
      if (layers.enabled) this.viewport.setLayerRange(-Infinity, Infinity);
      try {
        // The picture shows the build from the side it is being looked at.
        const yaw = (this.viewport.yaw * 180) / Math.PI;
        const pitch = Math.min(60, Math.max(15, (this.viewport.pitch * 180) / Math.PI));
        thumbnail = await this.viewport.capture(256, realBox, yaw, pitch);
      } catch {
        thumbnail = undefined;
      }
      if (layers.enabled) this.setLayers({});
    }
    const now = Date.now();
    const schematic: Schematic = {
      name: doc.name.trim() || 'Untitled build',
      author: doc.author.trim(),
      description: doc.description,
      volume,
      createdAt: now,
      modifiedAt: now,
    };
    const bytes = exportSchematic(format, schematic, { target, thumbnail, spongeVersion, now });
    const info = FORMATS.find((f) => f.id === format)!;
    const safe = schematic.name.replace(/[^\w\-. ]+/g, '').trim().replace(/\s+/g, '_') || 'build';
    return { bytes, fileName: safe + info.extension };
  }

  download(bytes: Uint8Array, fileName: string) {
    const blob = new Blob([bytes as BlobPart], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }

  // ------------------------------------------------------------------ autosave

  private scheduleAutosave(force = false) {
    if (force) this.savedRevision = -1;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => void this.autosave(), 1500);
  }

  async autosave() {
    if (this.floating?.tx) return; // mid-move: the lifted blocks are not in the world right now
    if (this.savedRevision === this.world.revision) return;
    const revision = this.world.revision;
    try {
      const bounds = this.world.bounds();
      const v = this.viewport;
      const base = {
        doc: this.state.doc,
        camera: { target: [v.target.x, v.target.y, v.target.z] as [number, number, number], yaw: v.yaw, pitch: v.pitch, distance: v.distance },
      };
      if (!bounds) {
        await idbSet(AUTOSAVE_KEY, { ...base, bytes: new Uint8Array(0), origin: [0, 0, 0] } satisfies Autosave);
      } else {
        const volume = Volume.fromWorld(this.world, bounds);
        const bytes = exportSchematic(
          'litematic',
          { name: base.doc.name, author: base.doc.author, description: base.doc.description, volume },
          { target: TARGET_VERSIONS[0] },
        );
        await idbSet(AUTOSAVE_KEY, { ...base, bytes, origin: bounds.min } satisfies Autosave);
      }
      this.savedRevision = revision;
    } catch (err) {
      console.warn('Autosave failed', err);
    }
  }

  private async restoreAutosave() {
    try {
      const saved = await idbGet<Autosave>(AUTOSAVE_KEY);
      if (!saved) return;
      if (saved.bytes.length > 0) {
        const schematic = importSchematic('autosave.litematic', saved.bytes);
        const v = schematic.volume;
        const [ox, oy, oz] = saved.origin;
        let i = 0;
        for (let y = 0; y < v.sy; y++) {
          for (let z = 0; z < v.sz; z++) {
            for (let x = 0; x < v.sx; x++, i++) {
              const id = v.data[i];
              if (id === AIR) continue;
              this.world.set(ox + x, oy + y, oz + z, id);
              const be = v.blockEntities.get(i);
              if (be) this.world.setBlockEntity(ox + x, oy + y, oz + z, be);
            }
          }
        }
      }
      this.patch({ doc: { ...this.state.doc, ...saved.doc } });
      const c = saved.camera;
      if (c) {
        this.viewport.target.set(c.target[0], c.target[1], c.target[2]);
        this.viewport.distance = c.distance;
        this.viewport.setView(c.yaw, c.pitch);
      }
      this.savedRevision = this.world.revision;
    } catch (err) {
      console.warn('The saved build could not be restored', err);
    }
  }

  // ------------------------------------------------------------------ input

  private refreshHover() {
    if (this.hoverQueued || !this.lastPointer || this.floating) return;
    this.hoverQueued = true;
    requestAnimationFrame(() => {
      this.hoverQueued = false;
      if (this.lastPointer && !this.floating) this.tool.onHover(this.lastPointer);
    });
  }

  private updateHoverInfo(e: PointerInfo) {
    const hit = this.pick(e);
    const prev = this.state.hover;
    if (!hit) {
      if (prev) this.patch({ hover: null });
      return;
    }
    const pos = hit.ground ? this.adjacent(hit) : [hit.x, hit.y, hit.z];
    if (!prev || prev.x !== pos[0] || prev.y !== pos[1] || prev.z !== pos[2] || prev.id !== hit.id) {
      this.patch({ hover: { x: pos[0], y: pos[1], z: pos[2], id: hit.id } });
    }
  }

  private bindViewport() {
    const v = this.viewport;
    v.events = {
      toolDown: (e) => {
        this.lastPointer = e;
        if (this.floating) {
          const hit = this.pick(e);
          const f = this.floating;
          this.floatMoved = false;
          if (hit) {
            const cell = this.adjacent(hit);
            this.floatGrab = [f.x - cell[0], f.y - cell[1], f.z - cell[2]];
          }
          return;
        }
        if (e.alt) {
          this.pickBlockAt(e);
          return;
        }
        this.tool.onDown(e);
      },
      toolMove: (e, dragging) => {
        this.lastPointer = e;
        if (this.floating) {
          if (dragging && this.floatGrab) {
            const hit = this.pick(e);
            if (hit) {
              const cell = this.adjacent(hit);
              const f = this.floating;
              const nx = cell[0] + this.floatGrab[0];
              const ny = cell[1] + this.floatGrab[1];
              const nz = cell[2] + this.floatGrab[2];
              if (nx !== f.x || ny !== f.y || nz !== f.z) {
                this.floatMoved = true;
                this.moveFloating(nx - f.x, ny - f.y, nz - f.z);
              }
            }
          }
          return;
        }
        if (dragging) this.tool.onDrag(e);
        else this.tool.onHover(e);
        this.updateHoverInfo(e);
      },
      toolUp: (e) => {
        if (this.floating) {
          if (!this.floatMoved) {
            // A plain click puts the floating blocks where the pointer is.
            const hit = this.pick(e);
            if (hit) {
              const cell = this.adjacent(hit);
              const f = this.floating;
              this.moveFloating(cell[0] - Math.floor(f.volume.sx / 2) - f.x, cell[1] - f.y, cell[2] - Math.floor(f.volume.sz / 2) - f.z);
            }
          }
          this.floatGrab = null;
          return;
        }
        this.tool.onUp(e);
      },
      toolCancel: () => {
        this.floatGrab = null;
        if (!this.floating) this.tool.onCancel();
      },
      secondaryClick: (e) => {
        if (!this.floating) this.tool.onSecondary(e);
      },
      middleClick: (e) => this.pickBlockAt(e),
      wheel: (delta, e) => (this.floating ? false : this.tool.onWheel(delta, e)),
      leave: () => {
        this.lastPointer = null;
        if (!this.floating) {
          this.viewport.setHover(null);
          if (!this.tool.busy) this.viewport.setGhost(null);
        }
        if (this.state.hover) this.patch({ hover: null });
      },
      frame: () => this.frame(),
      cameraChanged: () => this.scheduleAutosave(true),
    };
  }

  private frame() {
    const pending = this.viewport.pending;
    if (pending !== this.state.pendingChunks && (pending === 0 || Math.abs(pending - this.state.pendingChunks) > 8)) {
      this.patch({ pendingChunks: pending });
    }
    if (this.held.size === 0) return;
    let forward = 0;
    let right = 0;
    let up = 0;
    if (this.held.has('w')) forward += 1;
    if (this.held.has('s')) forward -= 1;
    if (this.held.has('d')) right += 1;
    if (this.held.has('a')) right -= 1;
    if (this.held.has('e')) up += 1;
    if (this.held.has('q')) up -= 1;
    if (forward || right || up) this.viewport.walk(forward * 0.6, right * 0.6, up * 0.6);
  }

  /** Arrow-key directions turned to match the view. */
  private viewStep(key: string): [number, number] {
    const v = this.viewport;
    const fx = -Math.sin(v.yaw);
    const fz = -Math.cos(v.yaw);
    const forward: [number, number] = Math.abs(fx) > Math.abs(fz) ? [Math.sign(fx), 0] : [0, Math.sign(fz)];
    const right: [number, number] = [-forward[1], forward[0]];
    switch (key) {
      case 'ArrowUp':
        return forward;
      case 'ArrowDown':
        return [-forward[0], -forward[1]];
      case 'ArrowRight':
        return right;
      default:
        return [-right[0], -right[1]];
    }
  }

  private bindKeys() {
    const typing = (target: EventTarget | null) => {
      const el = target as HTMLElement | null;
      return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
    };

    const down = (e: KeyboardEvent) => {
      if (typing(e.target)) return;
      if (this.state.dialog) {
        if (e.key === 'Escape') this.openDialog(null);
        return;
      }
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const mod = e.ctrlKey || e.metaKey;

      if (mod) {
        let handled = true;
        if (key === 'z') e.shiftKey ? this.redo() : this.undo();
        else if (key === 'y') this.redo();
        else if (key === 'c') this.copy();
        else if (key === 'x') this.cut();
        else if (key === 'v') this.paste();
        else if (key === 'd') this.duplicateSelection();
        else if (key === 'a') this.selectAll();
        else if (key === 'e' || key === 's') this.openDialog('export');
        else if (key === 'o') document.getElementById('file-input')?.click();
        else handled = false;
        if (handled) e.preventDefault();
        return;
      }

      if (this.floating) {
        let handled = true;
        if (key === 'Enter') this.placeFloating(e.shiftKey);
        else if (key === 'Escape') this.cancelFloating();
        else if (key === 'r') this.rotateFloating(e.shiftKey ? 3 : 1);
        else if (key === 'm') this.flipFloating(e.shiftKey ? 'z' : 'x');
        else if (key === 'PageUp') this.moveFloating(0, 1, 0);
        else if (key === 'PageDown') this.moveFloating(0, -1, 0);
        else if (key.startsWith('Arrow')) {
          if (e.shiftKey && (key === 'ArrowUp' || key === 'ArrowDown')) this.moveFloating(0, key === 'ArrowUp' ? 1 : -1, 0);
          else {
            const [dx, dz] = this.viewStep(key);
            this.moveFloating(dx, 0, dz);
          }
        } else handled = false;
        if (handled) {
          e.preventDefault();
          return;
        }
      }

      if (this.tool.onKey(key, e)) {
        e.preventDefault();
        return;
      }

      const toolKeys: Record<string, ToolId> = { v: 'select', b: 'place', x: 'erase', p: 'brush', l: 'line', u: 'shape', g: 'fill', t: 'extrude', i: 'pick' };
      if (toolKeys[key] && !e.shiftKey) {
        this.setTool(toolKeys[key]);
        return;
      }
      if (key >= '1' && key <= '9') {
        this.setSlot(Number(key) - 1);
        return;
      }
      if ('wasdqe'.includes(key) && key.length === 1) {
        this.held.add(key);
        this.viewport.invalidate();
        return;
      }
      let handled = true;
      if (key === 'Delete' || key === 'Backspace') this.deleteSelection();
      else if (key === 'Escape') this.setSelection(null);
      else if (key === 'f') this.focus();
      else if (key === 'r' && this.state.selection) this.transformSelection(e.shiftKey ? 'ccw' : 'cw');
      else if (key === 'm' && this.state.selection) this.transformSelection(e.shiftKey ? 'flipZ' : 'flipX');
      else if (key === 'PageUp') this.stepLayer(1);
      else if (key === 'PageDown') this.stepLayer(-1);
      else if (key === '[') this.setOptions({ brushSize: Math.max(1, this.state.options.brushSize - 1) });
      else if (key === ']') this.setOptions({ brushSize: Math.min(32, this.state.options.brushSize + 1) });
      else if (key === '?') this.openDialog('shortcuts');
      else if (key.startsWith('Arrow') && this.state.selection) {
        if (e.shiftKey && (key === 'ArrowUp' || key === 'ArrowDown')) this.nudgeSelection(0, key === 'ArrowUp' ? 1 : -1, 0);
        else {
          const [dx, dz] = this.viewStep(key);
          this.nudgeSelection(dx, 0, dz);
        }
      } else handled = false;
      if (handled) e.preventDefault();
    };

    const up = (e: KeyboardEvent) => {
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      this.held.delete(key);
    };
    const blur = () => this.held.clear();
    const hidden = () => {
      if (document.visibilityState === 'hidden') void this.autosave();
    };

    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    document.addEventListener('visibilitychange', hidden);
    this.disposers.push(() => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
      document.removeEventListener('visibilitychange', hidden);
    });
  }

  /** The largest box tools preview as real blocks; beyond it only an outline is shown. */
  canGhost(box: Box): boolean {
    return boxVolume(box) <= MAX_GHOST_CELLS;
  }

  boxFrom(a: readonly number[], b: readonly number[]): Box {
    return boxFromCorners(a, b);
  }
}

export const editor = new Editor();
