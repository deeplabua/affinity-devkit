/**
 * Draws a photo with strokes: reads its pixels, follows the direction of its forms and
 * returns brush lines for the builder. No filters and no tracing: each line is a stroke
 * somebody could have drawn, editable in Affinity.
 */
import { random } from "./drawing-style.js";
import type { Rgba as Pixels } from "./png.js";
import type { BrushLine, Rgba, SpecNode, SpecStrokes } from "./spec.js";

export const PHOTO_STYLES = ["engraving", "pencil", "oil"] as const;
export type PhotoStyle = (typeof PHOTO_STYLES)[number];

export interface PhotoOptions {
  style: PhotoStyle;
  /** the drawing's size; the photo is scaled to it, so it should have its proportions */
  width: number;
  height: number;
  /** what to draw, as points 0–1 across the photo; the rest stays paper. Default: all of it */
  outline?: [number, number][];
  /** colour of the paper or canvas */
  paper?: Rgba;
  /** engraving: colour of the lines */
  ink?: Rgba;
  /** oil: about this many strokes at most (default 8000); the widest brush is not limited */
  maxStrokes?: number;
}

/** The photo's longer side should be about this: strokes are sized for it. */
export const WORKING_SIZE = 512;

const PAPER = {
  engraving: [0.965, 0.937, 0.875, 1],
  pencil: [0.984, 0.969, 0.933, 1],
} satisfies Partial<Record<PhotoStyle, Rgba>>;

