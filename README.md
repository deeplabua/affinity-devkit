# affinity-devkit

**Claude draws in Affinity.** Ask for a poster, an illustration or an app screen and get real, editable
vector layers in [Affinity by Canva](https://www.affinity.studio/), not a flat picture.

<p align="center">
  <img src="examples/night-train-3d.jpg" width="70%" alt="Travel poster in a glossy 3D toy style: a coral steam train on a violet viaduct under a huge cratered moon">
</p>

It looks 3D, but it is about 1,300 editable objects, groups included: vector shapes with gradients
and blurs. The prompt used is below. The folder also had a `CLAUDE.md` that asked Claude to work part
by part, look at screenshots and take three to five rounds:

> Draw a travel poster in Affinity, 1200 × 1600: a night train crossing a viaduct under a huge moon, as a glossy 3D toy set. Three-quarter view from the front, the carriages curving away into the distance.
> Everything is round, chunky and smooth, like soft plastic in a studio. One big light from the top left: broad highlights, soft inner shading on the dark side, contact shadows where things touch.
> The moon is a real sphere with dented craters. The smoke is made of fluffy balls. The boiler shines like enamel, the windows glow.
> Deep violet night, coral train, cream moon. Title: NIGHT TRAIN, in puffy letters. Keep every part an editable layer.

The same train in other styles, an ink drawing, and an app screen whose colours are tokens with a
light and a dark value:

<p align="center">
  <img src="examples/night-train-light.jpg" width="49%" alt="The night train as a cinematic moonlit poster with fog in the forest">
  <img src="examples/night-train-paper.jpg" width="49%" alt="The night train as layered cut paper, blue and gold">
</p>
<p align="center">
  <img src="examples/ink-owl.jpg" width="49%" alt="Ink illustration: an owl on a branch in front of the moon">
  <img src="examples/ticket.jpg" width="49%" alt="A train ticket screen in a light and a dark theme">
</p>

Claude drew all of them through this server. The sheets of the cut-paper poster are textured
with an image of paper. More prompts and scene files are in [`examples/`](examples).

It works the other way too: Claude reads a design you made (layers, colours, spacing, text) and
writes code from it, much like the Figma MCP server does for Figma.

## Requirements

- Affinity by Canva 3.3 or newer, with **Settings → Model Context Protocol → Enable Affinity MCP**
  turned on (restart Affinity afterwards).
- Node.js 22 or newer.

## Install

Claude Code plugin (the MCP server plus three skills that teach the agent how to use it):

```
/plugin marketplace add deeplabua/affinity-devkit
/plugin install affinity-devkit@affinity-devkit
```

Or only the MCP server, in any MCP client:

```sh
claude mcp add affinity -- npx -y @deeplabua/affinity-devkit
```

```json
{
  "mcpServers": {
    "affinity": { "command": "npx", "args": ["-y", "@deeplabua/affinity-devkit"] }
  }
}
```

Then ask Claude "Is Affinity connected?". It calls `get_status`, which says what is missing if
something is.

## Try it

> Draw a travel poster in Affinity: a night train on a viaduct, mountains, a big moon. Flat vector,
> with a title.

> Build the login screen from `src/Login.tsx` in Affinity, with colour tokens for a light and a dark theme.

> Look at the design open in Affinity and write it as a React component.

For a drawing, say what the material, the light and the palette are, as in the prompt above: a detailed
prompt gives a much richer picture. Expect a few rounds: Claude builds it, looks at a screenshot and
fixes what is off. Work in a new document or a copy while you get to know it.

## Tools

| Tool | Figma MCP equivalent | What it does |
|---|---|---|
| `get_status` | `whoami` | Whether Affinity is reachable, its version, script permissions, open documents |
| `get_metadata` | `get_metadata` | Compact XML layer tree of a spread or node: ids, types, names, positions, sizes |
| `get_design_context` | `get_design_context` | A node for writing code: geometry, fills, gradients, strokes, radii, shadows, text runs, token bindings, padding and gaps, a CSS hint per node |
| `get_screenshot` | `get_screenshot` | JPEG of a spread or of the current selection (up to 1024 px), PNG of a spread of any size (`max_side`), or PNG of one node by `node_id` without selecting it |
| `get_variable_defs` | `get_variable_defs` | Colour tokens of the document: values per mode, how many layers use them, unbound colours |
| `set_variable` | — | Creates colour tokens or changes them, in one mode or several; bound layers are recoloured at once |
| `export_tokens` | — | Tokens as CSS variables (a block per theme) or W3C Design Tokens JSON with every mode |
| `import_tokens` | — | Tokens from W3C Design Tokens JSON (ours or Figma's variable export) |
| `delete_variable` | — | Deletes colour tokens; layers bound to them keep their colour, unbound |
| `bind_variable` | — | Binds layers' fill or stroke to a token, or unbinds them |
| `set_variable_mode` | — | Switches the document's theme (mode), or gives artboards and groups a mode of their own |
| `edit_variables` | — | Opens the tokens as a table in Affinity: a row per token, a column per mode, a theme switch; adds and deletes tokens |
| `sync_variables` | — | Keeps bound layers in step with token swatches while you edit in Affinity |
| `install_scripts` | — | Puts the token scripts (Colour Tokens, Next Theme) in Affinity's Scripts panel |
| `create_from_spec` | `use_figma`, partly | Builds a layout or a drawing from JSON, in a new document or inside an open one; layers bind to tokens by name; a drawing style can be applied |
| `export` | `download_assets` | Writes a spread to .png, .jpg, .webp, .svg or .pdf, or a node to .png, in any folder |
| `save_document` | — | Saves the document as .af on the Desktop (the only place Affinity lets scripts save), with a copy in any folder |
| `execute_script` | `use_figma` | Runs JavaScript against the [Affinity SDK](https://sdk.affinity.studio/latest/js/) |

Node ids from `get_metadata` hold while the document stays open: closing and reopening it gives
every node a new id (and the document a new session uuid). The read tools do not change
documents or the selection.

## Building from a description

`create_from_spec` takes layers as JSON: rect, ellipse, path (SVG data), text, image and group,
with gradients, strokes with pressure, shadows, blur, blend modes and clipping. A colour is a hex
value or `"$name"` of a colour token.

```json
{
  "width": 320,
  "height": 200,
  "background": "$bg",
  "tokens": { "bg": { "Light": "#F4F6FB", "Dark": "#0B1320" }, "brand": "#35BAF9" },
  "nodes": [
    { "type": "rect", "name": "Button", "x": 100, "y": 78, "width": 120, "height": 44, "radius": 22, "fill": "$brand" },
    { "type": "text", "x": 100, "y": 90, "width": 120, "align": "center", "text": "Open", "size": 16, "fill": "#0B1320" }
  ]
}
```

The whole spec is checked before anything is built, and every mistake is reported at once.
The call returns the ids of the new layers; `replace` with those ids rebuilds them in place.

`style` draws the same scene another way: `flat` as described, `ink` with an uneven outline,
dry breaks and grain. Its `palette` names the scene's colours, so one scene can have several
looks. The plugin's skills teach the agent both uses: `affinity-generate-design` (code → design)
and `affinity-draw` (illustrations).

## Colour tokens

Affinity's own global colours cannot be read or created through its SDK, so affinity-devkit
keeps tokens in the document itself:

- the tokens are a table of swatches in a **Tokens** group on a page of their own, the
  document's last page: a row per token, a column per mode (theme, such as Dark and Light),
  with a title and labels;
- a swatch is tagged `token.name` and `token.mode`; its fill is the token's value in that mode;
- a layer is bound by the tag `token.fill` or `token.stroke`;
- the document's mode is a tag of the group; an artboard or group tagged `token.mode` uses
  its own mode for everything inside it, like a Figma frame with an explicit mode.

Tags are saved in the `.af` file. `set_variable` recolours bound layers immediately, and
`set_variable_mode` recolours the whole document into another theme.

Without Claude, use Affinity's Scripts panel (Window ▸ Scripting ▸ Scripts Library) after
`install_scripts` has put two scripts there:

- **Colour Tokens** opens the table that `edit_variables` shows: change colours, pick the
  theme, add a token (the last row) or tick Delete, choose which layers keep their own
  theme, press OK;
- **Next Theme** switches the document to its next theme in one click. Layers that keep
  their own theme (a Light screen next to a Dark one) stay as they are; it lists them.

The panel runs scripts only with Settings ▸ Scripting ▸ Enable Affinity Scripting turned on.

Affinity gives scripts no menu items or shortcuts, so the panel is the place to run them.
Affinity cannot replace a library script from outside: after an update, delete the old one in
the panel and call `install_scripts` again.
`sync_variables` starts a timer inside Affinity, so editing a swatch by hand recolours its
layers, and recolouring a bound layer by hand unbinds it, as in Figma. The timer stops on
`sync_variables stop`, when the document closes or when Affinity quits; start it again after
reopening the document.

## Configuration

| Variable | Default |
|---|---|
| `AFFINITY_MCP_URL` | port 6767 on `[::1]`, then on `127.0.0.1`: Affinity listens on one of them |

## Status

Early (0.1): tested on macOS with Affinity 3.3.3. Built on Affinity's own MCP server and
[scripting SDK](https://sdk.affinity.studio/latest/js/), both still young, so an Affinity update may
break something; please open an issue. This is an independent project, not affiliated with Canva.

Known limitation: rebuilding a complex drawing inside a document that is already open is slow. The owl
above (about 1,400 layers in Affinity) took about 2 minutes to rebuild in place and 11 seconds to build
in a new document. For large drawings, ask for a new document, or change only the part that needs it. An
MCP client with a short tool timeout may give up waiting while Affinity is still building.

## Development

```sh
npm install
npm test          # against a mock of Affinity's MCP server
npm run build
```

## License

MIT
