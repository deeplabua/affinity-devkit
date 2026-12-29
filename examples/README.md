# Examples

## Posters from a prompt

Drawn by Claude through affinity-devkit. These are the prompts used, but not the only input: Claude also
had the `affinity-draw` skill and was asked to aim for light and depth and to take several rounds. The same
prompt will give you a different picture.

### Glossy 3D toy: `night-train-3d.jpg`

> Draw a travel poster in Affinity, 1200 × 1600: a night train crossing a viaduct under a huge moon, as a glossy 3D toy set. Three-quarter view from the front, the carriages curving away into the distance.
> Everything is round, chunky and smooth, like soft plastic in a studio. One big light from the top left: broad highlights, soft inner shading on the dark side, contact shadows where things touch.
> The moon is a real sphere with dented craters. The smoke is made of fluffy balls. The boiler shines like enamel, the windows glow.
> Deep violet night, coral train, cream moon. Title: NIGHT TRAIN, in puffy letters. Keep every part an editable layer.

### Moonlight: `night-train-light.jpg`

> Draw a travel poster in Affinity, 1200 × 1600: a night train crossing a stone viaduct under a huge moon.
> Make it deep and atmospheric, not flat. The moon is the light source: a soft glow around it, a cold rim of light on the peaks, the roofs and the smoke.
> Five mountain ranges fade into blue mist. Warm light spills from the windows onto the stone, and the headlamp cuts through the fog.
> Soft shadows under the arches, a dark blurred forest up close, fine film grain on top.
> Title: NIGHT TRAIN. Keep every part an editable layer.

### Cut paper: `night-train-paper.jpg`

The sheets are textured with an image of paper.

> Draw a travel poster in Affinity, 1200 × 1600: a night train crossing a viaduct under a huge moon, as if it were cut from layered paper.
> Build it like a paper theatre: at least eight sheets, from the moon at the back to the pines in front. Each sheet casts a soft shadow on the one behind, and the shadows grow as the sheets come closer.
> Give the edges a thin light bevel and the paper a faint grain. Light the scene from inside: the moon and the windows glow warm.
> Night blues, one warm accent. Title: NIGHT TRAIN, cut from paper too. Keep every part an editable layer.

## Scenes to build yourself

Each script prints the JSON of a scene. Write it to a file and give `create_from_spec` its path as `file`.

| Scene | Command |
|---|---|
| Flat travel poster (`night-train.jpg`) | `node night-train.mjs > night-train.json` |
| Owl in ink (`ink-owl.jpg`) | `node ink-owl.mjs > ink-owl.json` |
| Ticket screen, light and dark (`ticket.jpg`) | `node ticket.mjs /absolute/path/picture.png > ticket.json` |

The ticket needs a picture: the `picture` layer of the flat poster, written to a PNG with the `export` tool.