export function photoStrokes(photo: Pixels, options: PhotoOptions): SpecNode[] {
  const { width: W, height: H } = photo;
  const scale = options.width / W;
  const rnd = random(11);
  const between = (a: number, b: number) => a + (b - a) * rnd();

  const channels = [0, 1, 2].map((c) =>
    Float32Array.from({ length: W * H }, (_, i) => (photo.data[i * 4 + c] as number) / 255),
  );
  const [red, green, blue] = channels as [Float32Array, Float32Array, Float32Array];
  const light = red.map((r, i) => 0.3 * r + 0.59 * (green[i] as number) + 0.11 * (blue[i] as number));
  const smooth = (a: Float32Array, sigma: number) => gaussian(a, W, H, sigma);
  const at = (a: Float32Array, x: number, y: number) =>
    a[clamp(Math.round(y), H - 1) * W + clamp(Math.round(x), W - 1)] as number;
  const inside = options.outline ? polygon(options.outline.map(([x, y]) => [x * W, y * H])) : () => true;
  // a gap between oil strokes shows the canvas: the photo's mean colour hides it
  const mean = (a: Float32Array) => a.reduce((s, v) => s + v, 0) / a.length;
  const paper: Rgba =
    options.paper ??
    (options.style === "oil" ? [mean(red), mean(green), mean(blue), 1] : [...PAPER[options.style]]);

  /** Direction along the forms: the weak axis of the smoothed structure tensor. */
  const flow = (sigma: number): Float32Array => {
    const l = smooth(light, 1);
    const xx = new Float32Array(W * H);
    const yy = new Float32Array(W * H);
    const xy = new Float32Array(W * H);
    for (let y = 1; y < H - 1; y++)
      for (let x = 1; x < W - 1; x++) {
        const i = y * W + x;
        const gx = (l[i + 1] as number) - (l[i - 1] as number);
        const gy = (l[i + W] as number) - (l[i - W] as number);
        xx[i] = gx * gx;
        yy[i] = gy * gy;
        xy[i] = gx * gy;
      }
    // where nothing near has a direction, the wider neighbourhood decides: no curls in the dark
    const [a, b, c] = [xx, yy, xy].map((q) => {
      const near = smooth(q, sigma);
      const wide = smooth(q, sigma * 3.5);
      return near.map((v, i) => v + (wide[i] as number) * 0.9);
    }) as [Float32Array, Float32Array, Float32Array];
    return a.map((v, i) => 0.5 * Math.atan2(2 * (c[i] as number), v - (b[i] as number)) + Math.PI / 2);
  };

  interface Stroke {
    points: number[];
    tones: number[];
  }
  interface Hatch {
    field: Float32Array;
    tone: Float32Array;
    /** turns the lines away from the forms' direction */
    turn?: number;
    /** draws only where the tone is below */
    below?: number;
    spacing: (tone: number) => number;
  }
  /** Evenly spaced lines along the field; the spacing follows the tone. */
  const hatch = ({ field, tone, turn = 0, below = 1, spacing }: Hatch): Stroke[] => {
    const cell = 2;
    const columns = Math.ceil(W / cell) + 1;
    const grid: number[][] = [];
    const near = (x: number, y: number, d: number) => {
      const r = Math.ceil(d / cell);
      const cx = Math.floor(x / cell);
      const cy = Math.floor(y / cell);
      for (let j = Math.max(0, cy - r); j <= cy + r; j++)
        for (let i = Math.max(0, cx - r); i <= Math.min(columns - 1, cx + r); i++) {
          const q = grid[j * columns + i];
          if (!q) continue;
          for (let k = 0; k < q.length; k += 2)
            if (((q[k] as number) - x) ** 2 + ((q[k + 1] as number) - y) ** 2 < d * d) return true;
        }
      return false;
    };
    const free = (x: number, y: number) =>
      x >= 0 && y >= 0 && x < W && y < H && at(tone, x, y) < below && inside(x, y);
    const seeds: [number, number, number][] = [];
    for (let y = 1; y < H; y += 2)
      for (let x = 1; x < W; x += 2) seeds.push([x + between(-1, 1), y + between(-1, 1), rnd()]);
    seeds.sort((a, b) => a[2] - b[2]);
    const out: Stroke[] = [];
    for (const [sx, sy] of seeds) {
      if (!free(sx, sy) || near(sx, sy, spacing(at(tone, sx, sy)))) continue;
      const half = (forward: boolean) => {
        const line: [number, number][] = [];
        let [x, y] = [sx, sy];
        let before = at(field, x, y) + turn + (forward ? 0 : Math.PI);
        for (let i = 0; i < 60; i++) {
          let a = at(field, x, y) + turn;
          if (Math.cos(a - before) < 0) a += Math.PI;
          if (Math.cos(a - before) < 0.75) break;
          before = a;
          x += Math.cos(a) * 2;
          y += Math.sin(a) * 2;
          if (!free(x, y) || near(x, y, spacing(at(tone, x, y)) * 0.62)) break;
          line.push([x, y]);
        }
        return line;
      };
      const line = [...half(false).reverse(), [sx, sy] as [number, number], ...half(true)];
      if (line.length < 4) continue;
      for (const [x, y] of line) {
        const k = Math.floor(y / cell) * columns + Math.floor(x / cell);
        grid[k] ??= [];
        (grid[k] as number[]).push(x, y);
      }
      const kept = line.filter((_, i) => i % 3 === 0 || i === line.length - 1);
      out.push({ points: kept.flat(), tones: kept.map(([x, y]) => at(tone, x, y)) });
    }
    return out;
  };
  /** Thickness from the tone; thin at both ends. */
  const pressure = (s: Stroke, of: (tone: number) => number) => {
    const out = s.tones.map((t) => Math.max(0.1, Math.min(1, of(t))));
    out[0] = (out[0] as number) * 0.35;
    out[out.length - 1] = (out[out.length - 1] as number) * 0.35;
    return out.map((v) => Math.round(v * 100) / 100);
  };
  const place = (points: number[]) => points.map((v) => Math.round(v * scale * 10) / 10);
  const brush = (points: number[], weight: number, color: Rgba, press: number[]): BrushLine => ({
    points: place(points),
    weight: Math.round(weight * scale * 10) / 10,
    color: color.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 1000) / 1000) as Rgba,
    pressure: press,
  });
  const frame = { x: 0, y: 0, width: options.width, height: options.height };
  const layer = (name: string, strokes: BrushLine[], blendMode?: string): SpecStrokes => ({
    kind: "strokes",
    name,
    ...frame,
    strokes,
    ...(blendMode ? { blendMode } : {}),
  });

  const layers: SpecStrokes[] = [];
  if (options.style === "engraving") {
    const field = flow(5);
    // a dark or flat photo would be all ink or all paper: stretch its tones
    const tone = levels(smooth(light, 1.6), W, H, inside);
    const ink = options.ink ?? [0.106, 0.102, 0.133, 1];
    const lines = (o: Omit<Hatch, "field" | "tone">, weight: number, of: (t: number) => number) =>
      hatch({ field, tone, ...o }).map((s) => brush(s.points, weight, ink, pressure(s, of)));
    layers.push(
      layer(
        "form",
        lines({ below: 0.9, spacing: (t) => 1.75 + t * 2.1 }, 1.95, (t) => 1.02 - t * 1.15),
      ),
      layer(
        "cross",
        lines({ turn: 1.1, below: 0.24, spacing: (t) => 2.2 + t * 6 }, 1.4, (t) => 1 - t * 2.4),
      ),
    );
  } else if (options.style === "pencil") {
    const field = flow(5);
    const tone = smooth(light, 2);
    const local = channels.map((c) => smooth(c, 2));
    // the local colour, stronger, in a limited set of shades, as from a box of pencils
    const pencil = (s: Stroke, strength: number, lift: number, alpha: number): Rgba => {
      const i = Math.floor(s.points.length / 4) * 2;
      const c = local.map((l) => at(l, s.points[i] as number, s.points[i + 1] as number));
      const mean = ((c[0] as number) + (c[1] as number) + (c[2] as number)) / 3;
      const shade = c.map(
        (v) => Math.round((mean + (v - mean) * strength + lift + between(-0.04, 0.04)) * 12) / 12,
      );
      return [...shade, alpha] as Rgba;
    };
    const pass = (
      name: string,
      o: Omit<Hatch, "field" | "tone">,
      weight: number,
      of: (t: number) => number,
      [strength, lift, alpha]: [number, number, number],
    ) =>
      layers.push(
        layer(
          name,
          hatch({ field, tone, ...o }).map((s) =>
            brush(s.points, weight, pencil(s, strength, lift, alpha), pressure(s, of)),
          ),
          "Multiply",
        ),
      );
    pass("base", { below: 0.95, spacing: () => 1.9 }, 3, () => 0.9, [1.35, 0.16, 0.6]);
    pass(
      "second",
      { turn: 0.35, below: 0.75, spacing: (t) => 1.9 + t * 2 },
      2,
      (t) => 1 - t * 0.7,
      [1.5, 0.08, 0.6],
    );
    pass(
      "dark",
      { turn: -0.3, below: 0.34, spacing: (t) => 1.8 + t * 3 },
      2,
      (t) => 1.05 - t * 1.6,
      [1.2, 0, 0.7],
    );
    layers.push(
      layer(
        "accent",
        hatch({ field, tone, below: 0.17, spacing: () => 1.8 }).map((s) =>
          brush(
            s.points,
            1.8,
            [0.11, 0.102, 0.169, 0.75],
            pressure(s, (t) => 1.05 - t * 3.5),
          ),
        ),
      ),
    );
  } else {
    const field = flow(4);
    const canvas = paper.slice(0, 3).map((v) => new Float32Array(W * H).fill(v)) as Float32Array[];
    const stamp = (x: number, y: number, r: number, c: number[]) => {
      for (let j = -r; j <= r; j++)
        for (let i = -r; i <= r; i++) {
          const [X, Y] = [Math.round(x + i), Math.round(y + j)];
          if (i * i + j * j > r * r || X < 0 || Y < 0 || X >= W || Y >= H) continue;
          for (let q = 0; q < 3; q++) (canvas[q] as Float32Array)[Y * W + X] = c[q] as number;
        }
    };
    // share: how much of the strokes left a brush may take. From wide brushes to fine ones; each goes only where the canvas is still off the photo
    const brushes: [radius: number, off: number, steps: number, share: number][] = [
      [26, 0, 9, 1],
      [13, 0.07, 10, 0.25],
      [6.5, 0.08, 10, 0.45],
      [3.2, 0.11, 8, 1],
    ];
    let left = options.maxStrokes ?? 8000;
    for (const [radius, off, steps, share] of brushes) {
      const goal = channels.map((c) => smooth(c, radius * 0.45));
      const gap = Math.max(4, radius * 0.95);
      const error = (x: number, y: number, c?: number[]) =>
        Math.hypot(
          ...[0, 1, 2].map(
            (q) =>
              at(goal[q] as Float32Array, x, y) -
              (c ? (c[q] as number) : at(canvas[q] as Float32Array, x, y)),
          ),
        );
      let seeds: { x: number; y: number; error: number; order: number }[] = [];
      for (let y = 0; y < H + gap; y += gap)
        for (let x = 0; x < W + gap; x += gap) {
          let worst = { x, y, error: -1 };
          let sum = 0;
          let n = 0;
          for (let j = 0; j < gap; j += 2)
            for (let i = 0; i < gap; i += 2) {
              const [px, py] = [x + i - gap / 2, y + j - gap / 2];
              const e = error(px, py);
              sum += e;
              n++;
              if (e > worst.error) worst = { x: px, y: py, error: e };
            }
          if (sum / n > off && inside(worst.x, worst.y))
            seeds.push({ ...worst, error: sum / n, order: rnd() });
        }
      const marks = radius > 10 ? 3 : radius > 4 ? 2 : 0;
      // the first brush covers the canvas whatever the limit
      const room = radius === 26 ? Number.POSITIVE_INFINITY : Math.floor((left * share) / (1 + marks));
      if (seeds.length > room) seeds = seeds.sort((a, b) => b.error - a.error).slice(0, room);
      seeds.sort((a, b) => a.order - b.order);
      const strokes: BrushLine[] = [];
      for (const seed of seeds) {
        const c = goal.map((g) => at(g, seed.x, seed.y));
        let { x, y } = seed;
        let before = at(field, x, y) + (rnd() < 0.5 ? Math.PI : 0);
        const line: [number, number][] = [[x, y]];
        for (let i = 0; i < steps; i++) {
          let a = at(field, x, y);
          if (Math.cos(a - before) < 0) a += Math.PI;
          a = before + Math.atan2(Math.sin(a - before), Math.cos(a - before)) * 0.6;
          before = a;
          x += Math.cos(a) * radius * 0.8;
          y += Math.sin(a) * radius * 0.8;
          if (!inside(x, y) || (i > 2 && error(x, y, c) > error(x, y) + 0.01)) break;
          line.push([x, y]);
        }
        if (line.length < 2)
          line.push([x + Math.cos(before) * radius * 0.4, y + Math.sin(before) * radius * 0.4]);
        for (const [px, py] of line) stamp(px, py, Math.round(radius * 0.9), c);
        const value = between(-0.035, 0.035);
        const warmth = between(-0.02, 0.02);
        const paint = [
          (c[0] as number) + value + warmth,
          (c[1] as number) + value,
          (c[2] as number) + value - warmth,
        ];
        const end = line.length - 1;
        strokes.push(
          brush(
            line.flat(),
            radius * 2,
            [...paint, 1] as Rgba,
            line.map((_, i) => (i === 0 ? 0.7 : i === end ? 0.35 : round2(between(0.85, 1)))),
          ),
        );
        // what the bristles leave, riding on the stroke
        for (let m = 0; m < marks; m++) {
          const shift = between(-0.75, 0.75) * radius;
          const tint = between(-0.09, 0.09);
          const trail = line.flatMap(([px, py], i) => {
            const next = line[Math.min(end, i + 1)] as [number, number];
            const last = line[Math.max(0, i - 1)] as [number, number];
            const l = Math.hypot(next[0] - last[0], next[1] - last[1]) || 1;
            return [px - ((next[1] - last[1]) / l) * shift, py + ((next[0] - last[0]) / l) * shift];
          });
          strokes.push(
            brush(
              trail,
              (radius * between(0.25, 0.6)) / 2,
              [...paint.map((v) => v + tint), 0.55] as Rgba,
              line.map((_, i) => (i === 0 || i === end ? 0.1 : round2(between(0.5, 1)))),
            ),
          );
        }
      }
      left = Math.max(0, left - strokes.length);
      layers.push(layer(`brush ${Math.round(radius * 2 * scale)}`, strokes));
    }
  }

  return [
    {
      kind: "rect",
      name: options.style === "oil" ? "canvas" : "paper",
      ...frame,
      fill: { type: "solid", color: paper },
    },
    ...layers.filter((l) => l.strokes.length > 0),
  ];
}

