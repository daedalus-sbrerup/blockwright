import { Download, Menu as MenuIcon, PanelRight, Redo2, Undo2 } from 'lucide-react';
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { DATA_VERSION_ID, TARGET_VERSIONS } from '../core/blocks';
import { editor } from '../editor/editor';
import { useEditor } from '../editor/store';

type Item = { label: string; keys?: string; disabled?: boolean; checked?: boolean; run: () => void } | { heading: string } | 'sep';

const narrow = window.matchMedia('(max-width: 860px)');

/** Whether the window is too narrow for the menus to sit side by side. */
function useNarrow(): boolean {
  return useSyncExternalStore(
    (changed) => {
      narrow.addEventListener('change', changed);
      return () => narrow.removeEventListener('change', changed);
    },
    () => narrow.matches,
  );
}

function Menu({ label, title, items, open, onOpen, onHover, onClose }: { label: ReactNode; title?: string; items: Item[]; open: boolean; onOpen: () => void; onHover: () => void; onClose: () => void }) {
  return (
    <div className={`menu${open ? ' open' : ''}`}>
      <button aria-haspopup="menu" aria-expanded={open} aria-label={title} onClick={() => (open ? onClose() : onOpen())} onPointerEnter={onHover}>
        {label}
      </button>
      {open && (
        <div className="menu-list" role="menu">
          {items.map((item, i) =>
            item === 'sep' ? (
              <div className="menu-sep" key={i} />
            ) : 'heading' in item ? (
              <div className="menu-heading" key={i}>
                {item.heading}
              </div>
            ) : (
              <button
                key={i}
                role={item.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
                aria-checked={item.checked}
                className="menu-item"
                disabled={item.disabled}
                onClick={() => {
                  onClose();
                  item.run();
                }}
              >
                <span className="grow">
                  {item.checked !== undefined && <span style={{ display: 'inline-block', width: 18 }}>{item.checked ? '✓' : ''}</span>}
                  {item.label}
                </span>
                {item.keys && <kbd>{item.keys}</kbd>}
              </button>
            ),
          )}
        </div>
      )}
    </div>
  );
}

export function TopBar({ sideOpen, onToggleSide }: { sideOpen: boolean; onToggleSide: () => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const compact = useNarrow();
  const history = useEditor((s) => s.history);
  const selection = useEditor((s) => s.selection);
  const hasClipboard = useEditor((s) => s.hasClipboard);
  const blocks = useEditor((s) => s.stats.blocks);
  const doc = useEditor((s) => s.doc);
  const target = useEditor((s) => s.target);
  const gridVisible = useEditor((s) => s.gridVisible);
  const layers = useEditor((s) => s.layers);
  const mirror = useEditor((s) => s.mirror);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent) => {
      if (!bar.current?.contains(e.target as Node)) setOpen(null);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(null);
    };
    window.addEventListener('pointerdown', close, true);
    window.addEventListener('keydown', key);
    return () => {
      window.removeEventListener('pointerdown', close, true);
      window.removeEventListener('keydown', key);
    };
  }, [open]);

  const has = !!selection;
  const menus: [string, Item[]][] = [
    [
      'File',
      [
        { label: 'New build…', run: () => (blocks > 0 ? editor.openDialog('new') : editor.newDocument()) },
        { label: 'Open a schematic…', keys: 'Ctrl+O', run: () => document.getElementById('file-input')?.click() },
        { label: 'Insert a schematic into this build…', run: () => document.getElementById('file-insert')?.click() },
        'sep',
        { label: 'Export…', keys: 'Ctrl+E', disabled: blocks === 0, run: () => editor.openDialog('export') },
      ],
    ],
    [
      'Edit',
      [
        { label: history.undoLabel ? `Undo ${history.undoLabel.toLowerCase()}` : 'Undo', keys: 'Ctrl+Z', disabled: !history.canUndo, run: () => editor.undo() },
        { label: history.redoLabel ? `Redo ${history.redoLabel.toLowerCase()}` : 'Redo', keys: 'Ctrl+Y', disabled: !history.canRedo, run: () => editor.redo() },
        'sep',
        { label: 'Cut', keys: 'Ctrl+X', disabled: !has, run: () => editor.cut() },
        { label: 'Copy', keys: 'Ctrl+C', disabled: !has, run: () => void editor.copy() },
        { label: 'Paste', keys: 'Ctrl+V', disabled: !hasClipboard, run: () => editor.paste() },
        { label: 'Duplicate', keys: 'Ctrl+D', disabled: !has, run: () => editor.duplicateSelection() },
        { label: 'Clear the selected area', keys: 'Del', disabled: !has, run: () => editor.deleteSelection() },
        'sep',
        { label: 'Replace blocks…', disabled: blocks === 0, run: () => editor.openDialog('replace') },
      ],
    ],
    [
      'Select',
      [
        { label: 'Select everything', keys: 'Ctrl+A', disabled: blocks === 0, run: () => editor.selectAll() },
        { label: 'Deselect', keys: 'Esc', disabled: !has, run: () => editor.setSelection(null) },
        'sep',
        { label: 'Move', disabled: !has, run: () => editor.moveSelection() },
        { label: 'Turn clockwise', keys: 'R', disabled: !has, run: () => editor.transformSelection('cw') },
        { label: 'Turn anticlockwise', keys: 'Shift+R', disabled: !has, run: () => editor.transformSelection('ccw') },
        { label: 'Mirror east–west', keys: 'M', disabled: !has, run: () => editor.transformSelection('flipX') },
        { label: 'Mirror north–south', keys: 'Shift+M', disabled: !has, run: () => editor.transformSelection('flipZ') },
        { label: 'Turn upside down', disabled: !has, run: () => editor.transformSelection('flipY') },
        'sep',
        { label: 'Fill with the current block', disabled: !has, run: () => editor.fillSelection() },
        { label: 'Hollow out', disabled: !has, run: () => editor.hollowSelection() },
        { label: 'Stack…', disabled: !has, run: () => editor.openDialog('stack') },
      ],
    ],
    [
      'View',
      [
        { label: 'Frame the build', keys: 'F', run: () => editor.focus() },
        'sep',
        { label: 'Grid', checked: gridVisible, run: () => editor.setGridVisible(!gridVisible) },
        { label: 'Show only part of the height', keys: 'PgUp / PgDn', checked: layers.enabled, run: () => editor.setLayers({ enabled: !layers.enabled }) },
        { label: 'Mirror east–west while building', checked: mirror.x, run: () => editor.setMirror({ x: !mirror.x }) },
        { label: 'Mirror north–south while building', checked: mirror.z, run: () => editor.setMirror({ z: !mirror.z }) },
        'sep',
        { label: 'Side panel', checked: sideOpen, run: onToggleSide },
      ],
    ],
    [
      'Help',
      [
        { label: 'Keyboard and mouse', keys: '?', run: () => editor.openDialog('shortcuts') },
        { label: 'About Blockwright', run: () => editor.openDialog('about') },
      ],
    ],
  ];

  return (
    <header className="topbar" ref={bar}>
      <div className="brand">
        <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" />
        <span className="hide-small">Blockwright</span>
      </div>
      {compact ? (
        // On a narrow screen all the menus fold into one.
        <Menu
          label={<MenuIcon size={18} />}
          title="Menu"
          items={menus.flatMap(([label, items]): Item[] => [{ heading: label }, ...items.filter((item) => item !== 'sep')])}
          open={open === 'all'}
          onOpen={() => setOpen('all')}
          onHover={() => {}}
          onClose={() => setOpen(null)}
        />
      ) : (
        menus.map(([label, items]) => (
          <Menu
            key={label}
            label={label}
            items={items}
            open={open === label}
            onOpen={() => setOpen(label)}
            onHover={() => open && setOpen(label)}
            onClose={() => setOpen(null)}
          />
        ))
      )}
      <input
        className="doc-name"
        type="text"
        aria-label="Name of the build"
        value={doc.name}
        onChange={(e) => editor.setDoc({ name: e.target.value })}
        onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
        spellCheck={false}
      />
      <span className="spacer" />
      <button className="icon-btn" disabled={!history.canUndo} onClick={() => editor.undo()} title={history.undoLabel ? `Undo ${history.undoLabel.toLowerCase()} (Ctrl+Z)` : 'Undo (Ctrl+Z)'} aria-label="Undo">
        <Undo2 size={18} />
      </button>
      <button className="icon-btn" disabled={!history.canRedo} onClick={() => editor.redo()} title={history.redoLabel ? `Redo ${history.redoLabel.toLowerCase()} (Ctrl+Y)` : 'Redo (Ctrl+Y)'} aria-label="Redo">
        <Redo2 size={18} />
      </button>
      <span className="label-inline">For Minecraft</span>
      <select
        className="target-select hide-small"
        value={target}
        onChange={(e) => editor.setTarget(e.target.value)}
        title="The game version the build is exported for. Blocks that version does not have are marked in the palette."
        aria-label="Minecraft version to export for"
      >
        {TARGET_VERSIONS.map((t) => (
          <option key={t.id} value={t.id}>
            {t.id}
            {t.id === DATA_VERSION_ID ? ' (latest)' : ''}
          </option>
        ))}
      </select>
      <button className="btn primary" disabled={blocks === 0} onClick={() => editor.openDialog('export')} title="Export for Litematica, Axiom, WorldEdit or structure blocks (Ctrl+E)">
        <Download size={16} />
        <span className="hide-small">Export</span>
      </button>
      <button className={`icon-btn${sideOpen ? ' active' : ''}`} onClick={onToggleSide} title="Show or hide the side panel" aria-label="Side panel" aria-pressed={sideOpen}>
        <PanelRight size={18} />
      </button>
    </header>
  );
}
