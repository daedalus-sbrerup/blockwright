# Blockwright

An editor for Minecraft builds that runs in the browser. You build with the real blocks in a 3D view and export the result as a schematic for **Litematica** or a blueprint for **Axiom**, or as a Sponge schematic (WorldEdit, FastAsyncWorldEdit) or a vanilla structure file. Files of all four kinds can be opened and edited as well.

**Open the editor: <https://sbrerup.github.io/blockwright/>**

Everything happens on your own device. A build is saved in the browser as you work and is never uploaded.

![The editor with a small house, the tools on the left and the block palette on the right](docs/editor.png)

## What it does

- **3D view with the game's own block shapes and textures**: stairs, slabs, fences, walls, panes, doors, trapdoors, plants, glass and water look the way they do in the game, for all 1,311 blocks of Minecraft 26.4.
- **Tools**: place, erase, brush (sphere, cube, diamond, disc), line, shapes (box, sphere, cylinder, pyramid, cone; solid, hollow or frame), fill (connected blocks, every block of a kind, or enclosed air), extrude a surface, pick a block, select a box.
- **Blocks placed the way the game places them**: stairs turn away from you, logs follow the side you click, torches become wall torches, doors and beds get both halves, and fences, walls, panes and stairs join their neighbours.
- **Selections**: copy, cut, paste, duplicate, move, turn, mirror, flip, stack, hollow out, fill, replace one block by another. Turning and mirroring keeps every block pointing the right way.
- **Mirror while building**, east–west, north–south or both.
- **Layers**: show the build up to a height, or one layer alone, to work on the inside.
- **Materials list** with counts in stacks and shulker boxes, to copy or download as CSV.
- **Undo and redo** for everything, and the build is still there after a reload.
- **Export for a chosen game version** from 1.18.2 to 26.4. Blocks the chosen version does not have are marked in the palette and listed before you export.

`?` in the editor shows all keyboard and mouse controls.

## Formats

| Format | File | Used by | Read | Write |
|---|---|---|---|---|
| Litematica schematic | `.litematic` | Litematica | yes, all regions | yes (one region) |
| Axiom blueprint | `.bp` | Axiom | yes | yes, with a preview picture |
| Sponge schematic | `.schem` | WorldEdit, FastAsyncWorldEdit | versions 1, 2 and 3 | version 3 or 2 |
| Structure | `.nbt` | structure blocks, data packs | yes | yes |

Block entities (the contents of chests, sign texts and so on) are kept when a file is opened and exported again; the editor does not edit them. Entities are not kept.

From Minecraft 26.3 the game stores a block state under `id` and `properties` instead of `Name` and `Properties`. The export writes what the chosen version reads.

How the files were checked: files written by the editor are read back by [litemapy](https://github.com/SmylerMC/litemapy) and [mcschematic](https://github.com/Sloimayyy/mcschematic), files written by those libraries are read by the editor, and real blueprints saved by Axiom and structures from the game itself are read block for block. The tests in `test/formats` hold the details.

## Running it

It needs Node 24.

```sh
npm install
npm run dev        # http://localhost:5173
npm test           # unit tests
npm run build      # the finished site, in dist/
```

Or without Node on the machine:

```sh
docker run --rm -it -v "$PWD:/src" -w /src -p 5173:5173 node:24 sh -c "npm install && npm run dev"
```

`dist/` is a plain static site and works from any folder of any web server. Every change on `main` is published to GitHub Pages, at the address above, once it has been built and tested. The `Dockerfile` builds an image that serves the same site on port 8080:

```sh
docker build -t blockwright . && docker run --rm -p 8080:8080 blockwright
```

## Block data, textures and models

The game's textures and models are not part of this repository. When the editor starts, it downloads them from [misode/mcmeta](https://github.com/misode/mcmeta), a public copy of the data in the game's files, and keeps them in the browser's cache. Without a connection the blocks are drawn in plain colours, and editing and exporting work as usual.

What is in the repository is a list of the blocks with their properties, an average colour per block, and the game versions (`src/data`). `npm run gen:data` writes these files anew from mcmeta; run it when a new Minecraft version is out.

## How the code is laid out

| Folder | What is in it |
|---|---|
| `src/core` | The build itself: block states, the world, undo, shapes, turning and mirroring, placement rules, NBT |
| `src/formats` | Reading and writing the four file formats |
| `src/render` | The 3D view: block models, meshing, picking, the block pictures of the palette |
| `src/editor` | The editor's state and the tools |
| `src/ui` | The interface (React) |
| `test` | Unit tests, and a walk through the running editor in a browser (`test/e2e`) |

`AGENTS.md` has more for those who work on the code.

---

Not an official Minecraft product. Not approved by or associated with Mojang or Microsoft.
