// What the interface shows. The editor writes this state; components read it and call the editor.

import { create } from 'zustand';
import type { BrushShape, ShapeFill, ShapeKind } from '../core/shapes';
import type { Box } from '../core/world';

export type ToolId = 'select' | 'place' | 'erase' | 'brush' | 'line' | 'shape' | 'fill' | 'extrude' | 'pick';

export type DialogId = 'export' | 'replace' | 'shortcuts' | 'new' | 'about' | 'stack' | 'import';

export interface Toast {
  id: number;
  text: string;
  kind: 'info' | 'error' | 'success';
}

export interface ToolOptions {
  /** Turn stairs, logs, doors and the like the way they were clicked into place. */
  autoOrient: boolean;
  /** Join fences, walls, panes and stairs to their neighbours after an edit. */
  autoConnect: boolean;
  brushSize: number;
  brushShape: BrushShape;
  brushMode: 'add' | 'paint' | 'erase';
  shapeKind: ShapeKind;
  shapeFill: ShapeFill;
  shapeCentered: boolean;
  fillMode: 'connected' | 'all' | 'air';
  extrudeSameBlock: boolean;
  /** Pasted and moved blocks also carry their empty cells, clearing what was there. */
  pasteAir: boolean;
}

export interface FloatingInfo {
  label: string;
  size: [number, number, number];
  pos: [number, number, number];
}

export interface HoverInfo {
  x: number;
  y: number;
  z: number;
  id: number;
}

export interface EditorState {
  ready: boolean;
  loadingText: string;
  fallbackAssets: boolean;
  tool: ToolId;
  hotbar: number[];
  slot: number;
  recent: number[];
  options: ToolOptions;
  selection: Box | null;
  floating: FloatingInfo | null;
  hover: HoverInfo | null;
  /** A short note from the active tool, such as the size of the shape being dragged. */
  hint: string;
  mirror: { x: boolean; z: boolean; px: number; pz: number };
  layers: { enabled: boolean; single: boolean; y: number };
  gridVisible: boolean;
  gridY: number;
  doc: { name: string; author: string; description: string };
  /** Release the build is meant for (id from TARGET_VERSIONS). */
  target: string;
  stats: { blocks: number; size: [number, number, number] | null; revision: number };
  history: { canUndo: boolean; canRedo: boolean; undoLabel?: string; redoLabel?: string };
  dialog: DialogId | null;
  toasts: Toast[];
  icons: { url: string; done: number; total: number };
  pendingChunks: number;
  hasClipboard: boolean;
}

export const DEFAULT_OPTIONS: ToolOptions = {
  autoOrient: true,
  autoConnect: true,
  brushSize: 3,
  brushShape: 'sphere',
  brushMode: 'add',
  shapeKind: 'box',
  shapeFill: 'solid',
  shapeCentered: false,
  fillMode: 'connected',
  extrudeSameBlock: false,
  pasteAir: false,
};

export const useEditor = create<EditorState>(() => ({
  ready: false,
  loadingText: 'Starting…',
  fallbackAssets: false,
  tool: 'place',
  hotbar: [],
  slot: 0,
  recent: [],
  options: DEFAULT_OPTIONS,
  selection: null,
  floating: null,
  hover: null,
  hint: '',
  mirror: { x: false, z: false, px: 0, pz: 0 },
  layers: { enabled: false, single: false, y: 0 },
  gridVisible: true,
  gridY: 0,
  doc: { name: 'Untitled build', author: '', description: '' },
  target: '',
  stats: { blocks: 0, size: null, revision: 0 },
  history: { canUndo: false, canRedo: false },
  dialog: null,
  toasts: [],
  icons: { url: '', done: 0, total: 0 },
  pendingChunks: 0,
  hasClipboard: false,
}));
