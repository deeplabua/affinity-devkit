/**
 * A drawing style applied to a spec before it is built, so one scene can be drawn several
 * ways. The rules:
 * - a shape in the open gets an ink outline in a layer of its own, as wide as its size asks
 *   (node.outline overrides; 0 is none; what has a stroke already, or covers the whole
 *   scene, gets none);
 * - a shape clipped inside another one is its shade or highlight: grain on its edge, no
 *   outline — unless it has an outline width, then it is an object like any other;
 * - a bare line gets uneven pressure;
 * - text, images and nodes with styled: false stay as they are.
 */
import {
  type Cubic,
  cubicAt,
  cubicLength,
  ellipsePath,
  type Point,
  parsePath,
  pathData,
  rectPath,
  type Subpath,
  subpathLength,
} from "./path.js";
import type { BrushLine, Rgba, SpecBase, SpecNode, SpecPath, SpecShape } from "./spec.js";

export interface DrawingStyle {
  name: "flat" | "ink";
  inkColor?: Rgba;
  /** outline of a large shape; default: 1.2% of the scene's shorter side */
  inkWidth?: number;
  /** dry-brush breaks in the ink: 0 none, 1 many */
  breaks?: number;
  grain?: number;
  /** unevenness of outlines: 0 none, 1 hand-drawn, 2 a lot */
  wobble?: number;
}

const INK: Rgba = [0.067, 0.035, 0.086, 1];
const WHITE: Rgba = [1, 1, 1, 1];
const TAPER = [0.12, 0.75, 1, 0.95, 0.7, 0.1];

export function applyStyle(
  nodes: SpecNode[],
  style: DrawingStyle,
  scene: { width: number; height: number },
): SpecNode[] {
  const ink = style.name === "ink";
  const wobble = style.wobble ?? 0;
  const inkColor = style.inkColor ?? INK;
  const side = Math.max(1, Math.min(scene.width, scene.height));
  // the filter's reach does not depend on the page: less of it in a small scene
  const grain = style.grain ?? (ink ? 0.03 * Math.min(1, side / 1000) : 0);
  if (!ink && !grain && !wobble) return nodes;
  const inkWidth = style.inkWidth ?? side * 0.012;
  const breaks = style.breaks ?? 0.7;

  const draw = (n: SpecNode, clipped: boolean): SpecNode => {
    if (n.styled === false || n.kind === "text" || n.kind === "strokes") return n;
    if (n.kind === "group") return { ...n, children: n.children.map((c) => draw(c, clipped)) };
    if (n.fill?.type === "image") return n;

    const outlines = wobble ? outlineOf(n).map((s) => wobbled(s, wobble, side)) : outlineOf(n);
    const seed = random(hash(`${n.name}${n.x},${n.y},${n.width},${n.height}`));
    let shape: SpecShape | SpecPath = n;
    if (wobble) {
      const { paths: _, radius: __, ...rest } = n as SpecBase & { paths?: unknown; radius?: unknown };
      shape = { ...(rest as SpecBase), kind: "path", paths: [{ d: pathData(outlines) }] };
    }
    if (n.children) shape = { ...shape, children: n.children.map((c) => draw(c, true)) };

    if (!n.fill) {
      if (!ink || !n.stroke || n.stroke.pressure || n.stroke.dash) return shape;
      const [only] = outlines;
      const pressure =
        outlines.length === 1 && only && !only.closed
          ? TAPER
          : uneven(Math.max(...outlines.map(subpathLength)), side, true, seed);
      return { ...shape, stroke: { cap: "round", join: "round", ...n.stroke, pressure } };
    }

    const object = !clipped || (n.outline ?? 0) > 0;
    if (!object) return grain && n.grain === undefined ? { ...shape, grain } : shape;
    if (!ink) return shape;
    const covers = n.width >= scene.width * 0.95 && n.height >= scene.height * 0.95;
    const size = Math.min(1, Math.max(0.35, Math.sqrt(Math.min(n.width, n.height) / (side * 0.25))));
    const width = n.outline ?? (n.stroke || covers ? 0 : inkWidth * size);
    if (!width) return shape;

    // what applies to the whole object moves from the shape to the group around both
    const outer: SpecBase = { name: n.name, x: n.x, y: n.y, width: n.width, height: n.height };
    for (const key of [
      "opacity",
      "hidden",
      "transform",
      "shadows",
      "blur",
      "backgroundBlur",
      "tokenMode",
      "blendMode",
    ] as const) {
      if (shape[key] === undefined) continue;
      Object.assign(outer, { [key]: shape[key] });
      shape = { ...shape, [key]: undefined };
    }
    const box = { x: n.x, y: n.y, width: n.width, height: n.height };
    const lines: SpecNode[] = outlines
      .filter((s) => s.segments.length > 0)
      .map((s) => ({
        kind: "path",
        name: "line",
        ...box,
        paths: [{ d: pathData([s]) }],
        stroke: {
          paint: { type: "solid", color: inkColor },
          weight: width,
          align: "center",
          cap: "round",
          join: "round",
          pressure: uneven(subpathLength(s), side, s.closed, seed),
        },
      }));
    const dry = breaks ? outlines.flatMap((s) => dryBreaks(s, width, breaks, side, seed)) : [];
    const inked: SpecNode = {
      kind: "group",
      name: "ink",
      ...box,
      children: dry.length
        ? [...lines, { kind: "strokes", name: "dry", ...box, strokes: dry, blendMode: "Erase" }]
        : lines,
    };
    return { ...outer, kind: "group", children: [{ ...shape, name: "fill" }, inked] };
  };
  return nodes.map((n) => draw(n, false));
}

