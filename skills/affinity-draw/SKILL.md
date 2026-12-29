---
name: affinity-draw
description: Draw an illustration in Affinity by Canva with vector shapes and a drawing style (ink with grain, flat vector), from a description or by looking at a photo. Use when the user asks to draw, illustrate, sketch or redraw a photo as a vector picture, cover or icon in Affinity.
---

# Drawing in Affinity

The scene and the style are separate: you describe the scene once as shapes with
`create_from_spec`, and `style` decides how it is drawn. The same nodes can be ink today and
flat tomorrow, in another palette.

## Steps

1. **Look.** With a photo, view it first. Note the big silhouette, the 5–10 masses inside it,
   where light comes from, and the two or three details that make it recognisable (an eye, a
   beak, a handle). Read coordinates off the photo and scale them to the canvas.
2. **Palette.** 8–14 named colours: for each main colour a base and a darker shade, some a
   highlight. Put them in `style.palette` and use `"$name"` in nodes. Take them from the photo
   or the brand; do not draw with raw hex.
3. **Scene.** Write it to a JSON file, back to front: background, things behind, the subject's
   silhouette, its parts, details. Long repeats (feathers, leaves, windows) are easier to
   generate with a short script that writes the JSON.
4. **Draw**: `create_from_spec` with `file`.
5. **Look again**, the whole and then close: `get_screenshot` with `max_side: 1600`, then
   `node_id` of the parts that matter. Check the silhouette first, then joints between shapes
   (gaps show in the flat style, where no ink covers them), then details.
6. **Fix and rebuild** with `document_uuid` and `replace`. Expect three or four rounds. A drawing of
   hundreds of ink shapes takes minutes to rebuild in an open document and seconds in a new one:
   build it anew without `document_uuid`, or replace only the part you changed.

## How a shape is built

```json
{
  "width": 1000,
  "height": 1000,
  "style": {
    "name": "ink",
    "palette": { "sky": "#0E3B43", "skin": "#E5232B", "skinD": "#A30E2C", "skinL": "#FF7A6B" }
  },
  "nodes": [
    { "type": "rect", "name": "sky", "x": 0, "y": 0, "width": 1000, "height": 1000, "fill": "$sky" },
    {
      "type": "path", "name": "apple",
      "d": "M500 320C620 240 800 320 780 540C764 720 640 840 500 800C360 840 236 720 220 540C200 320 380 240 500 320Z",
      "fill": "$skin",
      "children": [
        { "type": "path", "name": "shade", "fill": "$skinD",
          "d": "M780 420C760 640 640 760 360 780L500 900L900 800L900 400Z" },
        { "type": "path", "name": "light", "d": "M300 520C300 430 340 380 400 360",
          "stroke": { "color": "$skinL", "width": 18, "pressure": [0.1, 0.7, 1, 0.6, 0.1] } }
      ]
    },
    { "type": "path", "name": "stalk", "d": "M500 320C500 260 520 210 560 180",
      "stroke": { "color": "$skinD", "width": 20, "pressure": [1, 0.8, 0.5] } }
  ]
}
```

- **Shade and light are children** of the shape they fall on. They are clipped by it, so draw
  them generously past its edge; only the inner border is seen. One shade on the side away
  from the light is enough for most shapes.
- **Lines** are paths with `stroke` and no fill. `pressure` gives them life: thin at the ends.
- In the `ink` style each filled shape in the open gets an outline; children get grain instead.
  `outline` on a node sets its width, `0` removes it (soft spots, glints, the pupil); a child
  with an `outline` counts as an object of its own (a feather on the body).
- `wobble` is off. `1` suits scenes of plain rects and ellipses (gadgets, furniture, icons), which
  look ruled; paths already drawn by hand do not need it.
- `styled: false` keeps the style off a node and what is in it: a logo, a screen, lettering.

## What not to do

- Do not put live filters or an image trace over the photo and call it a drawing: it is a mask.
- Do not trace every detail. A clear silhouette with a few shades reads better.
- Curves: few points, smooth joints (the two controls at a point on one line). Corners only
  where the thing has them.
