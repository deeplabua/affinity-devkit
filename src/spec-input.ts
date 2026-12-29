/**
 * The JSON that create_from_spec takes, its checks, and its translation to the builder's
 * SpecDocument. The public format is flat (a colour is a string, text has one style unless
 * it needs runs) and is checked as a whole, so one call reports every mistake.
 */
import { z } from "zod";
import { type Box, parsePath, pathBox, pathData } from "./path.js";
import type { Paint, Rgba, Shadow, SpecBase, SpecNode, Stroke, TextRun } from "./spec.js";

const BLEND_MODES: Record<string, string> = {
  normal: "Normal",
  multiply: "Multiply",
  screen: "Screen",
  overlay: "Overlay",
  darken: "Darken",
  lighten: "Lighten",
  "color-dodge": "ColourDodge",
  "color-burn": "ColourBurn",
  "hard-light": "HardLight",
  "soft-light": "SoftLight",
  difference: "Difference",
  exclusion: "Exclusion",
  hue: "Hue",
  saturation: "Saturation",
  color: "Colour",
  luminosity: "Luminosity",
  add: "Add",
  erase: "Erase",
};

const color = z.string().min(1);
const unit = z.number().min(0).max(1);
const point = z.array(z.number()).length(2);

const gradient = z.strictObject({
  type: z.enum(["linear", "radial"]),
  stops: z.array(z.strictObject({ position: unit, color })).min(2),
  angle: z.number().optional(),
  from: point.optional(),
  to: point.optional(),
});

const runFields = {
  font: z.string().min(1).optional(),
  size: z.number().positive().optional(),
  weight: z.number().min(1).max(1000).optional(),
  italic: z.boolean().optional(),
  letter_spacing: z.number().optional(),
};

export const nodeSchema = z.strictObject({
  type: z.enum(["rect", "ellipse", "path", "text", "image", "group"]),
  name: z.string().optional().describe("Layer name."),
  x: z.number().optional(),
  y: z.number().optional(),
  width: z.number().min(0).optional(),
  height: z.number().min(0).optional(),
  fill: z
    .union([color, gradient])
    .optional()
    .describe(
      'Colour, or {type: "linear", stops: [{position: 0, color}, …], angle: 180} with a CSS angle over the ' +
        'node\'s box; "radial" goes from its centre to its edge; from/to set both ends, absolute.',
    ),
  stroke: z
    .strictObject({
      color: z.union([color, gradient]),
      width: z.number().positive(),
      align: z.enum(["center", "inside", "outside"]).optional(),
      cap: z.enum(["butt", "round", "square"]).optional(),
      join: z.enum(["miter", "round", "bevel"]).optional(),
      dash: z.array(z.number().min(0)).min(1).optional(),
      pressure: z.array(unit).min(1).optional(),
    })
    .optional()
    .describe(
      "align defaults to center. pressure: thickness along the line, 0–1, e.g. [0.1, 1, 0.1] tapers.",
    ),
  radius: z
    .union([z.number().min(0), z.array(z.number().min(0)).length(4)])
    .optional()
    .describe("rect, image: one, or top-left, top-right, bottom-right, bottom-left."),
  d: z.string().optional().describe("path: SVG path data, absolute coordinates."),
  text: z.string().optional().describe("text: \\n starts a paragraph."),
  runs: z
    .array(z.strictObject({ text: z.string().min(1), fill: color.optional(), ...runFields }))
    .min(1)
    .optional()
    .describe(
      "text: pieces with their own style instead of text; each takes the node's where it says nothing.",
    ),
  ...runFields,
  align: z.enum(["left", "center", "right", "justify"]).optional(),
  line_height: z.number().positive().optional().describe("px"),
  wrap: z.boolean().optional().describe("text: wrap inside width; otherwise width only serves align."),
  src: z.string().optional().describe("image: absolute path of a file."),
  fit: z.enum(["cover", "contain", "stretch"]).optional(),
  opacity: unit.optional(),
  hidden: z.boolean().optional(),
  rotation: z
    .number()
    .optional()
    .describe("Degrees clockwise about the centre; the rest describes it unrotated."),
  blend_mode: z.enum(Object.keys(BLEND_MODES) as [string, ...string[]]).optional(),
  blur: z.number().min(0).optional(),
  background_blur: z.number().min(0).optional(),
  shadows: z
    .array(
      z.strictObject({
        color,
        x: z.number().default(0),
        y: z.number().default(0),
        blur: z.number().min(0).default(0),
        inner: z.boolean().default(false),
      }),
    )
    .optional()
    .describe("One drop and one inner shadow at most."),
  grain: unit
    .optional()
    .describe("Stippled edges: 0.03 reaches about 15 px, 0.01 about 5; a style may add it."),
  outline: z
    .number()
    .min(0)
    .optional()
    .describe("Width of the outline a style such as ink draws; 0 for none. Plain styles ignore it."),
  styled: z.boolean().optional().describe("false keeps the style off this node and what is in it."),
  theme_mode: z.string().optional().describe("Colour mode for this node and what is in it."),
  children: z
    .array(z.record(z.string(), z.unknown()))
    .optional()
    .describe("Nodes with these same fields; a rect, ellipse, path or image clips them to its shape."),
});
export type InputNode = z.infer<typeof nodeSchema>;

