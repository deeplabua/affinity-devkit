---
name: affinity-design
description: Read and inspect designs open in Affinity by Canva — the layer tree, node ids, positions and screenshots — and run Affinity SDK scripts. Use when the user mentions Affinity, an .af file, or wants to implement, check or change a design that is open in Affinity.
---

# Working with Affinity designs

The `affinity` MCP server (affinity-devkit) talks to the MCP server built into
Affinity by Canva. It needs Affinity 3.2 or newer running, with
**Settings → Model Context Protocol → Enable Affinity MCP** turned on.

## Order of calls

1. `get_status` — is Affinity reachable, which documents are open (`sessionUuid`),
   which script permissions are on. If `available` is false, tell the user how to turn
   the MCP server on (the `hint` field) and stop.
2. `get_metadata` — the layer tree of the current spread as compact XML: `id`, type,
   `name`, `x`/`y`/`width`/`height` in spread units, `hidden`/`locked`. Start broad with a
   small `max_depth`, then pass a `node_id` to look deeper. Ids hold while the document
   stays open; after it is closed and reopened, read them again.
3. `get_screenshot` — look at the spread (`target: "spread"`), at what the user selected
   in Affinity (`target: "selection"`), or at one node (`node_id`, a PNG of its area,
   enlarged up to `max_side`). A spread larger than 1024 px: give `max_side` too. Check visually before describing a design or writing code
   for it.
4. `get_design_context` — before writing code for a node: its geometry (also relative to
   its parent), fills and gradients, strokes, corner radii, shadows, text runs, colour
   tokens per mode, and per container the padding, the axis and gaps of its children and
   the child shape that is its background. Each node has a `css` hint with token colours as
   `var(--name, #fallback)`, the names `export_tokens` writes. Start from a `node_id`: a
   whole spread is large.
5. Colour tokens — see below.
6. Building and drawing: `create_from_spec` — see the skills `affinity-generate-design` (screens,
   layouts) and `affinity-draw` (illustrations). Files: `export` (png, jpg, webp, svg, pdf) and
   `save_document` (.af; scripts can save only to the Desktop, `copy_to` copies it elsewhere).
7. `execute_script` — anything the tools above do not cover. It can change documents:
   do that only when the user asked for a change.

## Colour tokens

Affinity's global colours are invisible to its SDK, so tokens live in the document as
tagged swatches in a **Tokens** group (`token.name`, `token.mode`) on a page of its own, the
last page of the document: a row per token, a column per mode (theme). Layers are bound with
the tags `token.fill` / `token.stroke`. When the user asks where the palette is: on that page
(`page` in `get_variable_defs`), and in the Layers panel as the group Tokens.

- `get_variable_defs` — tokens with values and usage; `stale` counts bound layers whose
  colour no longer matches; `unbound` lists colours that might become tokens.
- `set_variable` — create or change tokens; bound layers are recoloured at once.
- `bind_variable` — bind node ids to a token (`name: null` unbinds).
- `set_variable_mode` — switch the document's theme, or give artboards and groups
  (`node_ids`) a mode of their own; `mode: null` there makes them follow the document again.
- `edit_variables` — when the user wants to see or edit the palette by hand: opens a table
  in Affinity and waits until they press OK or Cancel. There they can also add a token (the
  last row), delete tokens and release layers that keep their own theme.
- `export_tokens` — tokens for code: `css` (custom properties, a block per theme) or `dtcg`
  (W3C Design Tokens JSON with every mode); write the text to the project's file.
- `import_tokens` — tokens from DTCG JSON (an `export_tokens` file, or Figma's variable
  export: one file per mode, imported with its `mode`).
- `delete_variable` — delete tokens; layers bound to them keep their colour, unbound.
- `install_scripts` — when the user wants to switch themes or edit tokens without Claude:
  puts Colour Tokens and Next Theme in Affinity's Scripts panel (Window ▸ Scripting ▸
  Scripts Library); running them needs Settings ▸ Scripting ▸ Enable Affinity Scripting. Scripts cannot add menu items or shortcuts.
- `sync_variables start` — when the user wants to edit swatches by hand in Affinity: a
  changed swatch recolours its layers, a bound layer recoloured by hand is unbound. It runs
  until `stop`, the document closes or Affinity quits.
- Use token names when writing code from a design, and prefer binding to an existing token
  over a raw colour when changing a design.

## Writing scripts for `execute_script`

- Plain JavaScript, no `import` or type annotations. Load SDK modules with
  `require('/document.js')`, `require('/nodes.js')` and so on.
- Scripts return nothing: print results with `console.log`, ideally one
  `JSON.stringify(...)` line.
- `node.nodeId` is a BigInt — convert it with `String(...)` before `JSON.stringify`.
- `Document.current` is the active document; `doc.spreads`, `node.children` are
  iterable; `node.spreadBaseBox` gives `{x, y, width, height}`; `node.description` is
  the layer name.
- Setting `doc.selection` adds a step to the document's undo history — avoid it when
  only reading.
- `node.blendMode = …` does nothing, silently: use `doc.setBlendMode(BlendMode.Multiply, false, node)`.
- `createCommand(…).newNodes` of `AddChildNodesCommandBuilder` lists the nodes last first.
- `doc.export` scales by the size of the current spread, whichever spread it exports, and in a
  document of several spreads adds `_1` to the file's name: the real path is in the result,
  `records.all[0].path`.
- `PathBrush.createDefault()` and `RasterBrush.createDefault()` throw "not yet implemented".
- Work in a document of your own by its `sessionUuid`, and close only that one.
- SDK reference: https://sdk.affinity.studio/latest/js/
- Not in the SDK: symbols (components), swatch palettes and global colours (use the token
  tools), the list of text styles (only `styleName` on paragraph and glyph attributes).
- Layer tags: `DocumentCommand.createSetTagValueForKey(selection, key, value)`, read with
  `node.tagInterface.getValueForKey(key)`. Text colour lives in
  `node.storyInterface.story.getGlyphAtts(0).brushFill`, not in the layer's fill.
