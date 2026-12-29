/**
 * Converts a Figma file (REST API, `GET /v1/files/:key?geometry=paths`) into
 * SpecDocuments — one per page — for buildSpecScript.
 */
import type { Paint, Rgba, Shadow, SpecDocument, SpecNode, SpecText, Stroke, TextRun } from "./spec.js";

// Figma REST shapes, only the fields used here.
// biome-ignore lint/suspicious/noExplicitAny: Figma's JSON is wide and loosely typed
type FNode = any;
type Matrix = [[number, number, number], [number, number, number]];

const IDENTITY: Matrix = [
  [1, 0, 0],
  [0, 1, 0],
];

export interface ImportStats {
  nodes: number;
  /** Figma features not carried over, by kind */
  unsupported: Record<string, number>;
}

export interface ImportOptions {
  /** imageRef → local file path, for image fills */
  images?: Record<string, string>;
  /** space around the page's content */
  margin?: number;
  /**
   * the file's local variables, for colour tokens (Plugin API
   * figma.variables, or REST /v1/files/:key/variables/local)
   */
  variables?: FigmaVariables;
}

export interface FigmaVariables {
  collections: { id: string; name: string; modes: { id: string; name: string }[]; defaultModeId?: string }[];
  /** values: modeId → resolved RGBA (0–1) for COLOR variables */
  variables: {
    id: string;
    name: string;
    type: string;
    collection: string;
    values: Record<string, unknown>;
  }[];
}

export function parseFigmaUrl(input: string): { fileKey: string; nodeId?: string } {
  const m = input.match(/figma\.com\/(?:design|file)\/([0-9a-zA-Z]{22,128})(?:\/branch\/([0-9a-zA-Z]+))?/);
  if (!m) return { fileKey: input };
  const nodeParam = new URL(input).searchParams.get("node-id");
  return { fileKey: m[2] ?? (m[1] as string), nodeId: nodeParam?.replace("-", ":") };
}

export function figmaPageToSpec(
  page: FNode,
  options: ImportOptions = {},
): { spec: SpecDocument; stats: ImportStats } {
  const stats: ImportStats = { nodes: 0, unsupported: {} };
  const note = (what: string) => {
    stats.unsupported[what] = (stats.unsupported[what] ?? 0) + 1;
  };
  const margin = options.margin ?? 100;

  const top = (page.children ?? []).filter((n: FNode) => n.visible !== false && n.absoluteBoundingBox);
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const n of top) {
    const b = n.absoluteRenderBounds ?? n.absoluteBoundingBox;
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    maxX = Math.max(maxX, b.x + b.width);
    maxY = Math.max(maxY, b.y + b.height);
  }
  if (top.length === 0) {
    minX = minY = 0;
    maxX = maxY = 100;
  }
  const dx = margin - minX;
  const dy = margin - minY;

  const ctx: Ctx = {
    frame: [
      [1, 0, dx],
      [0, 1, dy],
    ],
    images: options.images ?? {},
    note,
    stats,
    variables: new Map((options.variables?.variables ?? []).map((v) => [v.id, v])),
    collections: new Map((options.variables?.collections ?? []).map((c) => [c.id, c])),
    tokens: new Map(),
    ...modeAxis(options.variables),
  };
  const children = top.flatMap((n: FNode) => convert(n, ctx));
  const axisModes = ctx.axis ? (ctx.collections.get(ctx.axis)?.modes ?? []).map((m) => m.name) : ["Default"];
  return {
    spec: {
      title: page.name,
      width: Math.ceil(maxX - minX + 2 * margin),
      height: Math.ceil(maxY - minY + 2 * margin),
      background: page.backgroundColor ? rgba(page.backgroundColor) : undefined,
      children,
      ...(ctx.tokens.size
        ? {
            tokens: [...ctx.tokens.entries()]
              .map(([name, values]) => ({ name, values }))
              .sort((a, b) => a.name.localeCompare(b.name)),
            tokenModes: axisModes,
            tokenMode: modeName(ctx, ctx.mode) ?? axisModes[0],
          }
        : {}),
    },
    stats,
  };
}

