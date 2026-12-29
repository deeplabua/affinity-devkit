// biome-ignore-all lint/suspicious/noExplicitAny: SDK objects are untyped JavaScript
import type { SpecDocument } from "./spec.js";

export interface BuildArgs {
  spec: SpecDocument;
  /** add to this open document instead of creating one */
  documentUuid?: string;
  /** with documentUuid: the spread to add to; default: the current one */
  spreadIndex?: number;
  /** with documentUuid: the layer to add inside, on top of its children (a shape clips them) */
  parentId?: string;
  /** with documentUuid: where the spec's 0,0 goes on the spread; default: the parent's corner */
  at?: [number, number];
  /** with documentUuid: layers to delete once the new ones are in place */
  replace?: string[];
}

export interface BuildResult {
  sessionUuid: string;
  title: string;
  nodes: number;
  /** the top-level layers made, bottom to top */
  created: { id: string; name: string }[];
  /** layers tagged with a colour token */
  bound: { property: "fill" | "stroke"; token: string; ids: string[] }[];
  /** replaced layers deleted */
  deleted: number;
  /** what could not be reproduced, by kind, with counts */
  skipped: Record<string, number>;
  warnings: string[];
  ms: number;
}

/**
 * Runs inside Affinity: builds a SpecDocument. Self-contained — sent as
 * source text (see script-wrapper.ts); it can use only its argument and SDK
 * modules.
 */