export const tokensSchema = z.record(
  z.string().min(1),
  z.union([z.string(), z.record(z.string(), z.string())]),
);

export const styleSchema = z.strictObject({
  name: z
    .enum(["flat", "ink"])
    .describe(
      "flat: the shapes as described. ink: an uneven ink outline with dry breaks around shapes, grain on shapes " +
        "clipped inside them, pressure on bare lines.",
    ),
  palette: z
    .record(z.string(), z.string())
    .optional()
    .describe('Name → #hex for "$name" colours; goes before tokens of the same name and binds nothing.'),
  ink_color: z.string().optional().describe("Default #110916."),
  ink_width: z
    .number()
    .positive()
    .optional()
    .describe("Outline of a large shape, px; smaller ones get less."),
  breaks: z.number().min(0).max(3).optional().describe("Dry-brush breaks in the ink; default 0.7."),
  grain: unit.optional().describe("Default 0.03 for ink (less in a scene under 1000 px), 0 for flat."),
  wobble: z
    .number()
    .min(0)
    .max(3)
    .optional()
    .describe("Hand-drawn unevenness of outlines; default 0. 1 suits ruler-straight shapes, 2 is a lot."),
});
export type StyleInput = z.infer<typeof styleSchema>;

export function parseHex(value: string): Rgba | null {
  const m = /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(value.trim());
  if (!m) return null;
  let h = m[1] as string;
  if (h.length < 6) h = [...h].map((c) => c + c).join("");
  const at = (i: number) => Number.parseInt(h.slice(i, i + 2), 16) / 255;
  return [at(0), at(2), at(4), h.length === 8 ? at(6) : 1];
}

export interface ColorTable {
  /** colours of the style: not bound */
  palette: Record<string, string>;
  /** colour tokens, in the mode the document shows */
  tokens: Record<string, string>;
  /** token → mode → value, for nodes with a theme_mode of their own */
  modes?: Record<string, Record<string, string>>;
  /** the mode the nodes are placed in, when it is not the document's */
  mode?: string;
}

/** Every mistake in the spec, one per line. */
export class SpecError extends Error {
  constructor(readonly issues: string[]) {
    const shown = issues.slice(0, 20);
    if (issues.length > shown.length) shown.push(`…and ${issues.length - shown.length} more`);
    super(`The spec has mistakes; nothing was built.\n${shown.map((i) => `- ${i}`).join("\n")}`);
  }
}

/** Image files named by the nodes, so the caller can put them where Affinity reads. */
export type ImagePath = (src: string) => string;