interface Ctx {
  /** page → build coordinates: the page shift, undoing rotated ancestors */
  frame: Matrix;
  images: Record<string, string>;
  note: (what: string) => void;
  stats: ImportStats;
  variables: Map<string, FigmaVariables["variables"][number]>;
  collections: Map<string, FigmaVariables["collections"][number]>;
  /** colour tokens used on the page: name → mode → value */
  tokens: Map<string, Record<string, Rgba>>;
  /** the collection whose modes become the document's modes (themes) */
  axis?: string;
  /** the axis mode in effect here: the page's default, or a frame's explicit mode */
  mode?: string;
}

/**
 * The document gets one set of modes: those of the colour collection with several
 * modes that holds the most colour variables (in DeepSnap: Dark and Light).
 */
function modeAxis(vars: FigmaVariables | undefined): { axis?: string; mode?: string } {
  let best: FigmaVariables["collections"][number] | undefined;
  let bestCount = 0;
  for (const c of vars?.collections ?? []) {
    if (c.modes.length < 2) continue;
    const count = vars?.variables.filter((v) => v.collection === c.id && v.type === "COLOR").length ?? 0;
    if (count > bestCount) {
      best = c;
      bestCount = count;
    }
  }
  if (!best) return {};
  return { axis: best.id, mode: best.defaultModeId ?? best.modes[0]?.id };
}

function modeName(ctx: Ctx, id: string | undefined): string | undefined {
  if (!ctx.axis || !id) return undefined;
  return ctx.collections.get(ctx.axis)?.modes.find((m) => m.id === id)?.name;
}

/**
 * The token a solid paint is bound to: the variable's name. The paint is bound only
 * when its colour is the variable's value in the mode in effect there; a token gets
 * its value in every mode of the document.
 */
function tokenOf(p: FNode, ctx: Ctx): string | undefined {
  const id = p.boundVariables?.color?.id;
  if (!id) return undefined;
  const v = ctx.variables.get(id);
  if (!v) {
    ctx.note("colour variable not found");
    return undefined;
  }
  if ((p.opacity ?? 1) < 1) {
    ctx.note("colour variable with paint opacity (not bound)");
    return undefined;
  }
  const coll = ctx.collections.get(v.collection);
  const modes = coll?.modes ?? [];
  const own = v.collection === ctx.axis ? ctx.mode : (coll?.defaultModeId ?? modes[0]?.id);
  const c = rgba(p.color);
  const near = (x: unknown) =>
    Array.isArray(x) && x.every((value, i) => Math.abs((value as number) - (c[i] as number)) < 0.01);
  if (!own || !near(v.values[own])) {
    ctx.note("colour variable overridden (not bound)");
    return undefined;
  }
  if (!ctx.tokens.has(v.name)) {
    const values: Record<string, Rgba> = {};
    const axisModes = ctx.axis ? (ctx.collections.get(ctx.axis)?.modes ?? []) : [];
    if (v.collection === ctx.axis)
      for (const m of modes) {
        const value = v.values[m.id];
        if (Array.isArray(value)) values[m.name] = value.slice(0, 4) as Rgba;
      }
    // a variable of another collection has the same value in every mode of the document
    else
      for (const m of axisModes.length ? axisModes : [{ name: "Default" }])
        values[m.name] = (v.values[own] as Rgba).slice(0, 4) as Rgba;
    ctx.tokens.set(v.name, values);
  }
  return v.name;
}

const CONTAINERS = new Set(["FRAME", "GROUP", "COMPONENT", "COMPONENT_SET", "INSTANCE", "SECTION"]);
const VECTORS = new Set(["VECTOR", "LINE", "STAR", "POLYGON", "REGULAR_POLYGON", "BOOLEAN_OPERATION"]);

