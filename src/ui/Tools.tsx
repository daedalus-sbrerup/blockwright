import {
  ArrowUpFromLine,
  Box,
  Eraser,
  FlipHorizontal2,
  FlipVertical2,
  PaintBucket,
  Paintbrush,
  Pipette,
  RotateCcw,
  RotateCw,
  Shapes,
  Slash,
  SquareDashed,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { displayName, stateOf } from '../core/blocks';
import type { BrushShape, ShapeFill, ShapeKind } from '../core/shapes';
import { editor } from '../editor/editor';
import { useEditor, type ToolId, type ToolOptions as Options } from '../editor/store';
import { BlockIcon } from './BlockIcon';

const TOOLS: { id: ToolId; label: string; key: string; icon: ReactNode; tip: string }[] = [
  { id: 'select', label: 'Select', key: 'V', icon: <SquareDashed size={19} />, tip: 'Drag to select a box. The wheel changes its height; Shift+click extends it.' },
  { id: 'place', label: 'Place', key: 'B', icon: <Box size={19} />, tip: 'Click or drag to place blocks. Right-click removes one. Alt+click picks a block.' },
  { id: 'erase', label: 'Erase', key: 'X', icon: <Eraser size={19} />, tip: 'Click or drag to remove blocks, one layer per stroke.' },
  { id: 'brush', label: 'Brush', key: 'P', icon: <Paintbrush size={19} />, tip: 'Drag to add, repaint or erase with a round or square brush. [ and ] change the size.' },
  { id: 'line', label: 'Line', key: 'L', icon: <Slash size={19} />, tip: 'Drag from one point to another. Shift keeps the line level.' },
  { id: 'shape', label: 'Shape', key: 'U', icon: <Shapes size={19} />, tip: 'Drag out a box, sphere, cylinder, pyramid or cone. Wheel: height. Shift: equal sides. Ctrl: carve.' },
  { id: 'fill', label: 'Fill', key: 'G', icon: <PaintBucket size={19} />, tip: 'Click a block to change it and every connected block like it.' },
  { id: 'extrude', label: 'Extrude', key: 'T', icon: <ArrowUpFromLine size={19} />, tip: 'Drag a surface outwards to add layers, inwards to remove them.' },
  { id: 'pick', label: 'Pick', key: 'I', icon: <Pipette size={19} />, tip: 'Click a block to make it the current block.' },
];

export function ToolRail() {
  const tool = useEditor((s) => s.tool);
  return (
    <nav className="rail" aria-label="Tools">
      {TOOLS.map((t, i) => (
        <div key={t.id} style={{ display: 'contents' }}>
          {(i === 1 || i === 4 || i === 8) && <div className="rail-sep" />}
          <button
            className={`tool-btn${tool === t.id ? ' active' : ''}`}
            title={`${t.label} (${t.key})\n${t.tip}`}
            aria-label={t.label}
            aria-pressed={tool === t.id}
            onClick={() => editor.setTool(t.id)}
          >
            {t.icon}
            <span className="key">{t.key}</span>
          </button>
        </div>
      ))}
    </nav>
  );
}

function Seg<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <span className="seg">
      {options.map(([v, label]) => (
        <button key={v} className={v === value ? 'on' : ''} onClick={() => onChange(v)}>
          {label}
        </button>
      ))}
    </span>
  );
}

function Check({ checked, onChange, children, title }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode; title?: string }) {
  return (
    <label className="check" title={title}>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {children}
    </label>
  );
}

export function ToolOptions() {
  const tool = useEditor((s) => s.tool);
  const o = useEditor((s) => s.options);
  const floating = useEditor((s) => s.floating);
  if (floating) return null;
  const info = TOOLS.find((t) => t.id === tool)!;
  const set = (patch: Partial<Options>) => editor.setOptions(patch);
  const building = tool === 'place' || tool === 'brush' || tool === 'line' || tool === 'shape' || tool === 'fill' || tool === 'extrude' || tool === 'erase';

  return (
    <div className="tool-options">
      <span className="title">{info.label}</span>
      {tool === 'place' && (
        <Check checked={o.autoOrient} onChange={(v) => set({ autoOrient: v })} title="Turn stairs, logs, doors and the like the way they are clicked into place">
          Auto-orient
        </Check>
      )}
      {tool === 'brush' && (
        <>
          <Seg value={o.brushMode} options={[['add', 'Add'], ['paint', 'Repaint'], ['erase', 'Erase']]} onChange={(v) => set({ brushMode: v })} />
          <Seg<BrushShape> value={o.brushShape} options={[['sphere', 'Round'], ['cube', 'Square'], ['diamond', 'Diamond']]} onChange={(v) => set({ brushShape: v })} />
          <span className="opt">
            Size
            <input type="range" min={1} max={24} value={o.brushSize} onChange={(e) => set({ brushSize: Number(e.target.value) })} />
            <b>{o.brushSize}</b>
          </span>
        </>
      )}
      {tool === 'shape' && (
        <>
          <Seg<ShapeKind>
            value={o.shapeKind}
            options={[['box', 'Box'], ['ellipsoid', 'Sphere'], ['cylinder', 'Cylinder'], ['pyramid', 'Pyramid'], ['cone', 'Cone']]}
            onChange={(v) => set({ shapeKind: v })}
          />
          <Seg<ShapeFill> value={o.shapeFill} options={[['solid', 'Solid'], ['hollow', 'Hollow'], ['frame', 'Frame']]} onChange={(v) => set({ shapeFill: v })} />
          <Check checked={o.shapeCentered} onChange={(v) => set({ shapeCentered: v })} title="Drag from the middle of the shape instead of a corner">
            From centre
          </Check>
        </>
      )}
      {tool === 'fill' && (
        <Seg
          value={o.fillMode}
          options={[['connected', 'Connected'], ['all', 'Every one'], ['air', 'Empty space']]}
          onChange={(v) => set({ fillMode: v })}
        />
      )}
      {tool === 'extrude' && (
        <Check checked={o.extrudeSameBlock} onChange={(v) => set({ extrudeSameBlock: v })} title="Only take the clicked kind of block, not the whole surface">
          Same block only
        </Check>
      )}
      {building && (
        <Check checked={o.autoConnect} onChange={(v) => set({ autoConnect: v })} title="Join fences, walls, panes and stairs to their neighbours">
          Connect
        </Check>
      )}
      <span className="tip hide-small">{info.tip}</span>
    </div>
  );
}