export function toSpecNodes(
  nodes: unknown[],
  colors: ColorTable,
  imagePath: ImagePath = (src) => src,
): SpecNode[] {
  const issues: string[] = [];
  const out = nodes.map((node, i) => convert(node, `nodes[${i}]`, colors.mode));
  if (issues.length > 0) throw new SpecError(issues);
  return out.filter((n): n is SpecNode => n !== null);

  function convert(raw: unknown, path: string, outerMode?: string): SpecNode | null {
    const parsed = nodeSchema.safeParse(raw);
    const label = (raw as { name?: unknown } | null)?.name;
    const where = typeof label === "string" ? `${path} "${label}"` : path;
    if (!parsed.success) {
      for (const issue of parsed.error.issues)
        issues.push(`${where}: ${issue.path.length ? `${issue.path.join(".")}: ` : ""}${issue.message}`);
      // go on, so mistakes deeper down are reported in the same call
      const inner = (raw as { children?: unknown } | null)?.children;
      if (Array.isArray(inner)) inner.forEach((c, i) => void convert(c, `${path}.children[${i}]`));
      return null;
    }
    const n = parsed.data;
    const mode = n.theme_mode ?? outerMode;
    const problem = (message: string) => issues.push(`${where}: ${message}`);

    const colour = (value: string, field: string): { color: Rgba; token?: string } => {
      const none: Rgba = [0, 0, 0, 1];
      if (value.startsWith("$")) {
        const name = value.slice(1);
        const own = colors.palette[name];
        const hex = own ?? (mode && colors.modes?.[name]?.[mode]) ?? colors.tokens[name];
        const rgba = hex === undefined ? null : parseHex(hex);
        if (!rgba) {
          const known = [...Object.keys(colors.palette), ...Object.keys(colors.tokens)];
          problem(
            hex !== undefined
              ? `${field}: "${hex}" of ${value} is not #RRGGBB`
              : `${field}: no token or palette colour "${name}"` +
                  (known.length
                    ? ` (there are: ${known.slice(0, 12).join(", ")}${known.length > 12 ? "…" : ""})`
                    : ""),
          );
          return { color: none };
        }
        return own === undefined ? { color: rgba, token: name } : { color: rgba };
      }
      const rgba = parseHex(value);
      if (!rgba) problem(`${field}: "${value}" is neither #RRGGBB, #RRGGBBAA nor $token`);
      return { color: rgba ?? none };
    };

    const paint = (value: string | z.infer<typeof gradient>, box: Box, field: string): Paint => {
      if (typeof value === "string") return { type: "solid", ...colour(value, field) };
      const stops = value.stops.map((s, i) => ({
        position: s.position,
        color: colour(s.color, `${field}.stops[${i}]`).color,
      }));
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height / 2;
      if (value.from || value.to) {
        if (!value.from || !value.to) problem(`${field}: from and to go together`);
        const from = (value.from ?? [cx, cy]) as [number, number];
        return { type: value.type, stops, from, to: (value.to ?? from) as [number, number] };
      }
      if (value.type === "radial")
        return {
          type: "radial",
          stops,
          from: [cx, cy],
          to: [cx + box.width / 2, cy],
          edge: [cx, cy + box.height / 2],
        };
      // CSS: 0deg points up, 90deg right; the line is as long as the box is across at that angle
      const a = ((value.angle ?? 180) * Math.PI) / 180;
      const [ux, uy] = [Math.sin(a), -Math.cos(a)];
      const half = (Math.abs(box.width * ux) + Math.abs(box.height * uy)) / 2;
      return {
        type: "linear",
        stops,
        from: [cx - ux * half, cy - uy * half],
        to: [cx + ux * half, cy + uy * half],
      };
    };

    const needs = (...fields: ("x" | "y" | "width" | "height")[]) => {
      const missing = fields.filter((f) => n[f] === undefined);
      if (missing.length) problem(`a ${n.type} needs ${missing.join(", ")}`);
    };
    const only = (types: string[], ...fields: (keyof InputNode)[]) => {
      if (!types.includes(n.type))
        for (const f of fields) if (n[f] !== undefined) problem(`${f} does not apply to a ${n.type}`);
    };
    only(["path"], "d");
    only(
      ["text"],
      "text",
      "runs",
      "font",
      "size",
      "weight",
      "italic",
      "letter_spacing",
      "align",
      "line_height",
      "wrap",
    );
    only(["image"], "src", "fit");
    only(["rect", "image"], "radius");
    only(["rect", "ellipse", "path", "text"], "fill");
    only(["rect", "ellipse", "path", "image"], "stroke");

    const children = (n.children ?? [])
      .map((c, i) => convert(c, `${path}.children[${i}]`, mode))
      .filter((c): c is SpecNode => c !== null);

    let box: Box = { x: n.x ?? 0, y: n.y ?? 0, width: n.width ?? 0, height: n.height ?? 0 };
    let d = "";
    if (n.type === "path") {
      if (!n.d) problem("a path needs d");
      else
        try {
          const subpaths = parsePath(n.d);
          if (!subpaths.some((s) => s.segments.length > 0)) throw new Error("path data: nothing to draw");
          box = pathBox(subpaths);
          d = pathData(subpaths);
        } catch (error) {
          problem((error as Error).message);
        }
      for (const f of ["x", "y", "width", "height"] as const)
        if (n[f] !== undefined) problem(`${f} does not apply to a path: d is absolute`);
    } else if (n.type === "group") {
      box = union(children);
      for (const f of ["x", "y", "width", "height"] as const)
        if (n[f] !== undefined) problem(`${f} does not apply to a group: its children are absolute`);
      if (!n.children?.length) problem("a group needs children");
    } else needs("x", "y", ...(n.type === "text" ? [] : (["width", "height"] as const)));

    const base: SpecBase = { name: n.name ?? defaultName(n), ...box };
    if (n.opacity !== undefined) base.opacity = n.opacity;
    if (n.hidden) base.hidden = true;
    if (n.blur) base.blur = n.blur;
    if (n.background_blur) base.backgroundBlur = n.background_blur;
    if (n.theme_mode) base.tokenMode = n.theme_mode;
    if (n.blend_mode && n.blend_mode !== "normal") base.blendMode = BLEND_MODES[n.blend_mode];
    if (n.grain !== undefined) base.grain = n.grain;
    if (n.outline !== undefined) base.outline = n.outline;
    if (n.styled === false) base.styled = false;
    if (n.shadows?.length) {
      for (const inner of [false, true])
        if (n.shadows.filter((s) => s.inner === inner).length > 1)
          problem(`shadows: only one ${inner ? "inner" : "drop"} shadow`);
      base.shadows = n.shadows.map(
        (s, i): Shadow => ({
          type: s.inner ? "inner" : "drop",
          color: colour(s.color, `shadows[${i}].color`).color,
          offset: [s.x, s.y],
          radius: s.blur,
        }),
      );
    }

    const stroke: Stroke | undefined = n.stroke && {
      paint: paint(n.stroke.color, box, "stroke.color"),
      weight: n.stroke.width,
      align: n.stroke.align ?? "center",
      ...(n.stroke.cap ? { cap: n.stroke.cap } : {}),
      ...(n.stroke.join ? { join: n.stroke.join } : {}),
      ...(n.stroke.dash ? { dash: n.stroke.dash } : {}),
      ...(n.stroke.pressure ? { pressure: n.stroke.pressure } : {}),
    };
    const look = {
      ...(n.fill !== undefined && n.type !== "text" ? { fill: paint(n.fill, box, "fill") } : {}),
      ...(stroke ? { stroke } : {}),
      ...(children.length ? { children } : {}),
    };
    const radius = typeof n.radius === "number" ? Array(4).fill(n.radius) : n.radius;
    const corners = radius ? { radius: radius as [number, number, number, number] } : {};

    let spec: SpecNode;
    if (n.type === "group") spec = { ...base, kind: "group", children };
    else if (n.type === "path") spec = { ...base, kind: "path", paths: [{ d }], ...look };
    else if (n.type === "image") {
      if (!n.src) problem("an image needs src");
      spec = {
        ...base,
        kind: "rect",
        ...look,
        ...corners,
        fill: {
          type: "image",
          path: n.src ? imagePath(n.src) : "",
          scaleMode: ({ cover: "fill", contain: "fit", stretch: "stretch" } as const)[n.fit ?? "cover"],
          box,
        },
      };
    } else if (n.type === "text") {
      if (n.children?.length) problem("a text cannot have children");
      if ((n.text === undefined) === (n.runs === undefined)) problem("a text needs either text or runs");
      else if (n.text === "") problem("text is empty");
      if (n.fill !== undefined && typeof n.fill !== "string") problem("fill: text takes a plain colour");
      if (n.wrap) needs("width");
      const size = n.size ?? 16;
      const runs = (n.runs ?? [{ text: n.text ?? "" }]).map(
        (r: NonNullable<InputNode["runs"]>[number], i): TextRun => {
          const own = r.fill ?? (typeof n.fill === "string" ? n.fill : "#000000");
          const c = colour(own, r.fill ? `runs[${i}].fill` : "fill");
          return {
            text: r.text,
            fontFamily: r.font ?? n.font ?? "Helvetica Neue",
            fontWeight: r.weight ?? n.weight ?? 400,
            italic: r.italic ?? n.italic ?? false,
            fontSize: r.size ?? size,
            color: c.color,
            ...(c.token ? { colorToken: c.token } : {}),
            ...((r.letter_spacing ?? n.letter_spacing)
              ? { letterSpacing: r.letter_spacing ?? n.letter_spacing }
              : {}),
          };
        },
      );
      if (n.wrap && n.height === undefined) {
        // a frame that is too low cuts the text off: leave room
        const line = n.line_height ?? Math.max(...runs.map((r) => r.fontSize)) * 1.25;
        const text = runs.map((r) => r.text).join("");
        const lines = text
          .split("\n")
          .reduce((sum, p) => sum + Math.ceil((p.length * size * 0.6) / Math.max(1, box.width)) + 1, 0);
        base.height = lines * line;
      }
      spec = {
        ...base,
        kind: "text",
        runs,
        align: n.align ?? "left",
        mode: n.wrap ? "area" : "point",
        ...(n.line_height ? { lineHeight: n.line_height } : {}),
      };
    } else spec = { ...base, kind: n.type, ...look, ...(n.type === "rect" ? corners : {}) };

    if (n.rotation) {
      const a = (n.rotation * Math.PI) / 180;
      const [cos, sin] = [Math.cos(a), Math.sin(a)];
      const cx = spec.x + spec.width / 2;
      const cy = spec.y + spec.height / 2;
      spec.transform = [cos, -sin, cx - cos * cx + sin * cy, sin, cos, cy - sin * cx - cos * cy];
    }
    return spec;
  }
}

function defaultName(n: InputNode): string {
  if (n.type === "text") return (n.text ?? n.runs?.map((r) => r.text).join("") ?? "").slice(0, 40) || "Text";
  return { rect: "Rectangle", ellipse: "Ellipse", path: "Path", image: "Image", group: "Group" }[n.type];
}

/** The box around nodes; their rotation is left out. */
export function union(nodes: SpecNode[]): Box {
  if (nodes.length === 0) return { x: 0, y: 0, width: 0, height: 0 };
  const x = Math.min(...nodes.map((n) => n.x));
  const y = Math.min(...nodes.map((n) => n.y));
  return {
    x,
    y,
    width: Math.max(...nodes.map((n) => n.x + n.width)) - x,
    height: Math.max(...nodes.map((n) => n.y + n.height)) - y,
  };
}