function convert(n: FNode, ctx: Ctx): SpecNode[] {
  if (n.visible === false) return [];
  if (!n.absoluteBoundingBox) return [];
  ctx.stats.nodes++;
  // a frame with an explicit mode of the document's mode collection: a theme of its own
  const explicit: string | undefined = ctx.axis ? n.explicitVariableModes?.[ctx.axis] : undefined;
  let tokenMode: string | undefined;
  if (explicit && explicit !== ctx.mode) {
    ctx = { ...ctx, mode: explicit };
    tokenMode = modeName(ctx, explicit);
  }
  const place = placement(n, ctx);
  const box = place.box;
  const base = {
    name: String(n.name ?? n.type),
    ...box,
    ...(n.opacity !== undefined && n.opacity < 1 ? { opacity: n.opacity } : {}),
    ...(place.transform ? { transform: place.transform } : {}),
    ...effects(n, ctx),
    ...(tokenMode ? { tokenMode } : {}),
  };
  // inside a rotated node, children are placed in its unrotated frame
  const inner: Ctx = place.transform
    ? { ...ctx, frame: multiply(invert(toMatrix(place.transform)), ctx.frame) }
    : ctx;

  if (CONTAINERS.has(n.type)) {
    const kids = (n.children ?? []).flatMap((c: FNode) => convert(c, inner));
    const fill = paintOf(n.fills, ctx, box);
    const stroke = strokeOf(n, ctx, box);
    const hasLook = n.type !== "GROUP" && (fill || stroke);
    if (hasLook || (n.clipsContent && n.type !== "GROUP")) {
      const shape: SpecNode = {
        kind: "rect",
        ...base,
        ...(fill ? { fill } : {}),
        ...(stroke ? { stroke } : {}),
        ...radiusOf(n),
      };
      if (n.clipsContent) return [{ ...shape, children: kids }];
      return [{ kind: "group", ...base, children: [{ ...shape, name: `${base.name} background` }, ...kids] }];
    }
    return [{ kind: "group", ...base, children: kids }];
  }

  // Affinity cannot hold a text object without characters
  if (n.type === "TEXT") return n.characters ? [textOf(n, base, ctx)] : [];

  if (n.type === "RECTANGLE" || n.type === "ELLIPSE") {
    if (
      n.type === "ELLIPSE" &&
      n.arcData &&
      (n.arcData.endingAngle - n.arcData.startingAngle < 6.28 || n.arcData.innerRadius > 0)
    ) {
      const { transform: _drop, ...flat } = base as typeof base & { transform?: unknown };
      return pathNode(n, flat, ctx);
    }
    const fill = paintOf(n.fills, ctx, box);
    const stroke = strokeOf(n, ctx, box);
    return [
      {
        kind: n.type === "ELLIPSE" ? "ellipse" : "rect",
        ...base,
        ...(fill ? { fill } : {}),
        ...(stroke ? { stroke } : {}),
        ...(n.type === "RECTANGLE" ? radiusOf(n) : {}),
      },
    ];
  }

  if (VECTORS.has(n.type)) {
    // vector geometry carries its own rotation
    const { transform: _drop, ...flat } = base as typeof base & { transform?: unknown };
    return pathNode(n, flat, ctx);
  }

  ctx.note(`node type ${n.type}`);
  return [];
}

function pathNode(n: FNode, base: Omit<SpecNode, "kind">, ctx: Ctx): SpecNode[] {
  const m = absoluteMatrix(n, ctx);
  const out: SpecNode[] = [];
  const fill = paintOf(n.fills, ctx, base);
  const stroke = strokeOf(n, ctx, base);
  const fillGeometry = (n.fillGeometry ?? []) as { path: string; windingRule: string }[];
  const strokeGeometry = (n.strokeGeometry ?? []) as { path: string; windingRule: string }[];
  if (fill && fillGeometry.length) {
    out.push({
      kind: "path",
      ...base,
      paths: fillGeometry.map((g) => ({ d: transformPath(g.path, m), evenOdd: g.windingRule === "EVENODD" })),
      fill,
    });
  }
  // Figma's REST API gives a stroke only as its outline, so it becomes a filled
  // path with the stroke's colour.
  if (stroke && strokeGeometry.length) {
    out.push({
      kind: "path",
      ...base,
      name: fill ? `${base.name} stroke` : base.name,
      paths: strokeGeometry.map((g) => ({
        d: transformPath(g.path, m),
        evenOdd: g.windingRule === "EVENODD",
      })),
      fill: stroke.paint,
    });
  }
  if (out.length === 0 && (fill || stroke)) ctx.note("vector without geometry");
  return out;
}

