# Blockwright

A browser editor for Minecraft builds with export to Litematica, Axiom, Sponge and structure files. TypeScript, React, three.js, Vite; no server side. `README.md` describes what it does; this file is for working on the code.

## Commands

```sh
npm run dev         # dev server on port 5173
npm run typecheck
npm test            # vitest
npm run build       # type check, then dist/
npm run gen:data    # rewrite src/data from mcmeta (needs network)
```

On a machine without Node, run them in `node:24` with the repository mounted, for example `docker run --rm -v "$PWD:/src" -w /src node:24 npm test`.

A merge to `main` publishes the site: the `ci` workflow builds it, runs the tests and puts `dist/` on GitHub Pages (<https://sbrerup.github.io/blockwright/>). The site lives in a sub-folder there, so addresses in the page must stay relative (`base: './'` in `vite.config.ts`, `import.meta.env.BASE_URL` for files from `public/`).

Before handing over a change: `npm run build`, `npm test`, and the browser walk-through below. Look at the page as well; a type check says nothing about a 3D view.

### Looking at the page and the browser walk-through

The view needs WebGL, which a headless Chrome started with `--disable-gpu` does not have. Use the Playwright image and the software renderer (`--use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist --enable-webgl`), which is what `test/e2e/smoke.mjs` does:

```sh
npm run build && npx vite preview &            # serves dist/ on port 4173
docker run --rm --network host -v "$PWD:/src" -w /src mcr.microsoft.com/playwright:v1.59.1-noble \
  sh -c "cd /tmp && npm init -y >/dev/null && npm i playwright@1.59.1 >/dev/null && NODE_PATH=/tmp/node_modules node /src/test/e2e/smoke.mjs http://localhost:4173/ /src/smoke.png"
```

It builds with the mouse and keyboard, exports every format for several game versions, reads the files back, and fails on any error the page reports. `window.__bw` gives a test (or the console) the editor and a few helpers.

### Reference files for the format tests

Eight format tests read real files that are not in the repository, and skip without them: blueprints saved by Axiom (in `samples/`, from the public `Rytale/Axiom-blueprints` collection) and structure files from the game for several versions (in `vanilla/`, from mcmeta's `data` branches). `BLOCKWRIGHT_REFERENCE_DIR` names the folder that holds both (default `/tmp/ref`); `test/formats/axiom.test.ts` and `structure.test.ts` name the files they read. Do not commit such files: they are other people's work.

## Things to know

- **Directions** are numbered 0 down, 1 up, 2 north (−z), 3 south (+z), 4 west (−x), 5 east (+x), as in the game. A quarter turn is clockwise seen from above and takes (x, z) to (−z, x).
- **Block states** are interned: `stateId(name, props)` gives a small number, `stateOf(id)` the state. 0 is air. The world and volumes store these numbers in `Uint16Array`s, so a session holds at most 65,535 different states.
- **`World`** is sparse (16³ chunks) and is what the editor edits; **`Volume`** is a dense box, used for the clipboard, for files and for anything moved or turned. A cell of a volume is at index `(y * sz + z) * sx + x`.
- **Every change to the world goes through a `Transaction`**, which is what undo replays. Tools use `editor.begin()` / `editor.commit()`, which add the mirror and join fences and walls afterwards.
- **State keys changed in 26.3**: from data version 5023 the game writes block states as `id` + `properties`, before that `Name` + `Properties`. Litematica still writes the old keys and reads both. The writers choose by `options.target.dataVersion`; the readers accept either.
- **Axiom blueprints** are centred on the origin in x and z and stand on y = 0; empty cells are `minecraft:structure_void`. The layout is written up at the top of `src/formats/axiom.ts`.
- **Renamed blocks** (`grass` → `short_grass`, `chain` → `iron_chain`, …) are in `src/core/renames.ts` and applied by the editor on import and export, not by the format code.
- **Colours are not managed by three.js** (`ColorManagement.enabled = false`): shading multiplies texture colours as they are, like the game. Keep new materials and textures out of colour conversion too.
- **The game's textures and models must not be committed.** They are fetched at run time from the mcmeta mirror (`src/render/assets.ts`); `src/data` holds only block names, properties, average colours and version numbers.
- **Wording in the interface** is plain and says what happens ("Turn clockwise", "Only the selected area"). Compass words (east–west, north–south) rather than axis letters.

## Not verified

Nothing written by the editor has been opened in the game with Litematica, Axiom or WorldEdit. The files are checked against other libraries and against real files (see `README.md`). If something does not load in the game, start with the format tests and a file the mod itself saved.
