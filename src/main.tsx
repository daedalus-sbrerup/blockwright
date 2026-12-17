import { createRoot } from 'react-dom/client';
import { parseState, stateOf } from './core/blocks';
import { Volume } from './core/volume';
import { editor } from './editor/editor';
import { useEditor } from './editor/store';
import { importSchematic } from './formats';
import { App } from './ui/App';
import { PALETTE } from './ui/catalog';
import './ui/styles.css';

editor.iconOrder = PALETTE.map((b) => b.name);
createRoot(document.getElementById('root')!).render(<App />);

// For the browser console and for tests that drive the page.
const hooks = window as unknown as { __bw: unknown; __bwReady: boolean };
hooks.__bw = { editor, parseState, stateOf, importSchematic, Volume };
useEditor.subscribe((s) => {
  if (s.ready) hooks.__bwReady = true;
});