function textOf(n: FNode, base: Omit<SpecNode, "kind">, ctx: Ctx): SpecText {
  const style = n.style ?? {};
  const chars: string = n.characters ?? "";
  const overrides: number[] = n.characterStyleOverrides ?? [];
  const table: Record<string, FNode> = n.styleOverrideTable ?? {};
  const baseColor = solidColor(n.fills);
  const baseToken = solidToken(n.fills, ctx);
  const runs: TextRun[] = [];
  let start = 0;
  // Figma indexes overrides by UTF-16 code unit, as String.slice does
  const runOf = (from: number, to: number, id: number) => {
    const o = id ? (table[String(id)] ?? {}) : {};
    const s = { ...style, ...o };
    const color = o.fills ? solidColor(o.fills) : baseColor;
    const colorToken = o.fills ? solidToken(o.fills, ctx) : baseToken;
    runs.push({
      text: chars.slice(from, to),
      fontFamily: s.fontFamily ?? "Inter",
      fontWeight: s.fontWeight ?? 400,
      italic: !!s.italic,
      fontSize: s.fontSize ?? 12,
      ...(color ? { color } : {}),
      ...(colorToken ? { colorToken } : {}),
      ...(s.letterSpacing ? { letterSpacing: s.letterSpacing } : {}),
      ...(s.textDecoration === "UNDERLINE" ? { underline: true } : {}),
      ...(s.textDecoration === "STRIKETHROUGH" ? { strike: true } : {}),
    });
  };
  if (overrides.length === 0) runOf(0, chars.length, 0);
  else {
    for (let i = 1; i <= chars.length; i++) {
      const prev = overrides[i - 1] ?? 0;
      const cur = i < chars.length ? (overrides[i] ?? 0) : Number.NaN;
      if (cur !== prev) {
        runOf(start, i, prev);
        start = i;
      }
    }
  }
  if (runs.some((r) => r.underline || r.strike)) ctx.note("text decoration");
  if (style.textCase && style.textCase !== "ORIGINAL") ctx.note("text case");
  const align = ({ LEFT: "left", CENTER: "center", RIGHT: "right", JUSTIFIED: "justify" } as const)[
    (style.textAlignHorizontal ?? "LEFT") as "LEFT"
  ];
  const lineHeight =
    style.lineHeightUnit === "INTRINSIC_%" || !style.lineHeightPx ? undefined : style.lineHeightPx;
  const mode =
    n.style?.textAutoResize === "WIDTH_AND_HEIGHT" || style.textAutoResize === "WIDTH_AND_HEIGHT"
      ? "point"
      : "area";
  return {
    kind: "text",
    ...base,
    runs,
    align: align ?? "left",
    mode: chars.includes("\n") && mode === "point" ? "point" : mode,
    ...(lineHeight ? { lineHeight: round(lineHeight) } : {}),
    verticalAlign: ({ TOP: "top", CENTER: "center", BOTTOM: "bottom" } as const)[
      (style.textAlignVertical ?? "TOP") as "TOP"
    ],
  };
}

function paintOf(paints: FNode[] | undefined, ctx: Ctx, box?: Box): Paint | undefined {
  const visible = (paints ?? []).filter((p) => p.visible !== false && (p.opacity ?? 1) > 0);
  if (visible.length > 1) ctx.note("several fills (top one used)");
  const p = visible[visible.length - 1];
  if (!p) return undefined;
  const op = p.opacity ?? 1;
  if (p.type === "SOLID") {
    const token = tokenOf(p, ctx);
    return { type: "solid", color: withAlpha(rgba(p.color), op), ...(token ? { token } : {}) };
  }
  if (p.type === "GRADIENT_LINEAR" || p.type === "GRADIENT_RADIAL") {
    const h = p.gradientHandlePositions ?? [];
    const b = box ?? { x: 0, y: 0, width: 1, height: 1 };
    const at = (q: FNode, dx: number, dy: number): [number, number] => [
      round(b.x + (q?.x ?? dx) * b.width),
      round(b.y + (q?.y ?? dy) * b.height),
    ];
    return {
      type: p.type === "GRADIENT_LINEAR" ? "linear" : "radial",
      stops: (p.gradientStops ?? []).map((s: FNode) => ({
        position: s.position,
        color: withAlpha(rgba(s.color), op),
      })),
      // handles are in the node's box (0–1); the spec wants page coordinates
      from: at(h[0], 0, 0.5),
      to: at(h[1], 1, 0.5),
      edge: at(h[2], 0, 1),
    };
  }
  if (p.type === "IMAGE") {
    const path = ctx.images[p.imageRef];
    if (!path) ctx.note("image not downloaded");
    const b = box ?? { x: 0, y: 0, width: 1, height: 1 };
    return {
      type: "image",
      path: path ?? "",
      box: { x: b.x, y: b.y, width: b.width, height: b.height },
      ...(p.imageTransform ? { crop: p.imageTransform } : {}),
      scaleMode: ({ FILL: "fill", FIT: "fit", TILE: "tile", STRETCH: "stretch" } as const)[
        (p.scaleMode ?? "FILL") as "FILL"
      ],
    };
  }
  ctx.note(`paint ${p.type}`);
  return undefined;
}

