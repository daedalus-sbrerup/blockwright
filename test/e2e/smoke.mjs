// A walk through the running editor in a real browser: builds with the mouse and keyboard,
// exports every format and reads the files back. Exits with an error when something is off.
//
//   node test/e2e/smoke.mjs <url> [screenshot.png]
//
// It needs Playwright with Chromium, which is not a dependency of the project: run it in the
// Playwright container (AGENTS.md has the command). WebGL runs on the software renderer.

import { chromium } from 'playwright';

const [url = 'http://localhost:4173/', screenshot] = process.argv.slice(2);
const failures = [];
const check = (what, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? ` (${detail})` : ''}`);
  if (!ok) failures.push(what);
};

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl'] });
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && !/GPU stall/.test(m.text()) && errors.push(m.text()));

await page.goto(url, { waitUntil: 'load' });
await page.waitForFunction(() => window.__bwReady, null, { timeout: 90_000 });

const ev = (fn, arg) => page.evaluate(fn, arg);
// Counts come from the world itself: the numbers in the status bar follow a moment later.
const state = () =>
  ev(() => {
    const e = window.__bw.editor;
    const s = e.state;
    const b = e.world.bounds();
    return { blocks: e.world.count, size: b && [b.max[0] - b.min[0] + 1, b.max[1] - b.min[1] + 1, b.max[2] - b.min[2] + 1], selection: s.selection, floating: s.floating, fallback: s.fallbackAssets, doc: s.doc.name };
  });
const all = () => ev(() => { const out = []; window.__bw.editor.world.forEach((x, y, z, id) => out.push(`${x},${y},${z} ${window.__bw.stateOf(id).key}`)); return out; });
const hold = (block) => ev((b) => window.__bw.editor.setCurrentBlock(window.__bw.parseState(b)), block);
const drag = async (x0, y0, x1, y1) => { await page.mouse.move(x0, y0); await page.mouse.down(); await page.mouse.move(x1, y1, { steps: 12 }); await page.mouse.up(); };

await ev(() => { const e = window.__bw.editor; e.newDocument(); e.viewport.setView(Math.PI / 4, 0.7); });
await page.waitForTimeout(300);
const cx = 556, cy = 480;

// Placing, stacking and undoing.
await page.keyboard.press('b');
await hold('stone');
await page.mouse.click(cx, cy);
await page.mouse.click(cx, cy - 10);
check('two clicks place two blocks, the second on top of the first', (await state()).blocks === 2 && (await state()).size?.[1] === 2);
await page.keyboard.press('Control+z');
check('undo removes the last block', (await state()).blocks === 1);
await page.keyboard.press('Control+y');
check('redo brings it back', (await state()).blocks === 2);

// Stairs turn away from the viewer; a dragged row of fences joins up.
await hold('oak_stairs');
await page.mouse.click(cx - 200, cy + 100);
check('stairs face away from the viewer', (await all()).some((b) => /oak_stairs\[facing=(north|west),half=bottom/.test(b)));
await hold('oak_fence');
await drag(cx + 100, cy + 50, cx + 220, cy + 110);
const fences = (await all()).filter((b) => b.includes('oak_fence'));
check('a dragged row of fences is joined', fences.length >= 5 && fences.some((b) => b.includes('east=true') && b.includes('west=true')), `${fences.length} fences`);

// Shape tool with a height from the wheel.
await page.keyboard.press('u');
await hold('bricks');
const before = (await state()).blocks;
await page.mouse.move(cx - 300, cy - 120);
await page.mouse.down();
await page.mouse.move(cx - 200, cy - 60, { steps: 10 });
await page.mouse.wheel(0, -300);
await page.mouse.up();
const bricks = (await all()).filter((b) => b.endsWith('minecraft:bricks'));
check('the shape tool draws a box several blocks high', bricks.length > 8 && new Set(bricks.map((b) => b.split(',')[1])).size > 1, `${bricks.length} bricks`);
check('the block count grew by the box', (await state()).blocks === before + bricks.length);

// Select everything, copy, paste, turn, put down.
await page.keyboard.press('v');
await page.keyboard.press('Control+a');
const selected = (await state()).selection;
check('select all covers the build', !!selected);
await page.keyboard.press('Control+c');
await page.mouse.move(cx + 250, cy - 200);
await page.keyboard.press('Control+v');
check('paste holds the blocks for placing', (await state()).floating?.label === 'Paste');
await page.keyboard.press('r');
await page.keyboard.press('Enter');
const afterPaste = await state();
check('putting the paste down adds blocks', afterPaste.blocks > before + bricks.length && !afterPaste.floating, `${afterPaste.blocks} blocks`);
await page.keyboard.press('Control+z');
check('one undo takes the whole paste away', (await state()).blocks === before + bricks.length);
await page.keyboard.press('Escape');

// Every format: the file reads back to the same blocks.
const formats = await ev(async () => {
  const { editor, importSchematic, Volume } = window.__bw;
  const want = Volume.fromWorld(editor.world, editor.world.bounds());
  const rows = [];
  for (const target of ['26.4', '26.3', '1.21.4', '1.18.2']) {
    editor.setTarget(target);
    for (const format of ['litematic', 'axiom', 'sponge', 'structure']) {
      const { bytes, fileName } = await editor.buildExport(format, false);
      const back = importSchematic(fileName, bytes).volume;
      let different = back.sx === want.sx && back.sy === want.sy && back.sz === want.sz ? 0 : -1;
      if (different === 0) for (let i = 0; i < want.data.length; i++) if (want.data[i] !== back.data[i]) different++;
      rows.push({ target, format, fileName, bytes: bytes.length, different });
    }
  }
  editor.setTarget('26.3');
  return rows;
});
for (const r of formats) check(`export for ${r.target} as ${r.fileName.split('.').pop()} reads back identical`, r.different === 0, `${r.bytes} bytes`);

// The export dialog saves a file.
await page.keyboard.press('Control+e');
await page.getByRole('radio', { name: /Axiom/ }).click();
const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Save \.bp file/ }).click()]);
check('the export dialog downloads a .bp file', download.suggestedFilename().endsWith('.bp'), download.suggestedFilename());

// The build survives a reload.
const count = (await state()).blocks;
await ev(() => window.__bw.editor.setDoc({ name: 'Smoke test' }));
await page.waitForTimeout(2500);
await page.reload({ waitUntil: 'load' });
await page.waitForFunction(() => window.__bwReady, null, { timeout: 90_000 });
const restored = await state();
check('the build is restored after a reload', restored.blocks === count && restored.doc === 'Smoke test', `${restored.blocks} blocks`);
check('block textures were loaded', !restored.fallback);

if (screenshot) {
  await ev(() => window.__bw.editor.focus());
  await page.waitForTimeout(2000);
  await page.screenshot({ path: screenshot });
}
await ev(() => window.__bw.editor.newDocument());
await page.waitForTimeout(2000);
check('the page reported no errors', errors.length === 0, errors.slice(0, 3).join(' | '));
await browser.close();

if (failures.length > 0) {
  console.error(`\n${failures.length} check(s) failed`);
  process.exit(1);
}
console.log('\nAll checks passed');