export function buildSpecScript(args: BuildArgs): BuildResult {
  const t0 = Date.now();
  const { Document, NewDocumentOptions } = require("/document.js") as any;
  const { UnitType } = require("/units.js") as any;
  const { AddChildNodesCommandBuilder, DocumentCommand, SpatialAnchor } = require("/commands.js") as any;
  const { Selection } = require("/selections.js") as any;
  const { InsertionMode } = require("affinity:commands") as any;
  const {
    ShapeNodeDefinition,
    PolyCurveNodeDefinition,
    ArtTextNodeDefinition,
    FrameTextNodeDefinition,
    ContainerNodeDefinition,
    GaussianBlurFilterParameters,
    GaussianBlurFilterRasterNodeDefinition,
    DiffuseFilterParameters,
    DiffuseFilterRasterNodeDefinition,
  } = require("/nodes.js") as any;
  const { NodeMoveType, NodeChildType } = require("affinity:dom") as any;
  const { ShapeRectangle, ShapeEllipse } = require("/shapes.js") as any;
  const { Rectangle, CurveBuilder, PolyCurve, Transform } = require("/geometry.js") as any;
  const { ShapeCornerType } = require("affinity:geometry") as any;
  const { FillDescriptor, GradientFill, GradientFillType, BitmapFill } = require("/fills.js") as any;
  const { Bitmap } = require("/rasterobject.js") as any;
  const { RasterExtendType, RasterFormat, RasterResamplerType } = require("affinity:raster") as any;
  const { Colour, Gradient } = require("/colours.js") as any;
  const { LineStyle, LineStyleDescriptor } = require("/linestyle.js") as any;
  const { LineCap, LineJoin, LineType, StrokeAlignment } = require("affinity:linestyles") as any;
  const { StoryBuilder } = require("/storybuilder.js") as any;
  const { Font, FontWeight, FontWidth } = require("/fonts.js") as any;
  const { ParagraphAlignXType, ParagraphLeadingType } = require("affinity:story") as any;
  const { BlendMode } = require("affinity:common") as any;

  const spec = args.spec;
  const skipped: Record<string, number> = {};
  const warnings: string[] = [];
  const skip = (what: string) => {
    skipped[what] = (skipped[what] ?? 0) + 1;
  };
  let count = 0;

  let doc: any;
  if (args.documentUuid) {
    doc = [...Document.all].find((d: any) => d.sessionUuid === args.documentUuid);
    if (!doc) throw new Error(`No open document with sessionUuid ${args.documentUuid}`);
  } else {
    const opts = NewDocumentOptions.createDefault();
    opts.units = UnitType.Pixel;
    opts.dpi = 72;
    opts.width = Math.max(1, Math.ceil(spec.width));
    opts.height = Math.max(1, Math.ceil(spec.height));
    opts.createArtboard = false;
    opts.isTransparentBackground = !spec.background;
    doc = Document.create(opts);
  }

  const find = (node: any, id: string): any => {
    if (String(node.nodeId) === id) return node;
    for (const child of node.children ?? []) {
      const found = find(child, id);
      if (found) return found;
    }
    return null;
  };
  // everything is checked before the document changes
  const spreads: any[] = [...doc.spreads];
  const locate = (id: string): [any, any] => {
    for (const s of spreads) {
      const node = find(s, id);
      if (node) return [node, s];
    }
    throw new Error(`No node with id ${id} in "${doc.title}"`);
  };
  const back = doc.currentSpread ?? spreads[0];
  let spread = back;
  if (args.spreadIndex !== undefined) {
    spread = spreads[args.spreadIndex];
    if (!spread)
      throw new Error(`No spread ${args.spreadIndex}; "${doc.title}" has ${spreads.length} (0-based)`);
  }
  let root: any = spread;
  if (args.parentId) {
    [root, spread] = locate(args.parentId);
    if (args.spreadIndex !== undefined && !spread.isSameNode(spreads[args.spreadIndex]))
      throw new Error(`Node ${args.parentId} is not on spread ${args.spreadIndex}`);
  }
  const old = (args.replace ?? []).map((id) => locate(id)[0]);
  for (const node of old) {
    if (spreads.some((s) => s.isSameNode(node))) throw new Error("A spread cannot be replaced");
    for (let n = root; n; n = n.parent)
      if (n.isSameNode(node)) throw new Error("A layer to replace contains the parent of the new layers");
  }
  // a command on a selection works only on the current spread
  const visit = !spread.isSameNode(back);
  if (visit) doc.executeCommand(DocumentCommand.createSetCurrentSpread(spread));

  const none = FillDescriptor.createNone();
  const bitmaps = new Map<string, any>();
  // a fill with a grey bitmap comes out blank: copy whatever is not RGB into an RGB one
  const inColour = (bitmap: any) => {
    const formats = [RasterFormat.RGBA8, RasterFormat.RGBA16, RasterFormat.RGBAUF];
    if (formats.some((f) => f?.value === bitmap.format?.value)) return bitmap;
    const copy = Bitmap.create(bitmap.width, bitmap.height, RasterFormat.RGBA8);
    bitmap.copyTo(copy, new Rectangle(0, 0, bitmap.width, bitmap.height), 0, 0);
    return copy;
  };
  const colour = (c: number[]) =>
    Colour.createRGBA8({
      r: Math.round((c[0] ?? 0) * 255),
      g: Math.round((c[1] ?? 0) * 255),
      b: Math.round((c[2] ?? 0) * 255),
      alpha: Math.round((c[3] ?? 1) * 255),
    });
  const fillOf = (paint: any): any => {
    if (!paint) return none;
    if (paint.type === "solid") return FillDescriptor.createSolid(colour(paint.color), BlendMode.Normal);
    if (paint.type === "linear" || paint.type === "radial") {
      const stops = paint.stops.map((st: any) => ({ colour: colour(st.color), position: st.position }));
      if (stops.length === 0) return none;
      const gradient = GradientFill.create(
        Gradient.create(stops),
        paint.type === "linear" ? GradientFillType.Linear : GradientFillType.Elliptical,
      );
      // the unit gradient runs from (0,0) to (1,0); map it onto the spec's handles
      const [x0, y0] = paint.from;
      const [x1, y1] = paint.to;
      const [ex, ey] = paint.type === "radial" && paint.edge ? paint.edge : [x0 - (y1 - y0), y0 + (x1 - x0)];
      const t = Transform.createIdentity();
      const d = t.data;
      d[0] = x1 - x0;
      d[1] = ex - x0;
      d[2] = x0;
      d[3] = y1 - y0;
      d[4] = ey - y0;
      d[5] = y0;
      return FillDescriptor.create(gradient, false, t, BlendMode.Normal, false);
    }
    if (paint.type === "image") {
      if (!paint.path) {
        skip("image not downloaded");
        return none;
      }
      let bmp = bitmaps.get(paint.path);
      if (!bmp) {
        bmp = inColour(Bitmap.loadFromFile(paint.path));
        bitmaps.set(paint.path, bmp);
      }
      const { x, y, width: w, height: h } = paint.box;
      const turn = paint.upright;
      const [bw, bh] = turn?.[0] === 0 ? [bmp.height, bmp.width] : [bmp.width, bmp.height];
      // image space (0–1) → page: a·u + b·v + c, d·u + e·v + f
      let m: number[];
      if (paint.scaleMode === "stretch") {
        const [[a, b, c], [d, e, f]] = paint.crop ?? [
          [1, 0, 0],
          [0, 1, 0],
        ];
        // crop maps box → image; invert it
        const det = a * e - b * d || 1;
        const ia = e / det;
        const ib = -b / det;
        const id = -d / det;
        const ie = a / det;
        const ic = -(ia * c + ib * f);
        const iff = -(id * c + ie * f);
        m = [w * ia, w * ib, x + w * ic, h * id, h * ie, y + h * iff];
      } else {
        if (paint.scaleMode === "tile") skip("tiled image (drawn as fill)");
        const fit = paint.scaleMode === "fit";
        const s = (fit ? Math.min : Math.max)(w / bw, h / bh);
        const iw = bw * s;
        const ih = bh * s;
        m = [iw, 0, x + (w - iw) / 2, 0, ih, y + (h - ih) / 2];
      }
      if (turn) {
        const [a, b, c, d, e, f] = m as [number, number, number, number, number, number];
        const [p, q, r, u, v, z] = turn;
        m = [
          a * p + b * u,
          a * q + b * v,
          a * r + b * z + c,
          d * p + e * u,
          d * q + e * v,
          d * r + e * z + f,
        ];
      }
      // a bitmap fill covers −1…1 in fill space: u = (p + 1) / 2
      const t = Transform.createIdentity();
      const td = t.data;
      td[0] = (m[0] as number) / 2;
      td[1] = (m[1] as number) / 2;
      td[2] = (m[2] as number) + ((m[0] as number) + (m[1] as number)) / 2;
      td[3] = (m[3] as number) / 2;
      td[4] = (m[4] as number) / 2;
      td[5] = (m[5] as number) + ((m[3] as number) + (m[4] as number)) / 2;
      const fill = BitmapFill.create(bmp, RasterExtendType.Zero, RasterResamplerType.Bicubic, false);
      return FillDescriptor.create(fill, false, t, BlendMode.Normal, false);
    }
    skip(`${paint.type} fill`);
    return none;
  };
  const caps: Record<string, any> = { butt: LineCap.Butt, round: LineCap.Round, square: LineCap.Square };
  const joins: Record<string, any> = { miter: LineJoin.Miter, round: LineJoin.Round, bevel: LineJoin.Bevel };
  const aligns: Record<string, any> = {
    center: StrokeAlignment.Centre,
    inside: StrokeAlignment.Inside,
    outside: StrokeAlignment.Outside,
  };
  const strokeOf = (stroke: any): [any, any] => {
    if (!stroke || !(stroke.weight > 0)) return [none, LineStyleDescriptor.createDefault(0)];
    const dashed = Array.isArray(stroke.dash) && stroke.dash.length > 0;
    const style = LineStyle.create({
      cap: caps[stroke.cap ?? "butt"],
      join: joins[stroke.join ?? "miter"],
      type: dashed ? LineType.Dash : LineType.Solid,
      ...(dashed
        ? {
            dashPattern: (stroke.dash.length % 2 ? [...stroke.dash, ...stroke.dash] : stroke.dash).map(
              (v: number) => v / stroke.weight,
            ),
            balancedDashes: false,
          }
        : {}),
      weight: stroke.weight,
      miterLimit: 4,
    });
    return [
      fillOf(stroke.paint),
      LineStyleDescriptor.create(style, {
        strokeAlignment: aligns[stroke.align],
        ...(stroke.pressure?.length ? { pressure: pressureCurve(stroke.pressure) } : {}),
      }),
    ];
  };
  // thickness along the line: a curve over 0–1 with flat steps between the values
  const pressureCurve = (given: number[]) => {
    const values = given.length > 1 ? given : [given[0] as number, given[0] as number];
    const n = values.length - 1;
    const b = CurveBuilder.create();
    b.beginXY(0, values[0]);
    for (let i = 1; i <= n; i++)
      b.addBezierXY((i - 0.6) / n, values[i - 1], (i - 0.4) / n, values[i], i / n, values[i]);
    return b.createCurve();
  };

  // a brush line passes smoothly through its points (Catmull-Rom)
  const brushDef = (l: any) => {
    const p = l.points;
    const last = p.length / 2 - 1;
    const X = (i: number) => p[2 * Math.max(0, Math.min(last, i))];
    const Y = (i: number) => p[2 * Math.max(0, Math.min(last, i)) + 1];
    const b = CurveBuilder.create();
    b.beginXY(X(0), Y(0));
    for (let i = 0; i < last; i++)
      b.addBezierXY(
        X(i) + (X(i + 1) - X(i - 1)) / 6,
        Y(i) + (Y(i + 1) - Y(i - 1)) / 6,
        X(i + 1) - (X(i + 2) - X(i)) / 6,
        Y(i + 1) - (Y(i + 2) - Y(i)) / 6,
        X(i + 1),
        Y(i + 1),
      );
    const poly = PolyCurve.create();
    poly.addCurve(b.createCurve());
    const [lineFill, lineStyle] = strokeOf({
      paint: { type: "solid", color: l.color },
      weight: l.weight,
      align: "center",
      pressure: l.pressure,
    });
    return PolyCurveNodeDefinition.create(poly, none, lineFill, lineStyle, none);
  };

  // SVG path data (M L H V C S Q T Z; absolute or relative) → PolyCurve
  const polyFromPaths = (paths: { d: string }[]) => {
    const poly = PolyCurve.create();
    for (const { d } of paths) {
      const tokens = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/g) ?? [];
      let i = 0;
      let cmd = "";
      let x = 0;
      let y = 0;
      let sx = 0;
      let sy = 0;
      let lastC: [number, number] | null = null;
      let lastQ: [number, number] | null = null;
      let cb: any = null;
      const num = () => Number(tokens[i++]);
      const flush = () => {
        if (cb) poly.addCurve(cb.createCurve());
        cb = null;
      };
      while (i < tokens.length) {
        const tk = tokens[i] as string;
        if (/[a-zA-Z]/.test(tk)) {
          cmd = tk;
          i++;
        }
        const rel = cmd === cmd.toLowerCase();
        const C = cmd.toUpperCase();
        const ox = rel ? x : 0;
        const oy = rel ? y : 0;
        if (C === "M") {
          flush();
          x = ox + num();
          y = oy + num();
          sx = x;
          sy = y;
          cb = CurveBuilder.create();
          cb.beginXY(x, y);
          cmd = rel ? "l" : "L";
          lastC = lastQ = null;
        } else if (C === "L" || C === "H" || C === "V") {
          if (C === "L") {
            x = ox + num();
            y = oy + num();
          } else if (C === "H") x = (rel ? x : 0) + num();
          else y = (rel ? y : 0) + num();
          cb.lineToXY(x, y);
          lastC = lastQ = null;
        } else if (C === "C" || C === "S") {
          let c1x: number;
          let c1y: number;
          if (C === "C") {
            c1x = ox + num();
            c1y = oy + num();
          } else {
            c1x = lastC ? 2 * x - lastC[0] : x;
            c1y = lastC ? 2 * y - lastC[1] : y;
          }
          const c2x = ox + num();
          const c2y = oy + num();
          x = ox + num();
          y = oy + num();
          cb.addBezierXY(c1x, c1y, c2x, c2y, x, y);
          lastC = [c2x, c2y];
          lastQ = null;
        } else if (C === "Q" || C === "T") {
          let qx: number;
          let qy: number;
          if (C === "Q") {
            qx = ox + num();
            qy = oy + num();
          } else {
            qx = lastQ ? 2 * x - lastQ[0] : x;
            qy = lastQ ? 2 * y - lastQ[1] : y;
          }
          const nx = ox + num();
          const ny = oy + num();
          cb.addBezierXY(
            x + (2 / 3) * (qx - x),
            y + (2 / 3) * (qy - y),
            nx + (2 / 3) * (qx - nx),
            ny + (2 / 3) * (qy - ny),
            nx,
            ny,
          );
          x = nx;
          y = ny;
          lastQ = [qx, qy];
          lastC = null;
        } else if (C === "Z") {
          cb?.close();
          flush();
          x = sx;
          y = sy;
          lastC = lastQ = null;
          // a drawing command right after Z starts at the subpath start
          if (i < tokens.length && !/[a-zA-Z]/.test(tokens[i] as string)) {
            cb = CurveBuilder.create();
            cb.beginXY(x, y);
          }
        } else {
          throw new Error(`Unsupported path command ${cmd}`);
        }
      }
      flush();
    }
    return poly;
  };

  const weights: [number, any][] = [
    [150, FontWeight.Thin],
    [250, FontWeight.ExtraLight],
    [350, FontWeight.Light],
    [450, FontWeight.Normal],
    [550, FontWeight.Medium],
    [650, FontWeight.SemiBold],
    [750, FontWeight.Bold],
    [850, FontWeight.ExtraBold],
  ];
  const weightOf = (w: number) => (weights.find(([limit]) => w < limit) ?? [0, FontWeight.Black])[1];
  // Font.create accepts any name and falls back silently: match the family
  // against the fonts Affinity has, by name without spaces and dashes
  const squash = (name: string) => name.toLowerCase().replace(/[\s_-]+/g, "");
  let families: Map<string, string> | null = null;
  const resolved = new Map<string, string>();
  const familyOf = (family: string): string => {
    const hit = resolved.get(family);
    if (hit !== undefined) return hit;
    if (!families) {
      families = new Map();
      for (const f of Font.all) {
        const name = String(f.familyName);
        if (!families.has(squash(name))) families.set(squash(name), name);
      }
    }
    const key = squash(family);
    let name = families.get(key) ?? families.get(`${key}nerdfont`) ?? families.get(`${key}nerdfontpropo`);
    if (!name) {
      warnings.push(`font not installed: ${family}`);
      name = family;
    }
    resolved.set(family, name);
    return name;
  };

  // ascent and automatic line height, per em — for placing the first baseline
  const metrics = (family: string): [number, number] => {
    const f = family.toLowerCase();
    if (f.startsWith("sf pro") || f.startsWith("sf compact")) return [0.952, 1.193];
    if (f.startsWith("inter")) return [0.969, 1.21];
    if (f.startsWith("sf mono")) return [0.952, 1.193];
    return [0.93, 1.2];
  };

  const textDef = (n: any) => {
    const sb = StoryBuilder.create();
    if (n.mode === "area") sb.setToFrameTextDefaultStyle(doc.dpi, doc.rasterFormat);
    else sb.setToArtisticTextDefaultStyle(doc.dpi, doc.rasterFormat);
    const pa = sb.paragraphAtts;
    pa.alignXType =
      {
        left: ParagraphAlignXType.Left,
        center: ParagraphAlignXType.Centre,
        right: ParagraphAlignXType.Right,
      }[n.align as string] ?? ParagraphAlignXType.JustifyLeft;
    const first = n.runs[0];
    const [ascent, autoLh] = metrics(first?.fontFamily ?? "");
    const lineHeight = n.lineHeight ?? (first ? first.fontSize * autoLh : undefined);
    if (lineHeight) {
      pa.leadingType = ParagraphLeadingType.ExactlyAbsolute;
      pa.absoluteLeading = lineHeight;
    }
    sb.setParagraphAtts(pa);
    for (const run of n.runs) {
      const ga = sb.glyphAtts;
      try {
        ga.font = Font.create(
          familyOf(run.fontFamily),
          weightOf(run.fontWeight),
          !!run.italic,
          FontWidth.Normal,
        );
      } catch {
        skip(`font ${run.fontFamily} ${run.fontWeight}`);
      }
      ga.height = run.fontSize;
      if (run.color) ga.brushFill = fillOf({ type: "solid", color: run.color });
      if (run.letterSpacing) ga.characterSpacing = run.letterSpacing / run.fontSize;
      sb.setGlyphAtts(ga);
      const parts = String(run.text).split("\n");
      parts.forEach((part: string, k: number) => {
        if (k > 0) sb.addParagraphBreak();
        if (part) sb.addText(part);
      });
    }
    if (n.mode === "area") {
      return FrameTextNodeDefinition.createFromStoryBuilder(new Rectangle(n.x, n.y, n.width, n.height), sb);
    }
    const size = first?.fontSize ?? 12;
    const lh = n.lineHeight ?? size * autoLh;
    const baseline = n.baseline ?? n.y + (lh - size * autoLh) / 2 + size * ascent;
    const ax = n.align === "center" ? n.x + n.width / 2 : n.align === "right" ? n.x + n.width : n.x;
    return ArtTextNodeDefinition.createFromStoryBuilder({ x: ax, y: baseline }, sb);
  };

  const shapeDef = (n: any) => {
    const rect = new Rectangle(n.x, n.y, Math.max(n.width, 0.01), Math.max(n.height, 0.01));
    let shape: any;
    if (n.kind === "ellipse") shape = ShapeEllipse.create();
    else {
      shape = ShapeRectangle.create();
      const r = n.radius ?? [0, 0, 0, 0];
      if (r.some((v: number) => v > 0)) {
        shape.setAbsoluteSizes(true, rect.width, rect.height);
        shape.useSingleRadius = r.every((v: number) => v === r[0]);
        const corners = [shape.topLeft, shape.topRight, shape.bottomRight, shape.bottomLeft];
        corners.forEach((corner: any, k: number) => {
          corner.cornerType = ShapeCornerType.Round;
          corner.setRadius(r[k], rect.width, rect.height);
        });
      }
    }
    const [lineFill, lineStyle] = strokeOf(n.stroke);
    return ShapeNodeDefinition.create(shape, rect, fillOf(n.fill), lineFill, lineStyle, none);
  };

  const pathDef = (n: any) => {
    const [lineFill, lineStyle] = strokeOf(n.stroke);
    return PolyCurveNodeDefinition.create(polyFromPaths(n.paths), fillOf(n.fill), lineFill, lineStyle, none);
  };

  const defOf = (n: any) => {
    let def: any;
    if (n.kind === "rect" || n.kind === "ellipse") def = shapeDef(n);
    else if (n.kind === "path") def = pathDef(n);
    else if (n.kind === "text") def = textDef(n);
    else def = ContainerNodeDefinition.create(n.name);
    def.userDescription = n.name;
    return def;
  };

  // adds nodes on top of the target's children and returns them; leaves the selection alone
  const insertInto = (target: any, defs: any[], slot: any = NodeChildType.Main): any[] => {
    const b = AddChildNodesCommandBuilder.create();
    b.setInsertionTarget(target);
    b.setInsertionMode(InsertionMode.Inside_AtBack);
    for (const d of defs) b.addNode(d);
    const command = b.createCommand(false, slot);
    doc.executeCommand(command);
    // newNodes comes in no promised order (last first, as seen); ids grow as nodes are made
    return [...command.newNodes].sort((a: any, b: any) => (a.nodeId < b.nodeId ? -1 : 1));
  };

  // colour tokens of a spec node: tagged on the created layer (token-scripts.ts)
  const tokensOf = (n: any): [string, string][] => {
    const out: [string, string][] = [];
    if (n.kind === "text") {
      const names = new Set((n.runs ?? []).map((r: any) => r.colorToken ?? ""));
      const [only] = [...names];
      if (names.size === 1 && only) out.push(["token.fill", only as string]);
    } else if (n.fill?.type === "solid" && n.fill.token) out.push(["token.fill", n.fill.token]);
    if (n.stroke?.paint?.type === "solid" && n.stroke.paint.token)
      out.push(["token.stroke", n.stroke.paint.token]);
    if (n.tokenMode) out.push(["token.mode", n.tokenMode]);
    return out;
  };
  const needsNode = (n: any) =>
    !!(
      n.hidden ||
      n.opacity !== undefined ||
      n.shadows?.length ||
      n.blur ||
      n.transform ||
      n.blendMode ||
      n.grain ||
      tokensOf(n).length
    );
  const binds = new Map<string, any[]>();

  // properties set on the created node: opacity, visibility, shadows, token tags
  const finish = (node: any, n: any) => {
    for (const [key, name] of tokensOf(n)) {
      const k = `${key}\n${name}`;
      if (!binds.has(k)) binds.set(k, []);
      (binds.get(k) as any[]).push(node);
    }
    const needs =
      n.hidden || (n.opacity !== undefined && n.opacity < 1) || n.shadows?.length || n.blur || n.transform;
    try {
      if (n.grain) {
        const params = DiffuseFilterParameters.create();
        params.intensity = n.grain;
        insertInto(node, [DiffuseFilterRasterNodeDefinition.create(params)], NodeChildType.Enclosure);
      }
      if (n.blendMode) {
        // node.blendMode has no setter: assigning it does nothing, silently
        if (!(n.blendMode in BlendMode)) throw new Error(`unknown blend mode ${n.blendMode}`);
        doc.setBlendMode(BlendMode[n.blendMode], false, node);
      }
    } catch (error: any) {
      warnings.push(`${n.name}: ${error?.message ?? error}`);
    }
    if (!needs) return;
    const sel = Selection.create(doc, node);
    try {
      if (n.opacity !== undefined && n.opacity < 1)
        doc.executeCommand(DocumentCommand.createSetOpacity(sel, n.opacity));
      if (n.hidden) doc.executeCommand(DocumentCommand.createSetVisibility(sel, false));
      if (n.blur) {
        // Figma's blur radius is about twice Affinity's Gaussian radius
        doc.executeCommand(DocumentCommand.createSetGaussianBlurLayerEffectEnabled(sel, true));
        doc.executeCommand(DocumentCommand.createSetGaussianBlurLayerEffectRadius(sel, n.blur / 2, true));
      }
      if (n.transform) {
        const t = Transform.createIdentity();
        n.transform.forEach((v: number, k: number) => {
          t.data[k] = v;
        });
        doc.executeCommand(DocumentCommand.createTransform(sel, t));
      }
      const outer = (n.shadows ?? []).filter((s: any) => s.type === "drop");
      const inner = (n.shadows ?? []).filter((s: any) => s.type === "inner");
      if (outer.length > 1) skip("extra drop shadows (first used)");
      if (inner.length > 1) skip("extra inner shadows (first used)");
      for (const [s, kind] of [
        [outer[0], "Outer"],
        [inner[0], "Inner"],
      ] as [any, string][]) {
        if (!s) continue;
        const make = (name: string, ...rest: any[]) =>
          doc.executeCommand(
            (DocumentCommand as any)[`createSet${kind}ShadowLayerEffect${name}`](sel, ...rest),
          );
        make("Enabled", true, 0);
        make("Colour", colour([s.color[0], s.color[1], s.color[2], 1]), 0, true);
        make("Opacity", s.color[3] ?? 1, 0, true);
        make("Radius", s.radius, 0, true);
        const [ox, oy] = s.offset;
        make("OffsetAngle", Math.hypot(ox, oy), Math.atan2(oy, ox), 0, true);
        if (s.spread) skip("shadow spread");
      }
    } catch (error: any) {
      warnings.push(`${n.name}: ${error?.message ?? error}`);
    }
  };

  // Figma background blur: a live Gaussian blur filter under the node, masked by an opaque
  // copy of the node's outline in the filter's mask slot, so only what lies behind is blurred
  const backdrop = (parent: any, n: any, made?: any[]) => {
    const added = (def: any) => insertInto(parent, [def])[0];
    try {
      const params = GaussianBlurFilterParameters.create();
      params.radius = n.backgroundBlur / 2;
      const filterDef = GaussianBlurFilterRasterNodeDefinition.create(params);
      // without it the mask limits colour only: inside a group the edges of all content fade
      filterDef.preserveAlpha = true;
      filterDef.userDescription = `${n.name} · background blur`;
      const filter = added(filterDef);
      const opaque = { type: "solid", color: [1, 1, 1, 1] };
      const outline =
        n.kind === "rect" || n.kind === "ellipse"
          ? shapeDef({ ...n, fill: opaque, stroke: undefined })
          : n.kind === "path"
            ? pathDef({ ...n, fill: opaque, stroke: undefined })
            : shapeDef({ ...n, kind: "rect", fill: opaque, stroke: undefined, radius: undefined });
      made?.push(filter);
      const mask = added(outline);
      if (n.transform) finish(mask, { name: n.name, transform: n.transform });
      doc.executeCommand(
        DocumentCommand.createMoveNodes(
          Selection.create(doc, mask),
          filter,
          NodeMoveType.Inside,
          NodeChildType.Enclosure,
        ),
      );
      if (n.hidden)
        doc.executeCommand(DocumentCommand.createSetVisibility(Selection.create(doc, filter), false));
    } catch (error: any) {
      warnings.push(`${n.name} background blur: ${error?.message ?? error}`);
    }
  };

  // returns the layers made for the top level of `nodes`, bottom to top
  const add = (parent: any, nodes: any[]): any[] => {
    const all: any[] = [];
    let pending: any[] = [];
    let pendingDefs: any[] = [];
    const flush = () => {
      if (pending.length === 0) return;
      const specs = pending;
      const defs = pendingDefs;
      pending = [];
      pendingDefs = [];
      let created: any[];
      try {
        created = insertInto(parent, defs);
      } catch {
        // one bad node fails the whole batch: add them one by one
        for (const [k, p] of specs.entries()) {
          try {
            const [node] = insertInto(parent, [defs[k]]);
            all.push(node);
            finish(node, p);
          } catch (error: any) {
            count--;
            warnings.push(`${p.name} (${p.kind}): ${error?.message ?? error}`);
          }
        }
        return;
      }
      all.push(...created);
      if (created.length === specs.length) for (const [k, p] of specs.entries()) finish(created[k], p);
      else if (specs.some(needsNode))
        warnings.push(`created ${created.length} nodes for ${specs.length} specs; effects skipped`);
    };
    for (const n of nodes) {
      let def: any;
      try {
        def = defOf(n);
      } catch (error: any) {
        warnings.push(`${n.name}: ${error?.message ?? error}`);
        continue;
      }
      count++;
      if (n.backgroundBlur) {
        flush();
        backdrop(parent, n, all);
      }
      if (!(n.children?.length > 0) && n.kind !== "strokes") {
        pending.push(n);
        pendingDefs.push(def);
        continue;
      }
      flush();
      let created: any;
      try {
        [created] = insertInto(parent, [def]);
      } catch (error: any) {
        count--;
        warnings.push(
          `${n.name} (${n.kind}, ${(n.children ?? n.strokes).length} children skipped): ${error?.message ?? error}`,
        );
        continue;
      }
      all.push(created);
      if (n.kind === "strokes") {
        try {
          insertInto(created, n.strokes.map(brushDef));
          count += n.strokes.length;
        } catch (error: any) {
          warnings.push(`${n.name}: ${error?.message ?? error}`);
        }
      } else add(created, n.children);
      finish(created, n);
    }
    flush();
    return all;
  };

  const top: any[] = [];
  if (spec.background) {
    top.push(
      ...add(root, [
        {
          kind: "rect",
          name: "Background",
          x: 0,
          y: 0,
          width: spec.width,
          height: spec.height,
          fill: { type: "solid", color: spec.background },
        },
      ]),
    );
  }
  top.push(...add(root, spec.children));

  // the spec's 0,0 → its place on the spread
  if (args.documentUuid && top.length > 0) {
    const corner = args.parentId ? root.spreadBaseBox : { x: 0, y: 0 };
    const [x, y] = args.at ?? [corner.x, corner.y];
    if (x || y) {
      const t = Transform.createIdentity();
      t.data[2] = x;
      t.data[5] = y;
      doc.executeCommand(DocumentCommand.createTransform(Selection.create(doc, top), t));
    }
  }

  // token tags: one command per token and property
  const bound: BuildResult["bound"] = [];
  for (const [k, nodes] of binds) {
    const [key, name] = k.split("\n") as [string, string];
    if (key !== "token.mode")
      bound.push({
        property: key === "token.fill" ? "fill" : "stroke",
        token: name,
        ids: nodes.map((node) => String(node.nodeId)),
      });
    try {
      doc.executeCommand(DocumentCommand.createSetTagValueForKey(Selection.create(doc, nodes), key, name));
    } catch (error: any) {
      warnings.push(`tag ${key}=${name}: ${error?.message ?? error}`);
    }
  }
  if (spec.tokens?.length) {
    try {
      // the table token-scripts.ts reads, on a page of its own and with the same
      // layout: a row per token, a column per mode, labels tagged token.label
      const modes: string[] = spec.tokenModes?.length
        ? [...spec.tokenModes]
        : [...new Set(spec.tokens.flatMap((t: any) => Object.keys(t.values)))];
      const mode = spec.tokenMode && modes.includes(spec.tokenMode) ? spec.tokenMode : (modes[0] ?? "");
      const pages = [...doc.spreads];
      doc.addPages(pages[pages.length - 1].lastPageIndex, true, 1);
      const page = [...doc.spreads][pages.length];
      const b = AddChildNodesCommandBuilder.create();
      b.setInsertionTarget(page);
      b.setInsertionMode(InsertionMode.Inside_AtBack);
      b.addNode(ContainerNodeDefinition.create("Tokens"));
      doc.executeCommand(b.createCommand(true));
      const group = [...doc.selection.nodes][0];
      const margin = 40;
      const w = 88;
      const h = 40;
      const gap = 8;
      const x0 = margin + 180;
      const y0 = 128;
      const label = (
        text: string,
        x: number,
        baseline: number,
        size: number,
        grey: number,
        align = "left",
        weight = 400,
      ) =>
        textDef({
          kind: "text",
          name: text,
          x,
          y: baseline - size,
          width: 0,
          height: size,
          align,
          mode: "point",
          baseline,
          runs: [
            {
              text,
              fontFamily: "Helvetica Neue",
              fontWeight: weight,
              fontSize: size,
              color: [grey, grey, grey, 1],
            },
          ],
        });
      const defs: any[] = [];
      const labels: number[] = [];
      const addLabel = (d: any) => {
        labels.push(defs.length);
        defs.push(d);
      };
      addLabel(label("Colour tokens", margin, margin + 20, 22, 0.1, "left", 700));
      addLabel(
        label(
          "Change colours and the theme: Scripts panel ▸ Colour Tokens, or ask Claude.",
          margin,
          margin + 46,
          12,
          0.45,
        ),
      );
      addLabel(label(`Theme: ${mode}`, margin, margin + 66, 12, 0.45));
      const tags: [number, string, string][] = [];
      modes.forEach((m, c) => {
        addLabel(label(m, x0 + c * (w + gap), y0 - 10, 12, 0.45));
      });
      spec.tokens.forEach((t: any, r: number) => {
        const y = y0 + r * (h + gap);
        addLabel(label(t.name, x0 - 12, y + h / 2 + 4, 12, 0.3, "right"));
        modes.forEach((m, c) => {
          const color = t.values[m];
          if (!color) return;
          const def = ShapeNodeDefinition.create(
            ShapeRectangle.create(),
            new Rectangle(x0 + c * (w + gap), y, w, h),
            FillDescriptor.createSolid(colour(color), BlendMode.Normal),
            none,
            LineStyleDescriptor.createDefault(0),
            none,
          );
          def.userDescription = modes.length > 1 ? `${t.name} · ${m}` : t.name;
          tags.push([defs.length, t.name, m]);
          defs.push(def);
        });
      });
      const sb = AddChildNodesCommandBuilder.create();
      sb.setInsertionTarget(group);
      sb.setInsertionMode(InsertionMode.Inside_AtBack);
      for (const d of defs) sb.addNode(d);
      doc.executeCommand(sb.createCommand(true));
      const made = [...doc.selection.nodes];
      // a command on a selection works only on the current spread
      doc.executeCommand(DocumentCommand.createSetCurrentSpread(page));
      const tag = (nodes: any[], key: string, value: string) =>
        nodes.length &&
        doc.executeCommand(DocumentCommand.createSetTagValueForKey(Selection.create(doc, nodes), key, value));
      const byName = new Map<string, any[]>();
      const byMode = new Map<string, any[]>();
      for (const [k, name, m] of tags) {
        const node = made[k];
        if (!node) continue;
        if (!byName.has(name)) byName.set(name, []);
        (byName.get(name) as any[]).push(node);
        if (!byMode.has(m)) byMode.set(m, []);
        (byMode.get(m) as any[]).push(node);
      }
      for (const [name, nodes] of byName) tag(nodes, "token.name", name);
      for (const [m, nodes] of byMode) tag(nodes, "token.mode", m);
      tag(labels.map((k) => made[k]).filter(Boolean), "token.label", "1");
      tag([group], "token.modes", JSON.stringify(modes));
      tag([group], "token.mode", mode);
      tag([group], "token.page", "1");
      doc.executeCommand(
        DocumentCommand.createSetSpreadSizeWithAnchor(
          page,
          Math.max(480, x0 + modes.length * (w + gap) - gap + margin),
          y0 + spec.tokens.length * (h + gap) - gap + margin,
          SpatialAnchor.TopLeft,
        ),
      );
      // a light page, so that white swatches show
      const bg = AddChildNodesCommandBuilder.create();
      bg.setInsertionTarget(group);
      // Inside_AtFront: first among the children, so under everything
      bg.setInsertionMode(InsertionMode.Inside_AtFront);
      bg.addNode(
        ShapeNodeDefinition.create(
          ShapeRectangle.create(),
          new Rectangle(0, 0, page.spreadBaseBox.width, page.spreadBaseBox.height),
          FillDescriptor.createSolid(colour([0.95, 0.95, 0.95, 1]), BlendMode.Normal),
          none,
          LineStyleDescriptor.createDefault(0),
          none,
        ),
      );
      doc.executeCommand(bg.createCommand(true));
      tag([...doc.selection.nodes], "token.label", "1");
    } catch (error: any) {
      warnings.push(`tokens: ${error?.message ?? error}`);
    }
    try {
      doc.executeCommand(DocumentCommand.createSetCurrentSpread(spread));
    } catch {}
  }
  let deleted = 0;
  for (const node of top.length > 0 ? old : []) {
    try {
      node.delete();
      deleted++;
    } catch (error: any) {
      warnings.push(`not deleted: ${error?.message ?? error}`);
    }
  }
  if (old.length > 0 && top.length === 0) warnings.push("nothing was built, so nothing was replaced");
  if (visit) doc.executeCommand(DocumentCommand.createSetCurrentSpread(back));

  if (!args.documentUuid) doc.selection = null;

  return {
    sessionUuid: doc.sessionUuid,
    title: doc.title,
    nodes: count,
    created: top.map((node) => ({ id: String(node.nodeId), name: String(node.description ?? "") })),
    bound,
    deleted,
    skipped,
    warnings: warnings.slice(0, 50),
    ms: Date.now() - t0,
  };
}