const clamp = (v: number, max: number) => Math.min(max, Math.max(0, v));
const round2 = (v: number) => Math.round(v * 100) / 100;

function gaussian(a: Float32Array, W: number, H: number, sigma: number): Float32Array {
  const r = Math.ceil(sigma * 2.5);
  const kernel = Array.from({ length: 2 * r + 1 }, (_, i) => Math.exp(-((i - r) ** 2) / (2 * sigma * sigma)));
  const total = kernel.reduce((s, v) => s + v, 0);
  const pass = (from: Float32Array, dx: number, dy: number) => {
    const to = new Float32Array(W * H);
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        let v = 0;
        for (let i = -r; i <= r; i++)
          v +=
            (from[clamp(y + i * dy, H - 1) * W + clamp(x + i * dx, W - 1)] as number) *
            (kernel[i + r] as number);
        to[y * W + x] = v / total;
      }
    return to;
  };
  return pass(pass(a, 1, 0), 0, 1);
}

/** Stretches the tones so the darkest and lightest 2% of the subject reach 0 and 1. */
function levels(
  a: Float32Array,
  W: number,
  H: number,
  inside: (x: number, y: number) => boolean,
): Float32Array {
  const sample: number[] = [];
  for (let y = 0; y < H; y += 3)
    for (let x = 0; x < W; x += 3) if (inside(x, y)) sample.push(a[y * W + x] as number);
  if (sample.length === 0) return a;
  sample.sort((p, q) => p - q);
  const low = sample[Math.floor(sample.length * 0.02)] as number;
  const high = sample[Math.floor(sample.length * 0.98)] as number;
  const span = Math.max(0.15, high - low);
  return a.map((v) => Math.min(1, Math.max(0, (v - low) / span)));
}

