# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses
[Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.1] - 2026-12-29

### Changed

- README and `examples/`: new posters drawn from a prompt, with the prompts.

## [0.1.0] - 2026-12-29

The first release.

### Added

- MCP server (stdio) on top of Affinity's built-in MCP server: one connection per process,
  `preamble` read on connect, library scripts with a JSON result line.
- Tools `get_status`, `get_metadata`, `get_screenshot`, `execute_script`.
- Claude Code plugin with the `affinity-design` skill.
- Colour tokens kept as tagged swatches in the document: `get_variable_defs`, `set_variable`,
  `bind_variable`, and `sync_variables`, which keeps bound layers in step with the swatches
  inside Affinity.
- Modes (themes) for colour tokens: values per mode, the document's mode and per-artboard
  modes; `set_variable_mode` switches them and recolours the bound layers.
- `edit_variables`: a table of the tokens in an Affinity dialog, with a theme switch.
- The Tokens table sits on a page of its own at the end of the document, with a title,
  mode and token labels, and a page size that follows the table.
- The Figma importer keeps colour variables with their modes and frames' explicit modes.
- `install_scripts` saves the Colour Tokens and Next Theme scripts to Affinity's Scripts
  panel, for use without Claude. An older copy there is reported, since Affinity cannot
  replace it; Next Theme names the layers that keep their own theme.
- `get_design_context` describes a node for code: geometry, fills and gradients, strokes,
  corner radii, shadows and blur, text runs, token bindings per mode, padding, axis and
  gaps of children, a background shape, and a CSS hint per node.
- `export_tokens` writes the tokens as CSS custom properties or W3C Design Tokens (DTCG)
  JSON with every mode; `import_tokens` reads DTCG JSON, including Figma's variable export.
- `delete_variable` deletes colour tokens: the rows below move up, bound layers keep their
  colour and are unbound. The Colour Tokens window adds a token (its last row) and deletes
  the ticked ones.
- The Colour Tokens window lists layers that keep their own theme, each with a switch to
  another theme or to follow the document.
- `get_screenshot` renders one node by `node_id` as a PNG, small nodes enlarged, without
  changing the selection or the undo history: it exports the node's spread to a file on
  the Desktop for a moment and crops it.
- `create_from_spec` builds layouts and drawings from JSON, in a new document or inside an open
  one: shapes, SVG paths, text, images and groups; layers bind to colour tokens by name;
  `replace` rebuilds an earlier result; all mistakes in a spec are reported before anything is
  built. A `style` draws the same scene flat or in ink with grain, in its own palette.
- `export` writes a spread to PNG, JPEG, WebP, SVG or PDF, or a node to PNG; `save_document` saves
  an .af file on the Desktop and copies it elsewhere. Existing files are kept unless
  `overwrite` is given.
- `get_screenshot` renders a spread as a PNG of any size with `max_side`.
- Skills `affinity-generate-design` and `affinity-draw`.
- `examples/`: three scenes for `create_from_spec` with their pictures.
- Finds Affinity on `127.0.0.1` as well as on `[::1]`: it listens on one of them.