function strokeOf(n: FNode, ctx: Ctx, box: Box): Stroke | undefined {
  const paint = paintOf(n.strokes, ctx, box);
  if (!paint || !(n.strokeWeight > 0)) return undefined;
  if (n.individualStrokeWeights) ctx.note("per-side stroke weights");
  return {
    paint,
    weight: n.strokeWeight,
    align: ({ INSIDE: "inside", OUTSIDE: "outside", CENTER: "center" } as const)[
      (n.strokeAlign ?? "CENTER") as "CENTER"
    ],
    cap:
      ({ NONE: "butt", ROUND: "round", SQUARE: "square" } as const)[(n.strokeCap ?? "NONE") as "NONE"] ??
      "butt",
    join: ({ MITER: "miter", ROUND: "round", BEVEL: "bevel" } as const)[(n.strokeJoin ?? "MITER") as "MITER"],
    ...(n.strokeDashes?.length ? { dash: n.strokeDashes } : {}),
  };
}

function radiusOf(n: FNode): { radius?: [number, number, number, number] } {
  if (Array.isArray(n.rectangleCornerRadii))
    return { radius: n.rectangleCornerRadii as [number, number, number, number] };
  if (n.cornerRadius) return { radius: [n.cornerRadius, n.cornerRadius, n.cornerRadius, n.cornerRadius] };
  return {};
}

function effects(n: FNode, _ctx: Ctx): { shadows?: Shadow[]; blur?: number; backgroundBlur?: number } {
  const out: { shadows?: Shadow[]; blur?: number; backgroundBlur?: number } = {};
  for (const e of n.effects ?? []) {
    if (e.visible === false) continue;
    if (e.type === "DROP_SHADOW" || e.type === "INNER_SHADOW") {
      out.shadows ??= [];
      out.shadows.push({
        type: e.type === "DROP_SHADOW" ? "drop" : "inner",
        color: rgba(e.color),
        offset: [e.offset?.x ?? 0, e.offset?.y ?? 0],
        radius: e.radius ?? 0,
        ...(e.spread ? { spread: e.spread } : {}),
      });
    } else if (e.type === "LAYER_BLUR") out.blur = e.radius;
    else if (e.type === "BACKGROUND_BLUR") out.backgroundBlur = e.radius;
  }
  return out;
}

function solidColor(paints: FNode[] | undefined): Rgba | undefined {
  const p = (paints ?? []).filter((x) => x.visible !== false && x.type === "SOLID").at(-1);
  return p ? withAlpha(rgba(p.color), p.opacity ?? 1) : undefined;
}

function solidToken(paints: FNode[] | undefined, ctx: Ctx): string | undefined {
  const p = (paints ?? []).filter((x) => x.visible !== false && x.type === "SOLID").at(-1);
  return p ? tokenOf(p, ctx) : undefined;
}

function rgba(c: FNode): Rgba {
  return [c?.r ?? 0, c?.g ?? 0, c?.b ?? 0, c?.a ?? 1];
}

function withAlpha(c: Rgba, opacity: number): Rgba {
  return [c[0], c[1], c[2], c[3] * opacity];
}

function round(v: number): number {
  return Math.round(v * 100) / 100;
}

/**
 * The node's local → page matrix. absoluteBoundingBox gives only the box; for
 * geometry we need the full transform, which Figma gives per node relative to
 * its parent. We rebuild it from the box when the node is not rotated (the
 * common case) and from relativeTransform chains stored by annotateParents.
 */