function polygon(points: [number, number][]): (x: number, y: number) => boolean {
  return (x, y) => {
    let odd = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const [a, b] = points[i] as [number, number];
      const [d, e] = points[j] as [number, number];
      if (b > y !== e > y && x < ((d - a) * (y - b)) / (e - b) + a) odd = !odd;
    }
    return odd;
  };
}

/**
 * Reads a photo of any format Affinity opens: a PNG of it with the longer side `side`, on
 * the Desktop. Runs inside Affinity (see script-wrapper.ts) in a document of its own,
 * which it closes.
 */
export function readPhotoScript(args: { source: string; path: string; side: number }): {
  path: string;
  width: number;
  height: number;
} {
  // biome-ignore lint/suspicious/noExplicitAny: SDK objects are untyped JavaScript
  type Sdk = any;
  const { Document, NewDocumentOptions, FileExportOptions, FileExportArea } = require("/document.js") as Sdk;
  const { UnitType } = require("/units.js") as Sdk;
  const { Bitmap } = require("/rasterobject.js") as Sdk;
  const { BitmapFill, FillDescriptor, BlendMode } = require("/fills.js") as Sdk;
  const { RasterExtendType, RasterFormat, RasterResamplerType } = require("affinity:raster") as Sdk;
  const { Transform, Rectangle } = require("/geometry.js") as Sdk;
  const { ShapeRectangle } = require("/shapes.js") as Sdk;
  const { ShapeNodeDefinition } = require("/nodes.js") as Sdk;
  const { LineStyleDescriptor } = require("/linestyle.js") as Sdk;
  const { AddChildNodesCommandBuilder } = require("/commands.js") as Sdk;
  let bitmap = Bitmap.loadFromFile(args.source);
  const formats = [RasterFormat.RGBA8, RasterFormat.RGBA16, RasterFormat.RGBAUF];
  if (!formats.some((f) => f.value === bitmap.format.value)) {
    // a fill with a grey bitmap comes out blank: copy whatever is not RGB
    const copy = Bitmap.create(bitmap.width, bitmap.height, RasterFormat.RGBA8);
    bitmap.copyTo(copy, new Rectangle(0, 0, bitmap.width, bitmap.height), 0, 0);
    bitmap = copy;
  }
  const k = args.side / Math.max(bitmap.width, bitmap.height);
  const width = Math.max(1, Math.round(bitmap.width * k));
  const height = Math.max(1, Math.round(bitmap.height * k));
  const opts = NewDocumentOptions.createDefault();
  opts.units = UnitType.Pixel;
  opts.dpi = 72;
  opts.width = width;
  opts.height = height;
  opts.createArtboard = false;
  const doc = Document.create(opts);
  try {
    const t = Transform.createIdentity();
    // a bitmap fill covers −1…1 in fill space
    t.data[0] = t.data[2] = width / 2;
    t.data[4] = t.data[5] = height / 2;
    const fill = BitmapFill.create(bitmap, RasterExtendType.Zero, RasterResamplerType.Bicubic, false);
    const none = FillDescriptor.createNone();
    const b = AddChildNodesCommandBuilder.create();
    b.setInsertionTarget([...doc.spreads][0]);
    b.addNode(
      ShapeNodeDefinition.create(
        ShapeRectangle.create(),
        new Rectangle(0, 0, width, height),
        FillDescriptor.create(fill, false, t, BlendMode.Normal, false),
        none,
        LineStyleDescriptor.createDefault(0),
        none,
      ),
    );
    doc.executeCommand(b.createCommand(false));
    const records = doc.export(
      args.path,
      FileExportOptions.createWithPresetName("PNG"),
      FileExportArea.createForSpreads("1"),
      { width, height },
    );
    return {
      path: String(records.all?.[0]?.path ?? args.path),
      width: bitmap.width,
      height: bitmap.height,
    };
  } finally {
    doc.close();
  }
}
