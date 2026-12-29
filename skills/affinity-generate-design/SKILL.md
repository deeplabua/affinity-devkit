---
name: affinity-generate-design
description: Build a screen, component, banner or page layout in Affinity by Canva from code (React, SwiftUI, HTML/CSS) or from a description, with the create_from_spec tool. Use when the user wants to push UI code into Affinity, mock up a screen there, or add layers to an open Affinity document.
---

# Code → design in Affinity

`create_from_spec` builds layers from JSON. You work out the layout; Affinity has no auto
layout, so every position is a number you give.

## Steps

1. **Read the code**: the component, what it renders inside, and its theme (CSS variables,
   Tailwind config, a Swift colour set). If the app runs, look at it in a browser: measured
   boxes (`getBoundingClientRect`) beat sizes guessed from class names.
2. **Choose the place.** A new document unless the user named an open one: then pass its
   `document_uuid` (`get_status`), and `parent_id` or `at`. Do not add to the user's documents
   unasked.
3. **Tokens first.** Colours that have names in the code become `tokens`, with a value per
   theme, and the layers use `"$name"`; they are then bound and follow theme switches. In an
   open document call `get_variable_defs` and use the tokens it has. Raw hex is for one-offs.
4. **Write the spec** to a JSON file when it has more than about 20 nodes, and pass `file`:
   later fixes are small edits. Name layers as the code names its parts.
5. **Build, then look**: `get_screenshot` of the result (`max_side` 1600 for a page, `node_id`
   for a detail). Compare with the running app: text that overflows, wrong weights,
   misaligned rows, missing states.
6. **Fix and rebuild**: edit the file, call again with `document_uuid` and `replace` set to the
   ids of `created` from the last call. Repeat until it matches.
7. Say what the build reported in `warnings`, `skipped` and `not_bound` (for example a font
   that is not installed), and that a new document is unsaved. `save_document` only if asked.

## The format

```json
{
  "width": 390,
  "height": 300,
  "background": "$bg",
  "tokens": {
    "bg": { "Light": "#F4F6FB", "Dark": "#0B1320" },
    "card": { "Light": "#FFFFFF", "Dark": "#18243A" },
    "text": { "Light": "#101828", "Dark": "#F2F5FA" },
    "brand": "#1A86CC"
  },
  "mode": "Dark",
  "nodes": [
    {
      "type": "rect", "name": "Card", "x": 20, "y": 20, "width": 350, "height": 160, "radius": 24,
      "fill": "$card", "shadows": [{ "color": "#00000040", "y": 8, "blur": 24 }],
      "children": [
        { "type": "text", "name": "Title", "x": 44, "y": 44, "text": "Calendar",
          "font": "Inter", "size": 24, "weight": 700, "fill": "$text" },
        { "type": "rect", "name": "Button", "x": 44, "y": 112, "width": 120, "height": 44,
          "radius": 22, "fill": "$brand" },
        { "type": "text", "name": "Button label", "x": 44, "y": 124, "width": 120, "align": "center",
          "text": "Open", "font": "Inter", "size": 16, "weight": 600, "fill": "#FFFFFF" }
      ]
    }
  ]
}
```

- All coordinates are absolute in the scene, children too. y goes down.
- Later nodes lie on top. Children of a rect, ellipse, path or image are clipped to it, as with
  `overflow: hidden`; what must stick out (a badge on a corner) goes beside it, or use a group.
- Text: `y` is the top of the first line's box. To centre a label in a button, give the
  button's `x` and `width`, `align: "center"`, and `y` = button top + (height − line height) / 2.
  Paragraphs: `wrap: true` with `width`. Mixed styles: `runs`.
- A layer takes one token. A text whose runs use different tokens keeps its colours but is
  not bound: split it into several texts when the theme matters.
- Icons: `path` with the SVG's `d`, moved to its place (path data is absolute, and there is no
  scale field: transform the numbers with a script).
- Borders: CSS borders are `stroke` with `align: "inside"`. A border on one side is a thin rect.
- One drop and one inner shadow per layer; no spread.
- `theme_mode` on a group shows it in another theme beside the rest.

Flex and grid: compute the boxes yourself — padding, then gaps, then sizes — and keep the
numbers on the code's spacing scale.
