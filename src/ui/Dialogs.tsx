import { X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { DATA_VERSION_ID, TARGET_VERSIONS, displayName, stateOf } from '../core/blocks';
import { boxSize } from '../core/world';
import { editor } from '../editor/editor';
import { useEditor } from '../editor/store';
import { FORMATS, type FormatId } from '../formats';
import { BlockIcon } from './BlockIcon';
import { searchBlocks } from './catalog';

function Dialog({ title, wide, children, footer }: { title: string; wide?: boolean; children: ReactNode; footer?: ReactNode }) {
  const close = () => editor.openDialog(null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // Typing fields swallow Escape before the editor's own handler sees it.
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    const el = ref.current;
    el?.addEventListener('keydown', key);
    el?.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    return () => el?.removeEventListener('keydown', key);
  }, []);
  return (
    <div className="overlay" onPointerDown={(e) => e.target === e.currentTarget && close()}>
      <div className={`dialog${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <header>
          <h2>{title}</h2>
          <button className="icon-btn" onClick={close} aria-label="Close">
            <X size={18} />
          </button>
        </header>
        <div className="body">{children}</div>
        {footer && <footer>{footer}</footer>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------- export

const WHERE: Record<FormatId, ReactNode> = {
  litematic: (
    <>
      Put the file in the <code>schematics</code> folder of your Minecraft folder. In the game, open Litematica (<kbd>M</kbd>), choose <b>Load Schematics</b> and
      pick it.
    </>
  ),
  axiom: (
    <>
      Put the file in <code>config/axiom/blueprints</code> in your Minecraft folder. It then shows up in Axiom’s blueprint browser, with a picture of the build.
    </>
  ),
  sponge: (
    <>
      Put the file in WorldEdit’s <code>schematics</code> folder (<code>plugins/WorldEdit/schematics</code> on a server, <code>config/worldedit/schematics</code>{' '}
      with the mod) and load it with <code>//schem load</code> followed by its name.
    </>
  ),
  structure: (
    <>
      Put the file in <code>generated/minecraft/structures</code> inside the world’s folder and load it with a structure block, or use it in a data pack. A
      structure block loads at most 48 × 48 × 48 blocks.
    </>
  ),
};

const SETTINGS_KEY = 'blockwright.export';

function ExportDialog() {
  const selection = useEditor((s) => s.selection);
  const target = useEditor((s) => s.target);
  const doc = useEditor((s) => s.doc);
  const revision = useEditor((s) => s.stats.revision);
  const saved = useMemo(() => {
    try {
      return JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') as { format?: FormatId; sponge?: 2 | 3 };
    } catch {
      return {};
    }
  }, []);
  const [format, setFormat] = useState<FormatId>(FORMATS.some((f) => f.id === saved.format) ? saved.format! : 'litematic');
  const [sponge, setSponge] = useState<2 | 3>(saved.sponge === 2 ? 2 : 3);
  const [onlySelection, setOnlySelection] = useState(false);
  const [busy, setBusy] = useState(false);
  const scoped = onlySelection && !!selection;

  const info = useMemo(() => {
    const box = scoped ? selection : editor.world.bounds();
    if (!box) return null;
    const histogram = editor.world.histogram(scoped ? box : undefined);
    let count = 0;
    const kinds = new Set<string>();
    for (const [id, n] of histogram) {
      count += n;
      kinds.add(stateOf(id).name);
    }
    return { size: boxSize(box), count, kinds: kinds.size };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scoped, selection, revision]);
  const missing = useMemo(
    () => editor.missingInTarget(scoped),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scoped, selection, target, revision],
  );
  const tooBigForStructureBlock = format === 'structure' && info && info.size.some((n) => n > 48);

  const run = async () => {
    setBusy(true);
    try {
      const { bytes, fileName } = await editor.buildExport(format, scoped, sponge);
      editor.download(bytes, fileName);
      try {
        localStorage.setItem(SETTINGS_KEY, JSON.stringify({ format, sponge }));
      } catch {
        // Not being able to remember the choice is harmless.
      }
      editor.toast(`Saved ${fileName} (${(bytes.length / 1024).toFixed(bytes.length < 10240 ? 1 : 0)} kB).`, 'success');
      editor.openDialog(null);
    } catch (err) {
      editor.toast(err instanceof Error ? err.message : 'The export failed.', 'error');
    } finally {
      setBusy(false);
    }
  };

  const current = FORMATS.find((f) => f.id === format)!;
  return (
    <Dialog
      title="Export"
      wide
      footer={
        <>
          <button className="btn" onClick={() => editor.openDialog(null)}>
            Cancel
          </button>
          <button className="btn primary" disabled={!info || info.count === 0 || busy} onClick={() => void run()} data-autofocus>
            {busy ? 'Saving…' : `Save ${current.extension} file`}
          </button>
        </>
      }
    >
      <div className="format-cards" role="radiogroup" aria-label="Format">
        {FORMATS.map((f) => (
          <button key={f.id} role="radio" aria-checked={format === f.id} className={`format-card${format === f.id ? ' on' : ''}`} onClick={() => setFormat(f.id)}>
            <b>{f.label}</b>
            <span className="ext">{f.extension}</span>
            <span className="desc">{f.description}</span>
          </button>
        ))}
      </div>

      <div className="row">
        <label className="field" style={{ flex: '1 1 200px' }}>
          <span>Name</span>
          <input type="text" value={doc.name} onChange={(e) => editor.setDoc({ name: e.target.value })} />
        </label>
        <label className="field" style={{ flex: '1 1 140px' }}>
          <span>Author</span>
          <input type="text" value={doc.author} onChange={(e) => editor.setDoc({ author: e.target.value })} />
        </label>
        <label className="field" style={{ flex: '0 0 130px' }}>
          <span>For Minecraft</span>
          <select value={target} onChange={(e) => editor.setTarget(e.target.value)}>
            {TARGET_VERSIONS.map((t) => (
              <option key={t.id} value={t.id}>
                {t.id}
                {t.id === DATA_VERSION_ID ? ' (latest)' : ''}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="row">
        <label className="check">
          <input type="checkbox" checked={scoped} disabled={!selection} onChange={(e) => setOnlySelection(e.target.checked)} />
          Only the selected area
        </label>
        {format === 'sponge' && (
          <>
            <span className="spacer" />
            <label>File version</label>
            <span className="seg">
              <button className={sponge === 3 ? 'on' : ''} onClick={() => setSponge(3)} title="WorldEdit 7.3 and FastAsyncWorldEdit 2.9 or newer">
                3
              </button>
              <button className={sponge === 2 ? 'on' : ''} onClick={() => setSponge(2)} title="Older WorldEdit, and most other tools">
                2
              </button>
            </span>
          </>
        )}
      </div>

      {info ? (
        <div className="muted">
          {info.count.toLocaleString()} blocks of {info.kinds} kinds, {info.size[0]} × {info.size[1]} × {info.size[2]} (east–west × height × north–south). Empty
          space around the blocks is left out.
        </div>
      ) : (
        <div className="note warn">There are no blocks to export.</div>
      )}

      {missing.length > 0 && (
        <div className="note warn">
          <b>
            {missing.length} block {missing.length === 1 ? 'type does' : 'types do'} not exist in Minecraft {target}:
          </b>{' '}
          {missing
            .slice(0, 8)
            .map((m) => `${displayName(m.block)} (${m.count.toLocaleString()})`)
            .join(', ')}
          {missing.length > 8 ? ` and ${missing.length - 8} more` : ''}. The game replaces blocks it does not know with air, or refuses the file. Replace them, or
          choose a newer version.
        </div>
      )}
      {tooBigForStructureBlock && <div className="note warn">This build is larger than 48 blocks on a side, which is more than a structure block loads at once.</div>}

      <div className="note">{WHERE[format]}</div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------- replace

function BlockField({ label, value, onChange, used, allowAir, autoFocus }: { label: string; value: string; onChange: (v: string) => void; used?: string[]; allowAir?: boolean; autoFocus?: boolean }) {
  const [text, setText] = useState(value ? displayName(value) : '');
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const options = useMemo(() => {
    const query = text.trim();
    let list = searchBlocks(query, 'all').map((b) => b.name);
    if (used) {
      const set = new Set(used);
      list = query ? list.filter((b) => set.has(b)) : used;
    }
    list = list.slice(0, 40);
    if (allowAir && (query === '' || 'air nothing remove'.includes(query.toLowerCase()))) list = ['air', ...list];
    return list;
  }, [text, used, allowAir]);

  const choose = (name: string) => {
    onChange(name);
    setText(name === 'air' ? 'Air (remove)' : displayName(name));
    setOpen(false);
  };

  return (
    <label className="field autocomplete" style={{ flex: 1 }}>
      <span>{label}</span>
      <div className="row nowrap">
        {value && value !== 'air' ? <BlockIcon block={value} size={26} /> : <i style={{ width: 26, height: 26, flex: 'none' }} />}
        <input
          type="text"
          style={{ flex: 1, minWidth: 0 }}
          value={text}
          placeholder={used ? 'A block in the build' : 'Any block'}
          data-autofocus={autoFocus ? '' : undefined}
          onFocus={(e) => {
            setOpen(true);
            e.currentTarget.select();
          }}
          onBlur={() => setTimeout(() => setOpen(false), 120)}
          onChange={(e) => {
            setText(e.target.value);
            setOpen(true);
            setIndex(0);
            // A name typed out in full counts as chosen.
            const typed = e.target.value.trim().toLowerCase().replace(/_/g, ' ');
            const top = searchBlocks(typed, 'all')[0];
            onChange(top && top.search === typed && (!used || used.includes(top.name)) ? top.name : '');
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              setIndex((i) => Math.min(options.length - 1, i + 1));
              e.preventDefault();
            } else if (e.key === 'ArrowUp') {
              setIndex((i) => Math.max(0, i - 1));
              e.preventDefault();
            } else if (e.key === 'Enter' && open && options[index]) {
              choose(options[index]);
              e.preventDefault();
            }
          }}
        />
      </div>
      {open && options.length > 0 && (
        <div className="autocomplete-list" style={{ left: 34 }}>
          {options.map((name, i) => (
            <button key={name} className={i === index ? 'on' : ''} onPointerDown={(e) => e.preventDefault()} onClick={() => choose(name)}>
              {name === 'air' ? <i style={{ width: 22, height: 22 }} /> : <BlockIcon block={name} size={22} />}
              {name === 'air' ? 'Air (remove)' : displayName(name)}
            </button>
          ))}
        </div>
      )}
    </label>
  );
}

function ReplaceDialog() {
  const selection = useEditor((s) => s.selection);
  const revision = useEditor((s) => s.stats.revision);
  const currentId = useEditor((s) => s.hotbar[s.slot]);
  const hover = useRef(editor.state.hover);
  const [inSelection, setInSelection] = useState(!!selection);
  const scoped = inSelection && !!selection;
  const used = useMemo(() => {
    const counts = new Map<string, number>();
    for (const [id, n] of editor.world.histogram(scoped ? selection! : undefined)) {
      const b = stateOf(id).block;
      counts.set(b, (counts.get(b) ?? 0) + n);
    }
    return [...counts].sort((a, b) => b[1] - a[1]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scoped, selection, revision]);
  const usedNames = useMemo(() => used.map(([b]) => b), [used]);
  const hovered = hover.current ? stateOf(hover.current.id).block : '';
  const [from, setFrom] = useState(usedNames.includes(hovered) ? hovered : '');
  const [to, setTo] = useState(stateOf(currentId).block);
  const [keep, setKeep] = useState(true);
  const [round, setRound] = useState(0);
  const count = used.find(([b]) => b === from)?.[1] ?? 0;

  const run = (close: boolean) => {
    const n = editor.replaceBlocks(from, to, keep, scoped);
    editor.toast(n === 0 ? 'Nothing to replace.' : `Replaced ${n.toLocaleString()} ${n === 1 ? 'block' : 'blocks'}.`, n === 0 ? 'info' : 'success');
    if (close) editor.openDialog(null);
    else {
      setFrom('');
      setRound((r) => r + 1);
    }
  };

  return (
    <Dialog
      title="Replace blocks"
      footer={
        <>
          <button className="btn" onClick={() => editor.openDialog(null)}>
            Close
          </button>
          <button className="btn" disabled={!from || !to || from === to} onClick={() => run(false)}>
            Replace and stay
          </button>
          <button className="btn primary" disabled={!from || !to || from === to} onClick={() => run(true)}>
            Replace{count > 0 ? ` ${count.toLocaleString()}` : ''}
          </button>
        </>
      }
    >
      <div className="row nowrap" style={{ alignItems: 'flex-start' }}>
        <BlockField key={round} label="Replace" value={from} onChange={setFrom} used={usedNames} autoFocus />
        <BlockField label="With" value={to} onChange={setTo} allowAir />
      </div>
      <label className="check" title="Stairs stay turned the same way, slabs stay top or bottom, and so on, where the new block has the same settings">
        <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
        Keep the direction and shape of each block
      </label>
      <label className="check">
        <input type="checkbox" checked={scoped} disabled={!selection} onChange={(e) => setInSelection(e.target.checked)} />
        Only in the selected area
      </label>
      {used.length === 0 && <div className="note">There are no blocks {scoped ? 'in the selected area' : 'in the build'}.</div>}
    </Dialog>
  );
}

// ---------------------------------------------------------------------------- stack

function StackDialog() {
  const selection = useEditor((s) => s.selection);
  const [dir, setDir] = useState(1);
  const [count, setCount] = useState(3);
  const [gap, setGap] = useState(0);
  const names: [number, string][] = [
    [1, 'Up'],
    [0, 'Down'],
    [2, 'North'],
    [3, 'South'],
    [5, 'East'],
    [4, 'West'],
  ];
  const size = selection ? boxSize(selection) : [0, 0, 0];
  const along = size[dir < 2 ? 1 : dir < 4 ? 2 : 0];
  return (
    <Dialog
      title="Stack the selection"
      footer={
        <>
          <button className="btn" onClick={() => editor.openDialog(null)}>
            Cancel
          </button>
          <button
            className="btn primary"
            disabled={!selection || count < 1}
            data-autofocus
            onClick={() => {
              editor.stackSelection(dir, count, gap);
              editor.openDialog(null);
            }}
          >
            Stack
          </button>
        </>
      }
    >
      {!selection && <div className="note warn">Select the blocks to repeat first.</div>}
      <div className="row">
        <label style={{ width: 70 }}>Direction</label>
        <span className="seg">
          {names.map(([d, label]) => (
            <button key={d} className={dir === d ? 'on' : ''} onClick={() => setDir(d)}>
              {label}
            </button>
          ))}
        </span>
      </div>
      <div className="row">
        <label style={{ width: 70 }}>Copies</label>
        <input type="number" className="num-input" min={1} max={500} value={count} onChange={(e) => setCount(Math.max(1, Math.min(500, Math.round(Number(e.target.value) || 1))))} />
        <label style={{ marginLeft: 12 }}>Space between</label>
        <input type="number" className="num-input" min={0} max={256} value={gap} onChange={(e) => setGap(Math.max(0, Math.min(256, Math.round(Number(e.target.value) || 0))))} />
      </div>
      {selection && (
        <div className="muted">
          Adds {count} {count === 1 ? 'copy' : 'copies'}, reaching {(along + gap) * count} blocks further {names.find(([d]) => d === dir)![1].toLowerCase()}. Empty
          cells in the selection leave what is already there.
        </div>
      )}
    </Dialog>
  );
}

// ---------------------------------------------------------------------------- small dialogs

function NewDialog() {
  return (
    <Dialog
      title="Start a new build?"
      footer={
        <>
          <button className="btn" onClick={() => editor.openDialog(null)}>
            Keep working
          </button>
          <button className="btn" onClick={() => editor.openDialog('export')}>
            Export first…
          </button>
          <button
            className="btn danger"
            data-autofocus
            onClick={() => {
              editor.newDocument();
              editor.openDialog(null);
            }}
          >
            Discard and start new
          </button>
        </>
      }
    >
      <div>The current build is only stored in this browser. Starting a new one removes it, and it cannot be brought back with Undo.</div>
    </Dialog>
  );
}

function ImportDialog() {
  const s = editor.pendingImport;
  const close = () => {
    editor.pendingImport = null;
    editor.openDialog(null);
  };
  if (!s) return null;
  const v = s.volume;
  return (
    <Dialog
      title={`Open “${s.name || 'schematic'}”`}
      footer={
        <>
          <button className="btn" onClick={close}>
            Cancel
          </button>
          <button
            className="btn"
            onClick={() => {
              editor.openDialog(null);
              editor.loadSchematic(s, 'replace');
            }}
          >
            Replace the current build
          </button>
          <button
            className="btn primary"
            data-autofocus
            onClick={() => {
              editor.openDialog(null);
              editor.loadSchematic(s, 'insert');
            }}
          >
            Add to the current build
          </button>
        </>
      }
    >
      <div>
        {v.count().toLocaleString()} blocks, {v.sx} × {v.sy} × {v.sz}
        {s.author ? `, by ${s.author}` : ''}.
      </div>
      <div className="muted">
        Adding lets you move it into place before it is put down. Replacing removes the build you have open now, which cannot be brought back with Undo.
      </div>
    </Dialog>
  );
}

const KEYS: [string, [string, string][]][] = [
  [
    'View',
    [
      ['Turn the view', 'Right-drag'],
      ['Slide the view', 'Middle-drag or Shift+right-drag'],
      ['Zoom', 'Wheel'],
      ['Move', 'W A S D, Q down, E up'],
      ['Frame the build or selection', 'F'],
      ['Step through layers', 'Page Up / Page Down'],
      ['Touch', 'Two fingers turn, pinch zooms'],
    ],
  ],
  [
    'Tools',
    [
      ['Select', 'V'],
      ['Place', 'B'],
      ['Erase', 'X'],
      ['Brush', 'P'],
      ['Line', 'L'],
      ['Shape', 'U'],
      ['Fill', 'G'],
      ['Extrude', 'T'],
      ['Pick a block', 'I, or Alt+click'],
      ['Hotbar slot', '1 – 9'],
      ['Brush size', '[ and ]'],
      ['Remove a block while placing', 'Right-click'],
      ['Height of a shape or selection', 'Wheel while dragging'],
      ['Cancel what is being drawn', 'Esc'],
    ],
  ],
  [
    'Editing',
    [
      ['Undo / redo', 'Ctrl+Z / Ctrl+Y'],
      ['Cut, copy, paste', 'Ctrl+X, Ctrl+C, Ctrl+V'],
      ['Duplicate', 'Ctrl+D'],
      ['Select everything', 'Ctrl+A'],
      ['Clear the selected area', 'Delete'],
      ['Move the selection box', 'Arrow keys, Shift+↑ ↓ for height'],
      ['Turn', 'R, Shift+R'],
      ['Mirror', 'M, Shift+M'],
    ],
  ],
  [
    'Pasting and moving',
    [
      ['Move it', 'Drag, or arrow keys'],
      ['Up and down', 'Page Up / Page Down'],
      ['Turn / mirror', 'R / M'],
      ['Put it down', 'Enter'],
      ['Put down and keep holding', 'Shift+Enter'],
      ['Cancel', 'Esc'],
    ],
  ],
  [
    'Files',
    [
      ['Open a schematic', 'Ctrl+O, or drop the file on the page'],
      ['Export', 'Ctrl+E'],
    ],
  ],
];

function ShortcutsDialog() {
  return (
    <Dialog title="Keyboard and mouse" wide>
      <div className="keys">
        {KEYS.map(([group, rows]) => (
          <Group key={group} title={group} rows={rows} />
        ))}
      </div>
      <div className="muted">On a Mac, use ⌘ where this says Ctrl.</div>
    </Dialog>
  );
}

function Group({ title, rows }: { title: string; rows: [string, string][] }) {
  return (
    <>
      <h4>{title}</h4>
      {rows.map(([what, keys]) => (
        <div key={what}>
          <span>{what}</span>
          <span className="kbd">{keys}</span>
        </div>
      ))}
    </>
  );
}

function AboutDialog() {
  const fallback = useEditor((s) => s.fallbackAssets);
  return (
    <Dialog title="About Blockwright">
      <div>
        Blockwright is an editor for Minecraft builds that runs in the browser. Builds are exported as Litematica schematics, Axiom blueprints, Sponge schematics
        for WorldEdit, and structure files for the game itself, and files of all four kinds can be opened.
      </div>
      <div>
        Your build stays on this device: it is saved in this browser as you work and is not uploaded anywhere. Export it to keep a copy, since clearing the
        browser’s site data removes it.
      </div>
      <div className="muted">
        Blocks and their shapes are those of Minecraft {DATA_VERSION_ID}. Block textures and models are downloaded from a public copy of the game’s files when the
        editor starts and are not part of Blockwright.{fallback ? ' They could not be downloaded this time, so blocks are shown as plain colours.' : ''}
      </div>
      <div className="muted">Not an official Minecraft product. Not approved by or associated with Mojang or Microsoft.</div>
    </Dialog>
  );
}

export function Dialogs() {
  const dialog = useEditor((s) => s.dialog);
  switch (dialog) {
    case 'export':
      return <ExportDialog />;
    case 'replace':
      return <ReplaceDialog />;
    case 'stack':
      return <StackDialog />;
    case 'new':
      return <NewDialog />;
    case 'import':
      return <ImportDialog />;
    case 'shortcuts':
      return <ShortcutsDialog />;
    case 'about':
      return <AboutDialog />;
    default:
      return null;
  }
}
