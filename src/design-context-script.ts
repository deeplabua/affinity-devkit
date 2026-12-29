/**
 * get_design_context: a node and what is in it, described for writing code — geometry,
 * spacing, fills, strokes, corner radii, effects, text runs and token bindings, plus a
 * short CSS hint per node. Runs inside Affinity (see script-wrapper.ts): it may use only
 * its argument and require(). It only reads the document.
 * SDK reference: https://sdk.affinity.studio/latest/js/
 */

// biome-ignore lint/suspicious/noExplicitAny: SDK objects are untyped JavaScript
type Sdk = any;

export interface DesignContextArgs {
  documentUuid?: string;
  /** node id from get_metadata; the current spread when absent */
  nodeId?: string;
  /** zero-based spread index when no nodeId; the current spread when absent */
  spreadIndex?: number;
  maxDepth: number;
  maxNodes: number;
}

/** "#rrggbb" or "#rrggbbaa" */
export type Hex = string;

export type DesignPaint =
  | { type: "solid"; color: Hex; token?: string }
  | {
      type: "linear" | "radial" | "conical" | "gradient";
      stops: { position: number; color: Hex }[];
      /** the gradient line in the node's box, 0–1: from → to */
      from?: [number, number];
      to?: [number, number];
      /** CSS angle in degrees (linear only): 90 runs left to right */
      angle?: number;
    }
  | { type: "image" }
  | { type: string };

export interface DesignNode {
  id: string;
  type: string;
  name: string;
  /** spread coordinates */
  x: number;
  y: number;
  width: number;
  height: number;
  /** position inside the parent's box */
  relative?: { x: number; y: number };
  rotation?: number;
  opacity?: number;
  blendMode?: string;
  hidden?: true;
  shape?: string;
  /** corner radii: top-left, top-right, bottom-right, bottom-left */
  radius?: [number, number, number, number];
  fill?: DesignPaint;
  stroke?: {
    paint: DesignPaint;
    weight: number;
    align: string;
    cap?: string;
    join?: string;
    /** dash and gap lengths in px */
    dash?: number[];
  };
  effects?: {
    type: string;
    color?: Hex;
    opacity?: number;
    radius?: number;
    offset?: [number, number];
  }[];
  text?: {
    content: string;
    /** "point" follows the text; "area" wraps inside the box */
    mode: "point" | "area";
    align: string;
    /** line height in px when fixed */
    lineHeight?: number;
    paragraphStyle?: string;
    runs: {
      text: string;
      fontFamily: string;
      fontWeight: number;
      italic?: true;
      fontSize: number;
      color?: Hex;
      /** px */
      letterSpacing?: number;
      underline?: true;
      strike?: true;
      style?: string;
    }[];
  };
  /** colour mode (theme) set on this node: it and its children use it */
  tokenMode?: string;
  /** how the children sit inside this node */
  layout?: {
    /** children's union to this node's edges */
    padding: { top: number; right: number; bottom: number; left: number };
    /** "vertical"/"horizontal": children follow one another without overlap */
    axis?: "vertical" | "horizontal";
    /** gaps between consecutive children along the axis, in their order there */
    gaps?: number[];
    /** id of a child shape that fills this node: its background, left out of the above */
    background?: string;
  };
  /** a starting point for code */
  css?: string;
  omittedChildren?: number;
  children?: DesignNode[];
}

export interface DesignContextResult {
  document: { title: string; sessionUuid: string };
  root: DesignNode;
  nodeCount: number;
  truncated: boolean;
  /** tokens used below the root: name → mode → value, for the modes they are used in */
  tokens: Record<string, Record<string, Hex>>;
}