export function FloatingBar() {
  const floating = useEditor((s) => s.floating);
  const pasteAir = useEditor((s) => s.options.pasteAir);
  if (!floating) return null;
  return (
    <div className="floating-bar" role="toolbar" aria-label={floating.label}>
      <b>{floating.label}</b>
      <span className="muted">
        {floating.size[0]} × {floating.size[1]} × {floating.size[2]} at {floating.pos.join(', ')}
      </span>
      <button className="icon-btn" title="Turn a quarter clockwise (R)" onClick={() => editor.rotateFloating(1)}>
        <RotateCw size={16} />
      </button>
      <button className="icon-btn" title="Turn a quarter anticlockwise (Shift+R)" onClick={() => editor.rotateFloating(3)}>
        <RotateCcw size={16} />
      </button>
      <button className="icon-btn" title="Mirror east–west (M)" onClick={() => editor.flipFloating('x')}>
        <FlipHorizontal2 size={16} />
      </button>
      <button className="icon-btn" title="Mirror north–south (Shift+M)" onClick={() => editor.flipFloating('z')}>
        <FlipHorizontal2 size={16} style={{ transform: 'rotate(90deg) scaleY(0.8)' }} />
      </button>
      <button className="icon-btn" title="Turn upside down" onClick={() => editor.flipFloating('y')}>
        <FlipVertical2 size={16} />
      </button>
      <Check checked={pasteAir} onChange={(v) => editor.setOptions({ pasteAir: v })} title="Also clear the cells that are empty in the pasted blocks">
        Overwrite with air
      </Check>
      <button className="btn small" onClick={() => editor.cancelFloating()}>
        Cancel <span className="kbd">Esc</span>
      </button>
      <button className="btn small primary" onClick={() => editor.placeFloating(false)}>
        Place <span className="kbd" style={{ color: 'inherit', opacity: 0.7 }}>Enter</span>
      </button>
    </div>
  );
}

export function Hotbar() {
  const hotbar = useEditor((s) => s.hotbar);
  const slot = useEditor((s) => s.slot);
  return (
    <div className="hotbar" role="listbox" aria-label="Hotbar">
      {hotbar.map((id, i) => (
        <button
          key={i}
          className={`slot${i === slot ? ' active' : ''}`}
          title={`${displayName(stateOf(id).name)} (${i + 1})`}
          aria-selected={i === slot}
          role="option"
          onClick={() => editor.setSlot(i)}
        >
          <span className="num">{i + 1}</span>
          <BlockIcon id={id} size={34} />
        </button>
      ))}
    </div>
  );
}

export function HintPill() {
  const hint = useEditor((s) => s.hint);
  if (!hint) return null;
  return <div className="hint-pill">{hint}</div>;
}

export function StatusBar() {
  const hover = useEditor((s) => s.hover);
  const selection = useEditor((s) => s.selection);
  const stats = useEditor((s) => s.stats);
  const pending = useEditor((s) => s.pendingChunks);
  const layers = useEditor((s) => s.layers);
  const mirror = useEditor((s) => s.mirror);
  return (
    <footer className="status">
      <span className="mono" style={{ minWidth: 150 }}>
        {hover ? (
          <>
            <b>
              {hover.x}, {hover.y}, {hover.z}
            </b>
            {hover.id !== 0 && <> · {displayName(stateOf(hover.id).name)}</>}
          </>
        ) : (
          '—'
        )}
      </span>
      {selection && (
        <span className="mono">
          Selection <b>{selection.max[0] - selection.min[0] + 1} × {selection.max[1] - selection.min[1] + 1} × {selection.max[2] - selection.min[2] + 1}</b>
        </span>
      )}
      {layers.enabled && (
        <span>
          {layers.single ? 'Layer' : 'Up to layer'} <b>{layers.y}</b>
        </span>
      )}
      {(mirror.x || mirror.z) && <span>Mirror {mirror.x && mirror.z ? 'both ways' : mirror.x ? 'east–west' : 'north–south'}</span>}
      <span className="spacer" />
      {pending > 0 && <span>Building view… {pending}</span>}
      <span className="mono">
        <b>{stats.blocks.toLocaleString()}</b> blocks
        {stats.size && <> · {stats.size[0]} × {stats.size[1]} × {stats.size[2]}</>}
      </span>
    </footer>
  );
}

export function Toasts() {
  const toasts = useEditor((s) => s.toasts);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`} onClick={() => editor.dismissToast(t.id)}>
          {t.text}
        </div>
      ))}
    </div>
  );
}