function outlineOf(n: SpecShape | SpecPath): Subpath[] {
  if (n.kind === "path") return n.paths.flatMap((p) => parsePath(p.d));
  return [n.kind === "ellipse" ? ellipsePath(n) : rectPath(n, n.radius)];
}

/** Numbers 0–1 that depend only on the seed: rebuilding a scene gives the same drawing. */
export function random(seed: number): () => number {
  let s = (seed % 2147483646) + 1;
  return () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
}

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

function uneven(length: number, side: number, closed: boolean, rnd: () => number): number[] {
  const n = Math.min(60, Math.max(3, Math.round(length / (side * 0.055))));
  const out = Array.from({ length: n + 1 }, () => 0.68 + 0.32 * rnd());
  if (closed) out[n] = out[0] as number;
  return out.map((v) => Math.round(v * 100) / 100);
}

/** Smooth noise, −1…1. */
function noise(x: number, y: number, channel: number): number {
  const at = (i: number, j: number) => {
    const t = Math.sin(i * 127.1 + j * 311.7 + channel * 74.7) * 43758.5453;
    return (t - Math.floor(t)) * 2 - 1;
  };
  const [i, j] = [Math.floor(x), Math.floor(y)];
  const ease = (t: number) => t * t * (3 - 2 * t);
  const [u, v] = [ease(x - i), ease(y - j)];
  const row = (k: number) => at(i, k) * (1 - u) + at(i + 1, k) * u;
  return row(j) * (1 - v) + row(j + 1) * v;
}

/**
 * Moves the outline by noise that depends on the place alone, so shapes that touch still
 * touch. Each piece keeps the direction the moved curve has at its ends: no kinks, also on
 * long straight edges.
 */
function wobbled(s: Subpath, strength: number, side: number): Subpath {
  const reach = strength * side * 0.002;
  const wave = side * 0.07;
  const move = ([x, y]: Point): Point => [
    x + reach * noise(x / wave, y / wave, 1),
    y + reach * noise(x / wave, y / wave, 2),
  ];
  const segments = s.segments.flatMap((c): Cubic[] => {
    const n = Math.max(1, Math.ceil(cubicLength(c) / (wave / 2)));
    const h = 1e-3;
    const at = (t: number) => move(cubicAt(c, t));
    const slope = (t: number): Point => {
      const [a, b] = [Math.max(0, t - h), Math.min(1, t + h)];
      const [p, q] = [at(a), at(b)];
      return [(q[0] - p[0]) / (b - a) / n / 3, (q[1] - p[1]) / (b - a) / n / 3];
    };
    return Array.from({ length: n }, (_, k) => {
      const [t0, t1] = [k / n, (k + 1) / n];
      const [p, q, u, v] = [at(t0), at(t1), slope(t0), slope(t1)];
      return [p, [p[0] + u[0], p[1] + u[1]], [q[0] - v[0], q[1] - v[1]], q];
    });
  });
  return { ...s, segments };
}

/** Thin lines along the ink, erased out of it: what a dry brush leaves. */
function dryBreaks(s: Subpath, width: number, amount: number, side: number, rnd: () => number): BrushLine[] {
  const step = side * 0.013;
  const points: Point[] = [];
  for (const c of s.segments) {
    const n = Math.max(1, Math.round(cubicLength(c) / step));
    for (let k = 0; k < n; k++) points.push(cubicAt(c, k / n));
  }
  const end = s.segments.at(-1)?.[3];
  if (end) points.push(end);
  const between = (a: number, b: number) => a + (b - a) * rnd();
  const count = Math.round((subpathLength(s) / (side * 0.079)) * amount);
  const out: BrushLine[] = [];
  for (let k = 0; k < count; k++) {
    const first = Math.floor(rnd() * points.length);
    const steps = Math.round(between(2, 5));
    const off = (rnd() < 0.5 ? -1 : 1) * width * between(0.12, 0.36);
    const line: number[] = [];
    for (let i = first; i <= first + steps && i + 1 < points.length; i++) {
      const [p, q] = [points[i] as Point, points[i + 1] as Point];
      const l = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1;
      line.push(p[0] - ((q[1] - p[1]) / l) * off, p[1] + ((q[0] - p[0]) / l) * off);
    }
    if (line.length < 6) continue;
    out.push({
      points: line.map((v) => Math.round(v * 100) / 100),
      weight: Math.round(width * between(0.1, 0.23) * 100) / 100,
      color: WHITE,
      pressure: [0.1, 0.6, 1, 0.6, 0.1],
    });
  }
  return out;
}