function absoluteMatrix(n: FNode, ctx: Ctx): Matrix {
  return multiply(ctx.frame, n.__absoluteTransform ?? fromBox(n));
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Where the node goes in build coordinates. An axis-aligned node is just a box;
 * a rotated or flipped one is built unrotated at its origin and then turned by
 * `transform` (x' = a·x + b·y + c, y' = d·x + e·y + f).
 */
function placement(
  n: FNode,
  ctx: Ctx,
): { box: Box; transform?: [number, number, number, number, number, number] } {
  if (!n.__absoluteTransform || !n.size) {
    const b = n.absoluteBoundingBox;
    const [[, , tx], [, , ty]] = ctx.frame;
    return {
      box: { x: round(b.x + tx), y: round(b.y + ty), width: round(b.width), height: round(b.height) },
    };
  }
  const m = absoluteMatrix(n, ctx);
  const [[a, b, c], [d, e, f]] = m;
  const sx = Math.hypot(a, d);
  const sy = Math.hypot(b, e);
  const box = { x: round(c), y: round(f), width: round(n.size.x * sx), height: round(n.size.y * sy) };
  if (Math.abs(b) < 1e-6 && Math.abs(d) < 1e-6 && a > 0 && e > 0) return { box };
  // rotation/flip about the box origin
  const ra = a / sx;
  const rb = b / sy;
  const rd = d / sx;
  const re = e / sy;
  return {
    box,
    transform: [ra, rb, c - ra * c - rb * f, rd, re, f - rd * c - re * f].map(
      (v) => Math.round(v * 1e6) / 1e6,
    ) as [number, number, number, number, number, number],
  };
}

function toMatrix(t: number[]): Matrix {
  return [
    [t[0] ?? 1, t[1] ?? 0, t[2] ?? 0],
    [t[3] ?? 0, t[4] ?? 1, t[5] ?? 0],
  ];
}

function invert(m: Matrix): Matrix {
  const [[a, b, c], [d, e, f]] = m;
  const det = a * e - b * d || 1;
  const ia = e / det;
  const ib = -b / det;
  const id = -d / det;
  const ie = a / det;
  return [
    [ia, ib, -(ia * c + ib * f)],
    [id, ie, -(id * c + ie * f)],
  ];
}

function fromBox(n: FNode): Matrix {
  const b = n.absoluteBoundingBox;
  return [
    [1, 0, b.x],
    [0, 1, b.y],
  ];
}

/** Stores each node's absolute transform (from relativeTransform chains) on the node. */
export function annotateTransforms(node: FNode, parent: Matrix = IDENTITY): void {
  for (const child of node.children ?? []) {
    const rel: Matrix | undefined = child.relativeTransform;
    const abs = rel ? multiply(parent, rel) : parent;
    child.__absoluteTransform = abs;
    annotateTransforms(child, abs);
  }
}

function multiply(a: Matrix, b: Matrix): Matrix {
  return [
    [
      a[0][0] * b[0][0] + a[0][1] * b[1][0],
      a[0][0] * b[0][1] + a[0][1] * b[1][1],
      a[0][0] * b[0][2] + a[0][1] * b[1][2] + a[0][2],
    ],
    [
      a[1][0] * b[0][0] + a[1][1] * b[1][0],
      a[1][0] * b[0][1] + a[1][1] * b[1][1],
      a[1][0] * b[0][2] + a[1][1] * b[1][2] + a[1][2],
    ],
  ];
}

/** Applies an affine matrix to SVG path data with absolute M/L/C/Q/Z commands (as Figma writes it). */
export function transformPath(d: string, m: Matrix): string {
  const tokens = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g) ?? [];
  const out: string[] = [];
  let i = 0;
  let cmd = "";
  const pt = () => {
    const x = Number(tokens[i++]);
    const y = Number(tokens[i++]);
    return `${round3(m[0][0] * x + m[0][1] * y + m[0][2])} ${round3(m[1][0] * x + m[1][1] * y + m[1][2])}`;
  };
  while (i < tokens.length) {
    const tk = tokens[i] as string;
    if (/[a-zA-Z]/.test(tk)) {
      cmd = tk;
      i++;
      if (cmd === "Z" || cmd === "z") {
        out.push("Z");
        continue;
      }
    }
    const pairs = { M: 1, L: 1, C: 3, Q: 2 }[cmd.toUpperCase() as "M"];
    if (!pairs || cmd !== cmd.toUpperCase())
      throw new Error(`Unexpected path command ${cmd} in Figma geometry`);
    const pts: string[] = [];
    for (let k = 0; k < pairs; k++) pts.push(pt());
    out.push(`${cmd} ${pts.join(" ")}`);
  }
  return out.join(" ");
}

function round3(v: number): number {
  return Math.round(v * 1000) / 1000;
}
