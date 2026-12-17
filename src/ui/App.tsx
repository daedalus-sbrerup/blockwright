import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { editor } from '../editor/editor';
import { useEditor } from '../editor/store';
import { FORMATS } from '../formats';
import { Dialogs } from './Dialogs';
import { SidePanel } from './SidePanel';
import { FloatingBar, HintPill, Hotbar, StatusBar, Toasts, ToolOptions, ToolRail } from './Tools';
import { TopBar } from './TopBar';

const ACCEPT = [...FORMATS.map((f) => f.extension), '.schematic'].join(',');

let started = false;

function hasFiles(e: React.DragEvent) {
  return [...e.dataTransfer.types].includes('Files');
}

export function App() {
  const ready = useEditor((s) => s.ready);
  const loadingText = useEditor((s) => s.loadingText);
  const iconsUrl = useEditor((s) => s.icons.url);
  const blocks = useEditor((s) => s.stats.blocks);
  const floating = useEditor((s) => s.floating);
  const [sideOpen, setSideOpen] = useState(() => window.innerWidth > 860);
  const [dropping, setDropping] = useState(false);
  const [failure, setFailure] = useState('');
  const host = useRef<HTMLDivElement>(null);
  const dragDepth = useRef(0);

  useEffect(() => {
    if (started) return;
    started = true;
    editor.init(host.current!).catch((err: unknown) => {
      console.error(err);
      setFailure(
        /webgl/i.test(String(err))
          ? 'This browser could not start 3D graphics (WebGL), which the editor needs. Try another browser, or turn on hardware acceleration.'
          : `The editor could not start: ${err instanceof Error ? err.message : String(err)}`,
      );
    });
  }, []);

  const pick = (mode?: 'insert') => (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (file) void editor.importFile(file, mode);
  };

  const style = { '--icons-url': iconsUrl ? `url(${iconsUrl})` : 'none' } as CSSProperties;

  return (
    <div
      className={`app${sideOpen ? '' : ' side-closed'}`}
      style={style}
      onDragEnter={(e) => {
        if (!hasFiles(e)) return;
        dragDepth.current++;
        setDropping(true);
      }}
      onDragOver={(e) => {
        if (hasFiles(e)) e.preventDefault();
      }}
      onDragLeave={(e) => {
        if (!hasFiles(e)) return;
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (dragDepth.current === 0) setDropping(false);
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        dragDepth.current = 0;
        setDropping(false);
        const file = e.dataTransfer.files[0];
        if (file && ready) void editor.importFile(file);
      }}
    >
      <TopBar sideOpen={sideOpen} onToggleSide={() => setSideOpen((v) => !v)} />
      <ToolRail />
      <main className="view">
        <div className="viewport-host" ref={host} />
        {ready && (
          <>
            {floating ? <FloatingBar /> : <ToolOptions />}
            <HintPill />
            <Hotbar />
            {blocks === 0 && !floating && (
              <div className="empty-hint">
                <b>Click the grid to place the first block</b>
                <span>or drop a .litematic, .bp, .schem or .nbt file here to open it</span>
              </div>
            )}
          </>
        )}
        {dropping && <div className="drop-hint">Drop the schematic to open it</div>}
      </main>
      <SidePanel />
      <StatusBar />
      <Dialogs />
      <Toasts />
      <input id="file-input" type="file" accept={ACCEPT} hidden onChange={pick()} />
      <input id="file-insert" type="file" accept={ACCEPT} hidden onChange={pick('insert')} />
      {(!ready || failure) && (
        <div className="loading" role="status">
          <div>
            <img src={`${import.meta.env.BASE_URL}favicon.svg`} alt="" />
            <div style={{ fontWeight: 650, fontSize: 18 }}>Blockwright</div>
            <div className={failure ? 'error' : 'muted'} style={{ marginTop: 6, maxWidth: 420, padding: '0 16px' }}>
              {failure || loadingText}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
