import {
  Blocks,
  ClipboardPaste,
  Copy,
  CopyPlus,
  Eye,
  FlipHorizontal2,
  FlipVertical2,
  ListChecks,
  Move,
  PaintBucket,
  Replace,
  RotateCcw,
  RotateCw,
  Scan,
  Scissors,
  Search,
  SquareDashed,
  SquareStack,
  Trash2,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { DATA_VERSION_ID, defaultStateId, displayName, existsIn, stateOf, withProps } from '../core/blocks';
import { materialList, stackText } from '../core/materials';
import type { Box } from '../core/world';
import { editor } from '../editor/editor';
import { useEditor } from '../editor/store';
import { BlockIcon } from './BlockIcon';
import { CATEGORIES, searchBlocks, type Category } from './catalog';

type Tab = 'blocks' | 'selection' | 'materials' | 'view';

export function SidePanel() {
  const [tab, setTab] = useState<Tab>('blocks');
  const tabs: [Tab, string, React.ReactNode][] = [
    ['blocks', 'Blocks', <Blocks size={17} key="i" />],
    ['selection', 'Selection', <SquareDashed size={17} key="i" />],
    ['materials', 'Materials', <ListChecks size={17} key="i" />],
    ['view', 'View', <Eye size={17} key="i" />],
  ];
  return (
    <aside className="side">
      <div className="tabs" role="tablist">
        {tabs.map(([id, label, icon]) => (
          <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>
            {icon}
            {label}
          </button>
        ))}
      </div>
      {tab === 'blocks' && <BlocksTab />}
      {tab === 'selection' && <SelectionTab />}
      {tab === 'materials' && <MaterialsTab />}
      {tab === 'view' && <ViewTab />}
    </aside>
  );
}

// ---------------------------------------------------------------------------- blocks

function BlocksTab() {
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<Category>('all');
  const current = useEditor((s) => s.hotbar[s.slot]);
  const recent = useEditor((s) => s.recent);
  const target = useEditor((s) => s.target);
  const currentBlock = stateOf(current).block;
  const results = useMemo(() => searchBlocks(query, category), [query, category]);
  const showRecent = query === '' && category === 'all' && recent.length > 0;

  return (
    <div className="panel flush">
      <div className="palette-head">
        <div className="search">
          <Search size={15} />
          <input type="search" placeholder="Search blocks" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search blocks" />
        </div>
        <div className="chips">
          {CATEGORIES.map(([id, label]) => (
            <button key={id} className={`chip${category === id ? ' on' : ''}`} onClick={() => setCategory(id)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      <div className="palette-grid">
        {showRecent && (
          <>
            <h4>Recent</h4>
            {recent.map((id) => {
              const s = stateOf(id);
              return (
                <button key={`r${id}`} className={`pal${id === current ? ' on' : ''}`} title={displayName(s.name)} onClick={() => editor.setCurrentBlock(id)}>
                  <BlockIcon id={id} size={36} />
                </button>
              );
            })}
            <h4>All blocks</h4>
          </>
        )}
        {results.map((b) => {
          const newer = !existsIn(b.name, target);
          return (
            <button
              key={b.name}
              className={`pal${b.name === currentBlock ? ' on' : ''}${newer ? ' newer' : ''}`}
              title={newer ? `${b.label}\nNot in Minecraft ${target}` : b.label}
              onClick={() => editor.setCurrentBlock(defaultStateId(b.name))}
            >
              <BlockIcon block={b.name} size={36} />
            </button>
          );
        })}
        {results.length === 0 && <div className="palette-empty">No block matches “{query}”.</div>}
      </div>
      <CurrentBlock />
    </div>
  );
}

const ORIENTATION_PROPS = new Set(['facing', 'axis', 'half', 'type', 'face', 'rotation', 'hanging', 'vertical_direction', 'attachment']);
const CONNECTION_PROPS = new Set(['north', 'east', 'south', 'west', 'up', 'shape']);

function CurrentBlock() {
  const id = useEditor((s) => s.hotbar[s.slot]);
  const autoOrient = useEditor((s) => s.options.autoOrient);
  const autoConnect = useEditor((s) => s.options.autoConnect);
  const target = useEditor((s) => s.target);
  const state = stateOf(id);
  const props = state.def ? Object.entries(state.def.props) : [];
  const set = (key: string, value: string) => editor.setSlotState(withProps(id, { [key]: value }));
  const overridden = props.filter(([k]) => (autoOrient && ORIENTATION_PROPS.has(k)) || (autoConnect && CONNECTION_PROPS.has(k) && /(_fence|_wall|_pane|_bars|_stairs)$/.test(state.block)));

  return (
    <div className="current-block">
      <div className="current-head">
        <BlockIcon id={id} size={40} />
        <div>
          <div className="name">{displayName(state.name)}</div>
          <div className="id">{state.name}</div>
        </div>
      </div>
      {state.def && !existsIn(state.block, target) && (
        <div className="note warn">This block does not exist in Minecraft {target}, the version this build is exported for.</div>
      )}
      {props.map(([key, values]) => (
        <div className="prop" key={key}>
          <span title={key}>{key.replace(/_/g, ' ')}</span>
          {values.length <= 6 ? (
            <span className="seg">
              {values.map((v) => (
                <button key={v} className={state.props[key] === v ? 'on' : ''} onClick={() => set(key, v)}>
                  {v.replace(/_/g, ' ')}
                </button>
              ))}
            </span>
          ) : (
            <select value={state.props[key]} onChange={(e) => set(key, e.target.value)}>
              {values.map((v) => (
                <option key={v} value={v}>
                  {v}
                </option>
              ))}
            </select>
          )}
        </div>
      ))}
      {overridden.length > 0 && (
        <div className="faint">
          {overridden.map(([k]) => k.replace(/_/g, ' ')).join(', ')} {overridden.length === 1 ? 'is' : 'are'} set when the block is placed. Turn off
          Auto-orient{autoConnect ? ' and Connect' : ''} to place exactly this state.
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------- selection

function NumberField({ value, onChange, label }: { value: number; onChange: (v: number) => void; label: string }) {
  return (
    <input
      type="number"
      className="num-input"
      aria-label={label}
      value={value}
      onChange={(e) => {
        const v = Number(e.target.value);
        if (Number.isFinite(v)) onChange(Math.round(v));
      }}
    />
  );
}

function SelectionTab() {
  const selection = useEditor((s) => s.selection);
  const hasClipboard = useEditor((s) => s.hasClipboard);
  const blocks = useEditor((s) => s.stats.blocks);
  const current = useEditor((s) => s.hotbar[s.slot]);

  const edit = (corner: 'min' | 'max', axis: number, value: number) => {
    if (!selection) return;
    const next: Box = { min: [...selection.min], max: [...selection.max] };
    next[corner][axis] = value;
    for (let a = 0; a < 3; a++) {
      if (next.min[a] > next.max[a]) [next.min[a], next.max[a]] = [next.max[a], next.min[a]];
    }
    editor.setSelection(next);
  };

  return (
    <div className="panel">
      <div className="section">
        <h3>Area</h3>
        {selection ? (
          <>
            <div className="row nowrap">
              <label style={{ width: 34 }}>From</label>
              {[0, 1, 2].map((a) => (
                <NumberField key={a} label={`From ${'xyz'[a]}`} value={selection.min[a]} onChange={(v) => edit('min', a, v)} />
              ))}
            </div>
            <div className="row nowrap">
              <label style={{ width: 34 }}>To</label>
              {[0, 1, 2].map((a) => (
                <NumberField key={a} label={`To ${'xyz'[a]}`} value={selection.max[a]} onChange={(v) => edit('max', a, v)} />
              ))}
            </div>
            <div className="faint">
              {selection.max[0] - selection.min[0] + 1} × {selection.max[1] - selection.min[1] + 1} × {selection.max[2] - selection.min[2] + 1} blocks. Arrow keys
              move the box; Shift+↑/↓ moves it up and down.
            </div>
          </>
        ) : (
          <div className="note">Nothing is selected. Drag with the Select tool (V), or select the whole build.</div>
        )}
        <div className="row">
          <button className="btn small" disabled={blocks === 0} onClick={() => editor.selectAll()}>
            Select all <span className="kbd">Ctrl+A</span>
          </button>
          <button className="btn small" disabled={!selection} onClick={() => editor.setSelection(null)}>
            Deselect <span className="kbd">Esc</span>
          </button>
        </div>
      </div>

      <div className="section">
        <h3>Clipboard</h3>
        <div className="grid-3">
          <button className="btn small" disabled={!selection} onClick={() => editor.copy()} title="Ctrl+C">
            <Copy size={14} /> Copy
          </button>
          <button className="btn small" disabled={!selection} onClick={() => editor.cut()} title="Ctrl+X">
            <Scissors size={14} /> Cut
          </button>
          <button className="btn small" disabled={!hasClipboard} onClick={() => editor.paste()} title="Ctrl+V">
            <ClipboardPaste size={14} /> Paste
          </button>
          <button className="btn small" disabled={!selection} onClick={() => editor.moveSelection()} title="Lift the blocks and put them down elsewhere">
            <Move size={14} /> Move
          </button>
          <button className="btn small" disabled={!selection} onClick={() => editor.duplicateSelection()} title="Ctrl+D">
            <CopyPlus size={14} /> Duplicate
          </button>
          <button className="btn small" disabled={!selection} onClick={() => editor.openDialog('stack')} title="Repeat the selection in a row">
            <SquareStack size={14} /> Stack…
          </button>
        </div>
      </div>

      <div className="section">
        <h3>Change</h3>
        <div className="grid-3">
          <button className="btn small" disabled={!selection} onClick={() => editor.transformSelection('cw')} title="Turn a quarter clockwise (R)">
            <RotateCw size={14} /> Turn
          </button>
          <button className="btn small" disabled={!selection} onClick={() => editor.transformSelection('ccw')} title="Turn a quarter anticlockwise (Shift+R)">
            <RotateCcw size={14} /> Turn
          </button>
          <button className="btn small" disabled={!selection} onClick={() => editor.transformSelection('flipY')} title="Turn upside down">
            <FlipVertical2 size={14} /> Flip
          </button>
          <button className="btn small" disabled={!selection} onClick={() => editor.transformSelection('flipX')} title="Mirror east–west (M)">
            <FlipHorizontal2 size={14} /> E–W
          </button>
          <button className="btn small" disabled={!selection} onClick={() => editor.transformSelection('flipZ')} title="Mirror north–south (Shift+M)">
            <FlipHorizontal2 size={14} /> N–S
          </button>
          <button className="btn small" disabled={!selection} onClick={() => editor.hollowSelection()} title="Remove the blocks that cannot be seen from outside">
            <Scan size={14} /> Hollow
          </button>
        </div>
        <div className="grid-2">
          <button className="btn small" disabled={!selection} onClick={() => editor.fillSelection()} title="Fill the whole area with the current block">
            <PaintBucket size={14} /> Fill with <BlockIcon id={current} size={18} />
          </button>
          <button className="btn small danger" disabled={!selection} onClick={() => editor.deleteSelection()} title="Delete">
            <Trash2 size={14} /> Clear
          </button>
        </div>
        <button className="btn small" disabled={blocks === 0} onClick={() => editor.openDialog('replace')}>
          <Replace size={14} /> Replace blocks…
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------- materials

function MaterialsTab() {
  const revision = useEditor((s) => s.stats.revision);
  const selection = useEditor((s) => s.selection);
  const [onlySelection, setOnlySelection] = useState(false);
  const scoped = onlySelection && !!selection;
  const list = useMemo(
    () => materialList(editor.world.histogram(scoped ? selection! : undefined)),
    // The world is read when its revision changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [revision, scoped, selection],
  );
  const total = list.reduce((n, m) => n + m.count, 0);

  const asText = () => list.map((m) => `${m.count}\t${m.label}\t${stackText(m.count)}`).join('\n');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(asText());
      editor.toast('Material list copied.', 'success');
    } catch {
      editor.toast('The browser did not allow copying. Use the download instead.', 'error');
    }
  };
  const download = () => {
    const csv = 'Item,Count,Stacks\n' + list.map((m) => `"${m.label}",${m.count},"${stackText(m.count)}"`).join('\n') + '\n';
    editor.download(new TextEncoder().encode(csv), `${editor.state.doc.name.replace(/[^\w\- ]+/g, '').trim() || 'build'}-materials.csv`);
  };

  return (
    <div className="panel">
      <div className="section">
        <h3>Materials</h3>
        <div className="row">
          <label className="check">
            <input type="checkbox" checked={onlySelection} disabled={!selection} onChange={(e) => setOnlySelection(e.target.checked)} />
            Selection only
          </label>
          <span className="spacer" />
          <button className="btn small" disabled={list.length === 0} onClick={() => void copy()}>
            Copy
          </button>
          <button className="btn small" disabled={list.length === 0} onClick={download}>
            CSV
          </button>
        </div>
        {list.length === 0 ? (
          <div className="note">No blocks yet. The list of items needed to build this in survival appears here.</div>
        ) : (
          <>
            <div className="faint">
              {total.toLocaleString()} items of {list.length} kinds. Doors, beds and tall plants count once; double slabs count twice.
            </div>
            <div className="mat-list">
              {list.map((m) => (
                <div className="mat" key={m.item}>
                  <BlockIcon id={m.sample} size={28} />
                  <span>{m.label}</span>
                  <span className="count">
                    {m.count.toLocaleString()}
                    {m.count >= 64 && <div className="stacks">{stackText(m.count)}</div>}
                  </span>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------- view

function ViewTab() {
  const layers = useEditor((s) => s.layers);
  const mirror = useEditor((s) => s.mirror);
  const gridVisible = useEditor((s) => s.gridVisible);
  const gridY = useEditor((s) => s.gridY);
  const size = useEditor((s) => s.stats.size);
  const doc = useEditor((s) => s.doc);
  const revision = useEditor((s) => s.stats.revision);
  const bounds = useMemo(
    () => editor.world.bounds(),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [revision],
  );
  const yMin = bounds ? bounds.min[1] : 0;
  const yMax = bounds ? bounds.max[1] : 0;
  const view = (yaw: number, pitch: number) => editor.viewport.setView(yaw, pitch);

  return (
    <div className="panel">
      <div className="section">
        <h3>Layers</h3>
        <label className="check">
          <input type="checkbox" checked={layers.enabled} onChange={(e) => editor.setLayers({ enabled: e.target.checked, y: layers.enabled ? layers.y : Math.min(Math.max(layers.y, yMin), yMax) })} />
          Show only part of the height
        </label>
        {layers.enabled && (
          <>
            <div className="row nowrap">
              <input
                type="range"
                style={{ flex: 1 }}
                min={yMin - 1}
                max={yMax + 1}
                value={layers.y}
                onChange={(e) => editor.setLayers({ y: Number(e.target.value) })}
                aria-label="Layer"
              />
              <NumberField label="Layer" value={layers.y} onChange={(v) => editor.setLayers({ y: v })} />
            </div>
            <label className="check">
              <input type="checkbox" checked={layers.single} onChange={(e) => editor.setLayers({ single: e.target.checked })} />
              Just this one layer
            </label>
            <div className="faint">Page Up and Page Down step through the layers. The tools change only the layers that are shown.</div>
          </>
        )}
      </div>

      <div className="section">
        <h3>Mirror</h3>
        <div className="row">
          <label className="check" title="What you build on one side also appears on the other side, east to west">
            <input type="checkbox" checked={mirror.x} onChange={(e) => editor.setMirror({ x: e.target.checked })} />
            East–west
          </label>
          <label className="check" title="What you build on one side also appears on the other side, north to south">
            <input type="checkbox" checked={mirror.z} onChange={(e) => editor.setMirror({ z: e.target.checked })} />
            North–south
          </label>
        </div>
        {(mirror.x || mirror.z) && (
          <>
            <div className="row nowrap">
              <label>Plane at x</label>
              <input type="number" className="num-input" step={0.5} value={mirror.px} onChange={(e) => editor.setMirror({ px: Math.round(Number(e.target.value) * 2) / 2 })} />
              <label>z</label>
              <input type="number" className="num-input" step={0.5} value={mirror.pz} onChange={(e) => editor.setMirror({ pz: Math.round(Number(e.target.value) * 2) / 2 })} />
            </div>
            <div className="row">
              <button className="btn small" disabled={!size} onClick={() => editor.centerMirror()}>
                Centre on the build or selection
              </button>
            </div>
            <div className="faint">Whole numbers put the plane between blocks, halves through the middle of a block.</div>
          </>
        )}
      </div>

      <div className="section">
        <h3>Camera</h3>
        <div className="grid-3">
          <button className="btn small" onClick={() => editor.focus()} title="F">
            Frame
          </button>
          <button className="btn small" onClick={() => view(Math.PI * 0.25, 0.55)}>
            Angled
          </button>
          <button className="btn small" onClick={() => view(0, 1.55)}>
            Top
          </button>
          <button className="btn small" onClick={() => view(0, 0.12)} title="Look at the build from the south">
            South
          </button>
          <button className="btn small" onClick={() => view(Math.PI / 2, 0.12)} title="Look at the build from the east">
            East
          </button>
          <button className="btn small" onClick={() => view(Math.PI, 0.12)} title="Look at the build from the north">
            North
          </button>
        </div>
        <div className="faint">Right-drag turns the view, middle-drag or Shift+right-drag slides it, the wheel zooms. W A S D move, Q and E go down and up.</div>
      </div>

      <div className="section">
        <h3>Grid</h3>
        <div className="row nowrap">
          <label className="check">
            <input type="checkbox" checked={gridVisible} onChange={(e) => editor.setGridVisible(e.target.checked)} />
            Show the grid
          </label>
          <span className="spacer" />
          <label>Height</label>
          <NumberField label="Grid height" value={gridY} onChange={(v) => editor.setGridY(v)} />
        </div>
        <div className="faint">The first blocks are placed on the grid. The red line runs east, the blue line south.</div>
      </div>

      <div className="section">
        <h3>Build details</h3>
        <label className="field">
          <span>Name</span>
          <input type="text" value={doc.name} onChange={(e) => editor.setDoc({ name: e.target.value })} />
        </label>
        <label className="field">
          <span>Author</span>
          <input type="text" value={doc.author} onChange={(e) => editor.setDoc({ author: e.target.value })} placeholder="Shown in Litematica and Axiom" />
        </label>
        <label className="field">
          <span>Description</span>
          <textarea rows={2} value={doc.description} onChange={(e) => editor.setDoc({ description: e.target.value })} />
        </label>
        <div className="faint">Blocks and models are those of Minecraft {DATA_VERSION_ID}. The build is saved in this browser as you work.</div>
      </div>
    </div>
  );
}