export function designContextScript(args: DesignContextArgs): DesignContextResult {
  const { Document } = require("/document.js") as Sdk;
  const docs = [...Document.all];
  const doc: Sdk = args.documentUuid
    ? docs.find((d: Sdk) => d.sessionUuid === args.documentUuid)
    : Document.current;
  if (!doc)
    throw new Error(
      args.documentUuid
        ? `No open document with sessionUuid ${args.documentUuid}`
        : "No document is open in Affinity",
    );

  const r2 = (v: number) => Math.round(v * 100) / 100;
  const tag = (n: Sdk, key: string): string => {
    try {
      const t = n.tagInterface;
      return t.hasKey(key) ? String(t.getValueForKey(key)) : "";
    } catch {
      return "";
    }
  };
  const hexOf = (c: Sdk, alpha = 1): Hex => {
    const x = c.getRGBA8(true);
    const h = (v: number) => v.toString(16).padStart(2, "0");
    const a = Math.round(x.alpha * alpha);
    return `#${h(x.r)}${h(x.g)}${h(x.b)}${a === 255 ? "" : h(a)}`;
  };
  const paintOf = (fd: Sdk, box: Sdk): DesignPaint | undefined => {
    try {
      const f = fd?.fill;
      if (!f) return undefined;
      const kind = String(fd.fillType ?? f.fillType);
      if (kind === "None") return undefined;
      if (f.constructor?.name === "SolidFill") return { type: "solid", color: hexOf(f.colour) };
      if (f.constructor?.name === "GradientFill") {
        const g = f.gradient;
        const stops = [];
        for (let i = 0; i < g.stopCount; i++) {
          const s = g.getStop(i);
          stops.push({ position: r2(s.position), color: hexOf(s.colour) });
        }
        const t = String(f.gradientFillType);
        const out: DesignPaint = {
          type:
            t === "Linear"
              ? "linear"
              : t === "Elliptical" || t === "Radial"
                ? "radial"
                : t === "Conical"
                  ? "conical"
                  : "gradient",
          stops,
        };
        // the unit gradient runs (0,0)→(1,0) through the fill's transform, in spread space
        try {
          const [a = 1, , c = 0, dd = 0, , ff = 0] = [...fd.transform.data] as number[];
          const w = box.width || 1;
          const h = box.height || 1;
          const from: [number, number] = [r2((c - box.x) / w), r2((ff - box.y) / h)];
          const to: [number, number] = [r2((a + c - box.x) / w), r2((dd + ff - box.y) / h)];
          Object.assign(out, { from, to });
          if (out.type === "linear") {
            const deg = (Math.atan2(dd, a) * 180) / Math.PI + 90;
            Object.assign(out, { angle: Math.round(((deg % 360) + 360) % 360) });
          }
        } catch {}
        return out;
      }
      if (/Bitmap|Image/.test(String(f.constructor?.name))) return { type: "image" };
      return { type: kind.toLowerCase() };
    } catch {
      return undefined;
    }
  };
  const fontWeight = (font: Sdk) => {
    const w = Number(font?.weight);
    return Number.isFinite(w) && w > 0 ? w : 400;
  };

  const tokenValues: Record<string, Record<string, Hex>> = {};
  const swatches = new Map<string, Map<string, Sdk>>();
  let docMode = "";
  const findTokens = (n: Sdk) => {
    const name = tag(n, "token.name");
    if (name) {
      const m = tag(n, "token.mode");
      if (!swatches.has(name)) swatches.set(name, new Map());
      swatches.get(name)?.set(m, n);
      return;
    }
    if (n.isContainerNode && n.description === "Tokens" && tag(n, "token.modes"))
      docMode = tag(n, "token.mode");
    for (const k of n.children ?? []) findTokens(k);
  };
  for (const s of doc.spreads) findTokens(s);
  const tokenValue = (name: string, mode: string): Hex | undefined => {
    const per = swatches.get(name);
    if (!per) return undefined;
    const sw = per.get(mode) ?? per.get("") ?? [...per.values()][0];
    try {
      return hexOf(sw.brushFillDescriptor.fill.colour);
    } catch {
      return undefined;
    }
  };

  const find = (node: Sdk, id: string): Sdk => {
    if (String(node.nodeId) === id) return node;
    for (const child of node.children ?? []) {
      const found = find(child, id);
      if (found) return found;
    }
    return null;
  };
  let root: Sdk = null;
  if (args.nodeId) {
    for (const s of doc.spreads) {
      root = find(s, args.nodeId);
      if (root) break;
    }
    if (!root) throw new Error(`No node with id ${args.nodeId} in "${doc.title}"`);
  } else if (args.spreadIndex !== undefined) {
    const spreads = [...doc.spreads];
    root = spreads[args.spreadIndex];
    if (!root)
      throw new Error(`Spread ${args.spreadIndex} does not exist; the document has ${spreads.length}`);
  } else root = doc.currentSpread ?? [...doc.spreads][0];
  // the mode in effect at the root: the nearest override above it
  let rootMode = "";
  try {
    for (let p = root.parent; p && !rootMode; p = p.parent)
      rootMode = tag(p, "token.name") ? "" : tag(p, "token.mode");
  } catch {}
  rootMode ||= docMode;

  const cssOf = (n: DesignNode): string => {
    const out: string[] = [];
    if (n.type !== "Spread") out.push(`width: ${n.width}px`, `height: ${n.height}px`);
    const colour = (p: DesignPaint & { token?: string; color?: Hex }) =>
      p.token ? `var(--${p.token.toLowerCase().replace(/[^a-z0-9_-]+/g, "-")}, ${p.color})` : p.color;
    const grad = (p: Sdk) => {
      const stops = p.stops.map((s: Sdk) => `${s.color} ${Math.round(s.position * 100)}%`).join(", ");
      return p.type === "linear"
        ? `linear-gradient(${p.angle ?? 180}deg, ${stops})`
        : `radial-gradient(${stops})`;
    };
    if (n.text) {
      const r = n.text.runs[0];
      if (r) {
        out.length = 0;
        out.push(
          `font-family: "${r.fontFamily}"`,
          `font-size: ${r.fontSize}px`,
          `font-weight: ${r.fontWeight}`,
        );
        if (r.italic) out.push("font-style: italic");
        if (r.letterSpacing) out.push(`letter-spacing: ${r.letterSpacing}px`);
        const fill = n.fill as Sdk;
        if (fill?.type === "solid") out.push(`color: ${colour(fill)}`);
        else if (r.color) out.push(`color: ${r.color}`);
      }
      if (n.text.lineHeight) out.push(`line-height: ${n.text.lineHeight}px`);
      if (n.text.align !== "left") out.push(`text-align: ${n.text.align}`);
    } else if (n.fill) {
      const f = n.fill as Sdk;
      if (f.type === "solid") out.push(`background: ${colour(f)}`);
      else if (f.stops) out.push(`background: ${grad(f)}`);
    }
    if (n.shape === "Ellipse") out.push("border-radius: 50%");
    else if (n.radius) {
      const [a, b, c, d] = n.radius;
      if (a === b && b === c && c === d) {
        if (a) out.push(`border-radius: ${a}px`);
      } else out.push(`border-radius: ${a}px ${b}px ${c}px ${d}px`);
    }
    if (n.stroke && n.stroke.paint.type === "solid" && !n.text) {
      const p = n.stroke.paint as Sdk;
      const style = n.stroke.dash?.length ? "dashed" : "solid";
      if (n.stroke.align === "Outside") out.push(`outline: ${n.stroke.weight}px ${style} ${colour(p)}`);
      else out.push(`border: ${n.stroke.weight}px ${style} ${colour(p)}`);
    }
    const shadows = (n.effects ?? [])
      .filter((e) => e.type === "drop-shadow" || e.type === "inner-shadow")
      .map((e) => {
        const [x, y] = e.offset ?? [0, 0];
        return `${e.type === "inner-shadow" ? "inset " : ""}${x}px ${y}px ${e.radius ?? 0}px ${e.color}`;
      });
    if (shadows.length) out.push(`box-shadow: ${shadows.join(", ")}`);
    const blur = (n.effects ?? []).find((e) => e.type === "blur");
    if (blur) out.push(`filter: blur(${blur.radius}px)`);
    if (n.opacity !== undefined) out.push(`opacity: ${n.opacity}`);
    if (n.rotation) out.push(`transform: rotate(${n.rotation}deg)`);
    if (n.layout?.axis) {
      out.push("display: flex");
      if (n.layout.axis === "vertical") out.push("flex-direction: column");
      const gaps = n.layout.gaps ?? [];
      if (gaps.length && gaps.every((g) => g === gaps[0])) out.push(`gap: ${gaps[0]}px`);
      const p = n.layout.padding;
      out.push(`padding: ${p.top}px ${p.right}px ${p.bottom}px ${p.left}px`);
    }
    return out.join("; ");
  };

  let count = 0;
  let truncated = false;
  const describe = (node: Sdk, depth: number, mode: string, parentBox: Sdk): DesignNode => {
    count++;
    const box = node.spreadBaseBox;
    const out: DesignNode = {
      id: String(node.nodeId),
      type: String(node[Symbol.toStringTag]).replace(/Node$/, ""),
      name: node.description,
      x: r2(box.x),
      y: r2(box.y),
      width: r2(box.width),
      height: r2(box.height),
    };
    if (parentBox) out.relative = { x: r2(box.x - parentBox.x), y: r2(box.y - parentBox.y) };
    if (!node.isVisible) out.hidden = true;
    const own = tag(node, "token.mode");
    if (own && !tag(node, "token.name")) out.tokenMode = own;
    const here = (own && !tag(node, "token.name") ? own : mode) || docMode;
    try {
      const d = [...node.transform.data] as number[];
      const deg = r2((Math.atan2(d[3] ?? 0, d[0] ?? 1) * 180) / Math.PI);
      if (deg) out.rotation = deg;
    } catch {}
    try {
      const o = Number(node.globalOpacity);
      if (Number.isFinite(o) && o < 0.999) out.opacity = r2(o);
    } catch {}
    try {
      const b = String(node.blendMode);
      if (b && b !== "Normal" && b !== "Passthrough" && b !== "undefined") out.blendMode = b;
    } catch {}
    const bind = (p: DesignPaint | undefined, key: string) => {
      const name = tag(node, key);
      if (!p || !name || p.type !== "solid") return p;
      const value = tokenValue(name, here);
      if (value) {
        tokenValues[name] ??= {};
        (tokenValues[name] as Record<string, Hex>)[here || "Default"] = value;
      }
      return { ...p, token: name };
    };
    if (node.isShapeNode) {
      try {
        const sh = node.shape;
        out.shape = String(sh.shapeType ?? sh[Symbol.toStringTag]).replace(/^Shape/, "");
        if (sh.topLeft !== undefined) {
          const rad = (c: Sdk) => r2(Number(c?.radius ?? c ?? 0));
          let radii: [number, number, number, number] = [
            rad(sh.topLeft),
            rad(sh.topRight),
            rad(sh.bottomRight),
            rad(sh.bottomLeft),
          ];
          // relative sizes: a fraction of the shorter side
          if (sh.absoluteSizes === false) {
            const s = Math.min(box.width, box.height);
            radii = radii.map((v) => r2(v * s)) as typeof radii;
          }
          if (radii.some((v) => v)) out.radius = radii;
        }
      } catch {}
    }
    if (node.isTextNode) {
      try {
        const story = node.story;
        const runs: NonNullable<DesignNode["text"]>["runs"] = [];
        const text = String(story.text ?? "");
        for (const run of story.glyphAttRuns) {
          const ga = run.glyphAtts;
          const t = text.slice(Number(run.begin), Number(run.end));
          if (!t) continue;
          const r: (typeof runs)[number] = {
            text: t,
            fontFamily: String(ga.font?.familyName ?? ""),
            fontWeight: fontWeight(ga.font),
            fontSize: r2(Number(ga.height)),
          };
          if (ga.font?.isItalic) r.italic = true;
          const c = paintOf(ga.brushFill, box) as Sdk;
          if (c?.color) r.color = c.color;
          const ls = Number(ga.characterSpacing);
          if (ls) r.letterSpacing = r2(ls * Number(ga.height));
          if (String(ga.underlineType) !== "None") r.underline = true;
          if (String(ga.strikeoutType) !== "None") r.strike = true;
          if (ga.styleName) r.style = String(ga.styleName);
          runs.push(r);
        }
        const pa = story.getParagraphAtts(0);
        const align = String(pa.alignXType).toLowerCase();
        out.text = {
          content: text,
          mode: node.isFrameTextNode ? "area" : "point",
          align: align === "centre" ? "center" : align.replace(/^justify.*/, "justify"),
          runs,
        };
        if (/Absolute/.test(String(pa.leadingType)) && Number(pa.absoluteLeading))
          out.text.lineHeight = r2(Number(pa.absoluteLeading));
        if (pa.styleName) out.text.paragraphStyle = String(pa.styleName);
        const first = runs[0];
        if (first?.color) out.fill = bind({ type: "solid", color: first.color }, "token.fill");
      } catch {}
    } else if (!node.isContainerNode && !node.isSpreadNode) {
      try {
        if (node.hasBrushFill) out.fill = bind(paintOf(node.brushFillDescriptor, box), "token.fill");
      } catch {}
      try {
        const vis = node.isLineStyleVisible;
        const visible = typeof vis === "function" ? vis.call(node) !== false : vis !== false;
        if (node.hasPenFill && visible && Number(node.lineWeight) > 0) {
          const paint = bind(paintOf(node.penFillDescriptor, box), "token.stroke");
          if (paint) {
            const weight = r2(Number(node.lineWeight));
            const stroke: NonNullable<DesignNode["stroke"]> = {
              paint,
              weight,
              align: String(node.strokeAlignment),
            };
            if (String(node.lineCap) !== "Butt") stroke.cap = String(node.lineCap);
            if (String(node.lineJoin) !== "Miter") stroke.join = String(node.lineJoin);
            if (String(node.lineType) === "Dash") {
              const dash = [...(node.dashPattern ?? [])]
                .map((v: number) => r2(v * weight))
                .filter((v) => v > 0);
              if (dash.length) stroke.dash = dash;
            }
            out.stroke = stroke;
          }
        }
      } catch {}
    }
    try {
      const effects: NonNullable<DesignNode["effects"]> = [];
      for (const e of node.quickFX ?? []) {
        if (!e.enabled) continue;
        const type = String(e.type);
        if (type === "OuterShadow" || type === "InnerShadow") {
          const dist = Number(e.offset) || 0;
          const ang = Number(e.angle) || 0;
          effects.push({
            type: type === "OuterShadow" ? "drop-shadow" : "inner-shadow",
            color: hexOf(e.colour, Number(e.opacity ?? 1)),
            radius: r2(Number(e.radius)),
            offset: [r2(dist * Math.cos(ang)), r2(dist * Math.sin(ang))],
          });
        } else if (type === "GaussianBlur") effects.push({ type: "blur", radius: r2(Number(e.radius)) });
        else effects.push({ type: type.replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase() });
      }
      if (effects.length) out.effects = effects;
    } catch {}

    // the Tokens table is not part of the design
    const children = [...(node.children ?? [])].filter(
      (c: Sdk) =>
        !tag(c, "token.name") && !(c.isContainerNode && c.description === "Tokens" && tag(c, "token.modes")),
    );
    if (children.length && (node.isContainerNode || node.isShapeNode)) {
      const visible = children.filter((c: Sdk) => c.isVisible);
      // a shape as large as the node is its background (a card's rectangle), not content
      const same = (b: Sdk) =>
        Math.abs(b.x - box.x) < 0.5 &&
        Math.abs(b.y - box.y) < 0.5 &&
        Math.abs(b.width - box.width) < 0.5 &&
        Math.abs(b.height - box.height) < 0.5;
      const bg = node.isContainerNode
        ? visible.find((c: Sdk) => c.isShapeNode && same(c.spreadBaseBox))
        : undefined;
      const boxes = visible.filter((c: Sdk) => c !== bg).map((c: Sdk) => c.spreadBaseBox);
      if (boxes.length) {
        const minX = Math.min(...boxes.map((b: Sdk) => b.x));
        const minY = Math.min(...boxes.map((b: Sdk) => b.y));
        const maxX = Math.max(...boxes.map((b: Sdk) => b.x + b.width));
        const maxY = Math.max(...boxes.map((b: Sdk) => b.y + b.height));
        const layout: NonNullable<DesignNode["layout"]> = {
          padding: {
            top: r2(minY - box.y),
            right: r2(box.x + box.width - maxX),
            bottom: r2(box.y + box.height - maxY),
            left: r2(minX - box.x),
          },
        };
        if (bg) layout.background = String(bg.nodeId);
        if (boxes.length > 1) {
          for (const axis of ["vertical", "horizontal"] as const) {
            const start = axis === "vertical" ? "y" : "x";
            const size = axis === "vertical" ? "height" : "width";
            const sorted = [...boxes].sort((a: Sdk, b: Sdk) => a[start] - b[start]);
            const gaps = sorted.slice(1).map((b: Sdk, i: number) => {
              const prev = sorted[i];
              return r2(b[start] - (prev[start] + prev[size]));
            });
            if (gaps.every((g: number) => g >= -0.5)) {
              layout.axis = axis;
              layout.gaps = gaps.map((g: number) => Math.max(0, g));
              break;
            }
          }
        }
        out.layout = layout;
      }
    }
    out.css = cssOf(out);
    if (children.length === 0 || node.isTextNode) return out;
    if (depth >= args.maxDepth) {
      out.omittedChildren = children.length;
      truncated = true;
      return out;
    }
    out.children = [];
    for (const [i, child] of children.entries()) {
      if (count >= args.maxNodes) {
        out.omittedChildren = children.length - i;
        truncated = true;
        break;
      }
      out.children.push(describe(child, depth + 1, here, box));
    }
    // the background shape's look belongs to this node in code
    const bgId = out.layout?.background;
    const bgNode = bgId ? out.children.find((c) => c.id === bgId) : undefined;
    if (bgNode?.css) {
      const look = bgNode.css
        .split("; ")
        .filter((p: string) => !/^(width|height):/.test(p))
        .join("; ");
      if (look) out.css = out.css ? `${out.css}; ${look}` : look;
    }
    return out;
  };

  const tree = describe(root, 0, rootMode, null);
  return {
    document: { title: doc.title, sessionUuid: doc.sessionUuid },
    root: tree,
    nodeCount: count,
    truncated,
    tokens: tokenValues,
  };
}
