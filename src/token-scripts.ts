/**
 * Colour tokens kept in the document itself, since the SDK cannot read or
 * create Affinity's global colours.
 *
 * - The "Tokens" group holds the swatches as a table: a row per token, a column
 *   per mode. A swatch is a rectangle tagged `token.name` and `token.mode`; its
 *   fill is the token's value in that mode. The group sits on a page of its own
 *   (tag `token.page`), with a title and labels (tag `token.label`) that are
 *   remade whenever a row or a column is added.
 * - The group's tag `token.modes` lists the modes (JSON array) and `token.mode`
 *   is the document's mode. An artboard or group tagged `token.mode` uses that
 *   mode for everything inside it, as a Figma frame with an explicit mode.
 * - A layer is bound by the tag `token.fill` or `token.stroke` (a token name).
 *   An empty value means unbound: the SDK cannot delete a tag.
 * - A token without a value in some mode uses its value in the first mode.
 *
 * tokenScript runs inside Affinity and is sent as source text (see
 * script-wrapper.ts): it may use only its argument and `require()` of SDK modules.
 */

// biome-ignore lint/suspicious/noExplicitAny: SDK objects are untyped JavaScript
type Sdk = any;

export const TOKENS_GROUP = "Tokens";

export interface TokenInfo {
  name: string;
  /** mode → #RRGGBB or #RRGGBBAA; a mode the token has no swatch for is missing */
  values: Record<string, string>;
  /** value in the document's mode */
  value: string;
  fill: number;
  stroke: number;
  /** bound layers whose colour differs from the token in their mode */
  stale: number;
}

export interface TokensResult {
  document: { title: string; sessionUuid: string };
  modes: string[];
  /** the document's mode */
  mode: string;
  tokens: TokenInfo[];
  /** layers (artboards, groups) with a mode of their own */
  overrides: { id: string; name: string; mode: string }[];
  /** bound to a name that has no swatch */
  missing: { name: string; fill: number; stroke: number }[];
  /** solid fill colours of layers not bound to a token, most used first */
  unbound?: { value: string; count: number }[];
  /** id of the running sync, if one was started for this document */
  sync: string | null;
  /** 1-based number of the page the Tokens group is on, if there is one */
  page: number | null;
}

export type TokenOp =
  | { op: "read"; documentUuid?: string; unbound?: boolean }
  | {
      op: "set";
      documentUuid?: string;
      /** value: for `mode` (default: the document's mode), or every mode of a new token */
      tokens: { name: string; value?: string; values?: Record<string, string> }[];
      mode?: string;
    }
  | { op: "bind"; documentUuid?: string; nodeIds: string[]; name: string | null; property: "fill" | "stroke" }
  | { op: "mode"; documentUuid?: string; mode: string | null; nodeIds?: string[] }
  | { op: "edit"; documentUuid?: string; prefix?: string }
  | { op: "delete"; documentUuid?: string; names: string[] }
  | { op: "sync"; documentUuid?: string; syncId: string | null; intervalMs?: number };

export interface SetResult {
  modes: string[];
  tokens: { name: string; values: Record<string, string>; created: boolean }[];
  recoloured: number;
}
export interface BindResult {
  bound: number;
  notFound: string[];
  recoloured: number;
}
export interface ModeResult {
  mode: string | null;
  nodes: number;
  notFound: string[];
  recoloured: number;
}
export interface DeleteResult {
  deleted: string[];
  notFound: string[];
  /** layers that were bound to a deleted token: they keep their colour, unbound */
  unbound: number;
}
export interface EditResult {
  ok: boolean;
  mode: string;
  changed: { name: string; mode: string; value: string }[];
  created: string[];
  deleted: string[];
  /** layers whose own theme was changed: mode null means it now follows the document */
  layers: { id: string; name: string; mode: string | null }[];
  recoloured: number;
}

export function tokenScript(args: TokenOp): unknown {
  const { Document } = require("/document.js") as Sdk;
  const { DocumentCommand, AddChildNodesCommandBuilder } = require("/commands.js") as Sdk;
  const { Selection } = require("/selections.js") as Sdk;

  const doc: Sdk = args.documentUuid
    ? [...Document.all].find((d: Sdk) => d.sessionUuid === args.documentUuid)
    : Document.current;
  if (!doc)
    throw new Error(
      args.documentUuid
        ? `No open document with sessionUuid ${args.documentUuid}`
        : "No document is open in Affinity",
    );

  const tag = (n: Sdk, key: string): string => {
    try {
      const t = n.tagInterface;
      return t.hasKey(key) ? String(t.getValueForKey(key)) : "";
    } catch {
      return "";
    }
  };
  // A command on a selection fails unless its nodes are on the current spread:
  // run it once per spread, making that spread current; keepSelection puts the
  // user's spread back.
  const home = doc.currentSpread;
  const pageOf = (n: Sdk): number => {
    try {
      return Number((n.isSpreadNode ? n : n.spread).firstPageIndex);
    } catch {
      return -1;
    }
  };
  const visit = (spread: Sdk) => {
    if (spread && pageOf(doc.currentSpread) !== pageOf(spread))
      doc.executeCommand(DocumentCommand.createSetCurrentSpread(spread));
  };
  const exec = (nodes: Sdk[], make: (sel: Sdk) => Sdk) => {
    const parts = new Map<number, Sdk[]>();
    for (const n of nodes) {
      const k = pageOf(n);
      if (!parts.has(k)) parts.set(k, []);
      parts.get(k)?.push(n);
    }
    for (const part of parts.values()) {
      const first = part[0];
      visit(first.isSpreadNode ? first : first.spread);
      doc.executeCommand(make(Selection.create(doc, part)));
    }
  };
  const setTag = (nodes: Sdk[], key: string, value: string) => {
    if (nodes.length) exec(nodes, (sel) => DocumentCommand.createSetTagValueForKey(sel, key, value));
  };
  // a layer's paint: text keeps its colour in the glyph attributes, not in the layer's fill
  const paint = (n: Sdk, prop: "fill" | "stroke"): Sdk => {
    try {
      if (n.isTextNode) {
        const g = n.storyInterface.story.getGlyphAtts(0);
        return prop === "fill" ? g.brushFill : g.penFill;
      }
      return prop === "fill" ? n.brushFillDescriptor : n.penFillDescriptor;
    } catch {
      return null;
    }
  };
  const hexOf = (c: Sdk): string => {
    const x = c.getRGBA8(true);
    const h = (v: number) => v.toString(16).padStart(2, "0");
    return `#${h(x.r)}${h(x.g)}${h(x.b)}${x.alpha === 255 ? "" : h(x.alpha)}`;
  };
  const hex = (fd: Sdk): string | null => {
    try {
      const f = fd?.fill;
      if (f?.constructor?.name !== "SolidFill") return null;
      return hexOf(f.colour);
    } catch {
      return null;
    }
  };
  const parse = (value: string): Sdk => {
    const { Colour } = require("/colours.js") as Sdk;
    const m = /^#?([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(value.trim());
    if (!m) throw new Error(`Not a colour: ${value} (use #RRGGBB or #RRGGBBAA)`);
    const n = Number.parseInt(m[1] as string, 16);
    return Colour.createRGBA8({
      r: (n >> 16) & 255,
      g: (n >> 8) & 255,
      b: n & 255,
      alpha: m[2] ? Number.parseInt(m[2], 16) : 255,
    });
  };

  interface Bound {
    node: Sdk;
    name: string;
    prop: "fill" | "stroke";
    mode: string;
  }
  interface Scan {
    group: Sdk;
    modes: string[];
    mode: string;
    /** name → mode → swatch, in the group's order */
    swatches: Map<string, Map<string, Sdk>>;
    bound: Bound[];
    overrides: Sdk[];
    loose: Map<string, number>;
    sync: string | null;
    /** no modes were named yet: modes is the placeholder ["Default"] */
    implicit: boolean;
    /** the spread the group is on */
    spread: Sdk;
  }
  const isGroup = (n: Sdk) => n.isContainerNode && n.description === "Tokens" && !tag(n, "token.name");
  const scan = (withLoose = false): Scan => {
    let group: Sdk = null;
    const swatches = new Map<string, Map<string, Sdk>>();
    const legacy: [string, Sdk][] = [];
    const raw: [Sdk, string, "fill" | "stroke", string][] = [];
    const overrides: Sdk[] = [];
    const loose = new Map<string, number>();
    let spread: Sdk = null;
    let at: Sdk = null;
    const walk = (n: Sdk, inherited: string, inTokens: boolean) => {
      if (!group && isGroup(n)) {
        group = n;
        spread = at;
        for (const child of n.children ?? []) walk(child, inherited, true);
        return;
      }
      const own = tag(n, "token.name");
      if (own) {
        const m = tag(n, "token.mode");
        if (!m) legacy.push([own, n]);
        else {
          if (!swatches.has(own)) swatches.set(own, new Map());
          (swatches.get(own) as Map<string, Sdk>).set(m, n);
        }
        return;
      }
      let mode = inherited;
      if (!inTokens) {
        const m = tag(n, "token.mode");
        if (m) {
          mode = m;
          overrides.push(n);
        }
      }
      const f = tag(n, "token.fill");
      const k = tag(n, "token.stroke");
      if (f) raw.push([n, f, "fill", mode]);
      if (k) raw.push([n, k, "stroke", mode]);
      if (withLoose && !inTokens && !f && !n.isContainerNode) {
        const v = hex(paint(n, "fill"));
        if (v) loose.set(v, (loose.get(v) ?? 0) + 1);
      }
      for (const child of n.children ?? []) walk(child, mode, inTokens);
    };
    for (const sp of doc.spreads) {
      at = sp;
      walk(sp, "", false);
    }

    let modes: string[] = [];
    try {
      const listed = JSON.parse(group ? tag(group, "token.modes") || "[]" : "[]");
      if (Array.isArray(listed)) modes = listed.map(String).filter(Boolean);
    } catch {}
    for (const per of swatches.values()) for (const m of per.keys()) if (!modes.includes(m)) modes.push(m);
    const implicit = modes.length === 0;
    if (implicit) modes = ["Default"];
    // swatches made before modes existed: the first mode
    for (const [name, n] of legacy) {
      if (!swatches.has(name)) swatches.set(name, new Map());
      const per = swatches.get(name) as Map<string, Sdk>;
      if (!per.has(modes[0] as string)) per.set(modes[0] as string, n);
    }
    const docMode = group ? tag(group, "token.mode") : "";
    const mode = modes.includes(docMode) ? docMode : (modes[0] as string);
    const bound = raw.map(([node, name, prop, m]) => ({ node, name, prop, mode: m || mode }));
    return {
      group,
      modes,
      mode,
      swatches,
      bound,
      overrides,
      loose,
      sync: group ? tag(group, "token.sync") || null : null,
      implicit,
      spread,
    };
  };
  /** the swatch that gives a token its colour in a mode */
  const swatchFor = (s: Scan, name: string, mode: string): Sdk => {
    const per = s.swatches.get(name);
    if (!per) return null;
    return per.get(mode) ?? per.get(s.modes[0] as string) ?? [...per.values()][0] ?? null;
  };
  /** gives every bound layer its token's colour; returns how many changed */
  const recolour = (s: Scan, only?: (b: Bound) => boolean): number => {
    const groups = new Map<string, { prop: "fill" | "stroke"; colour: Sdk; nodes: Sdk[] }>();
    for (const b of s.bound) {
      if (only && !only(b)) continue;
      const sw = swatchFor(s, b.name, b.mode);
      const want = sw ? hex(sw.brushFillDescriptor) : null;
      if (!want || hex(paint(b.node, b.prop)) === want) continue;
      const k = `${b.prop}${want}`;
      if (!groups.has(k))
        groups.set(k, { prop: b.prop, colour: sw.brushFillDescriptor.fill.colour, nodes: [] });
      groups.get(k)?.nodes.push(b.node);
    }
    let count = 0;
    for (const g of groups.values()) {
      exec(g.nodes, (sel) =>
        g.prop === "fill"
          ? DocumentCommand.createSetBrushFill(sel, g.colour)
          : DocumentCommand.createSetPenFill(sel, g.colour),
      );
      count += g.nodes.length;
    }
    return count;
  };
  /** adds nodes above the target's children, or under them with `under` */
  const added = (target: Sdk, defs: Sdk[], under = false): Sdk[] => {
    const { InsertionMode } = require("affinity:commands") as Sdk;
    const b = AddChildNodesCommandBuilder.create();
    b.setInsertionTarget(target);
    b.setInsertionMode(under ? InsertionMode.Inside_AtFront : InsertionMode.Inside_AtBack);
    for (const d of defs) b.addNode(d);
    doc.executeCommand(b.createCommand(true));
    return [...doc.selection.nodes];
  };
  // the Tokens page: a title, then the table with mode names above and token names to the left
  const PAGE = { margin: 40, label: 180, top: 128, w: 88, h: 40 };
  const GAP = 8;
  const onPage = (s: Scan) => !!s.group && tag(s.group, "token.page") === "1";
  /** a page of its own at the end of the document, holding an empty Tokens group */
  const ensureGroup = (s: Scan): Sdk => {
    if (s.group) return s.group;
    const { ContainerNodeDefinition } = require("/nodes.js") as Sdk;
    const current = doc.currentSpread;
    const before = [...doc.spreads];
    const last = before[before.length - 1];
    doc.addPages(last.lastPageIndex, true, 1);
    const page = [...doc.spreads][before.length];
    if (current) doc.executeCommand(DocumentCommand.createSetCurrentSpread(current));
    const [g] = added(page, [ContainerNodeDefinition.create(TOKENS_GROUP)]);
    setTag([g], "token.page", "1");
    s.group = g;
    s.spread = page;
    return g;
  };
  /** where the table is: from the swatches there are, else the page layout */
  const grid = (s: Scan) => {
    let first: Sdk = null;
    let x0 = Number.POSITIVE_INFINITY;
    let y0 = Number.POSITIVE_INFINITY;
    for (const per of s.swatches.values())
      for (const sw of per.values()) {
        const b = sw.spreadBaseBox;
        first ??= b;
        x0 = Math.min(x0, b.x);
        y0 = Math.min(y0, b.y);
      }
    if (first) return { x0, y0, w: first.width, h: first.height };
    if (onPage(s)) return { x0: PAGE.margin + PAGE.label, y0: PAGE.top, w: PAGE.w, h: PAGE.h };
    const gb = (s.group as Sdk).spreadBaseBox;
    return { x0: gb.x, y0: gb.y, w: 48, h: 48 };
  };
  const rectDef = (x: number, y: number, w: number, h: number, colour: Sdk) => {
    const { ShapeNodeDefinition } = require("/nodes.js") as Sdk;
    const { ShapeRectangle } = require("/shapes.js") as Sdk;
    const { Rectangle } = require("/geometry.js") as Sdk;
    const { FillDescriptor } = require("/fills.js") as Sdk;
    const { LineStyleDescriptor } = require("/linestyle.js") as Sdk;
    const { Colour } = require("/colours.js") as Sdk;
    const { BlendMode } = require("affinity:common") as Sdk;
    const fill =
      typeof colour === "number"
        ? Colour.createRGBA8({
            r: Math.round(colour * 255),
            g: Math.round(colour * 255),
            b: Math.round(colour * 255),
            alpha: 255,
          })
        : colour;
    return ShapeNodeDefinition.create(
      ShapeRectangle.create(),
      new Rectangle(x, y, w, h),
      FillDescriptor.createSolid(fill, BlendMode.Normal),
      FillDescriptor.createNone(),
      LineStyleDescriptor.createDefault(0),
      FillDescriptor.createNone(),
    );
  };
  /** a swatch at its place in the table: row of the token, column of the mode */
  const makeSwatch = (s: Scan, name: string, mode: string, colour: Sdk): Sdk => {
    const group = ensureGroup(s);
    const { x0, y0, w, h } = grid(s);
    let bottom = Number.NEGATIVE_INFINITY;
    let rowY: number | null = null;
    for (const [n, per] of s.swatches)
      for (const sw of per.values()) {
        const b = sw.spreadBaseBox;
        bottom = Math.max(bottom, b.y);
        if (n === name) rowY = b.y;
      }
    const col = Math.max(0, s.modes.indexOf(mode));
    const y = rowY ?? (bottom === Number.NEGATIVE_INFINITY ? y0 : bottom + h + GAP);
    const def = rectDef(x0 + col * (w + GAP), y, w, h, colour);
    def.userDescription = s.modes.length > 1 ? `${name} · ${mode}` : name;
    const [sw] = added(group, [def]);
    setTag([sw], "token.name", name);
    setTag([sw], "token.mode", mode);
    if (!s.swatches.has(name)) s.swatches.set(name, new Map());
    s.swatches.get(name)?.set(mode, sw);
    return sw;
  };
  /** point text in Helvetica Neue; align right puts its end at x */
  const textDef = (text: string, x: number, baseline: number, size: number, grey: number, bold = false) => {
    const { ArtTextNodeDefinition } = require("/nodes.js") as Sdk;
    const { StoryBuilder } = require("/storybuilder.js") as Sdk;
    const { Font, FontWeight, FontWidth } = require("/fonts.js") as Sdk;
    const { ParagraphAlignXType } = require("affinity:story") as Sdk;
    const { FillDescriptor } = require("/fills.js") as Sdk;
    const { Colour } = require("/colours.js") as Sdk;
    const { BlendMode } = require("affinity:common") as Sdk;
    const right = x < 0;
    const sb = StoryBuilder.create();
    sb.setToArtisticTextDefaultStyle(doc.dpi, doc.rasterFormat);
    const pa = sb.paragraphAtts;
    pa.alignXType = right ? ParagraphAlignXType.Right : ParagraphAlignXType.Left;
    sb.setParagraphAtts(pa);
    const ga = sb.glyphAtts;
    try {
      ga.font = Font.create(
        "Helvetica Neue",
        bold ? FontWeight.Bold : FontWeight.Normal,
        false,
        FontWidth.Normal,
      );
    } catch {}
    ga.height = size;
    const v = Math.round(grey * 255);
    ga.brushFill = FillDescriptor.createSolid(
      Colour.createRGBA8({ r: v, g: v, b: v, alpha: 255 }),
      BlendMode.Normal,
    );
    sb.setGlyphAtts(ga);
    sb.addText(text);
    return ArtTextNodeDefinition.createFromStoryBuilder({ x: Math.abs(x), y: baseline }, sb);
  };
  /** remakes the title and the labels of the table, and fits the page to it */
  const relabel = (s: Scan) => {
    const g = s.group;
    if (!g) return;
    const old = [...(g.children ?? [])].filter((n: Sdk) => tag(n, "token.label"));
    if (old.length) {
      visit(g.spread);
      doc.selection = Selection.create(doc, old);
      doc.deleteSelection();
    }
    const { x0, y0, w, h } = grid(s);
    const defs: Sdk[] = [];
    const page = onPage(s);
    if (page) {
      defs.push(textDef("Colour tokens", PAGE.margin, PAGE.margin + 20, 22, 0.1, true));
      defs.push(
        textDef(
          "Change colours and the theme: Scripts panel ▸ Colour Tokens, or ask Claude.",
          PAGE.margin,
          PAGE.margin + 46,
          12,
          0.45,
        ),
      );
      defs.push(textDef(`Theme: ${s.mode}`, PAGE.margin, PAGE.margin + 66, 12, 0.45));
    }
    s.modes.forEach((m, c) => {
      defs.push(textDef(m, x0 + c * (w + GAP), y0 - 10, 12, 0.45));
    });
    let bottom = y0;
    for (const [name, per] of s.swatches) {
      const sw = [...per.values()][0];
      if (!sw) continue;
      const y = sw.spreadBaseBox.y;
      bottom = Math.max(bottom, y + h);
      defs.push(textDef(name, -(x0 - 12), y + h / 2 + 4, 12, 0.3));
    }
    const made = added(g, defs);
    setTag(made, "token.label", "1");
    if (page && s.spread) {
      const { SpatialAnchor } = require("/commands.js") as Sdk;
      const width = Math.max(480, x0 + s.modes.length * (w + GAP) - GAP + PAGE.margin);
      const height = bottom + PAGE.margin;
      // with an anchor the page grows or shrinks around its content; without one it scales it
      doc.executeCommand(
        DocumentCommand.createSetSpreadSizeWithAnchor(s.spread, width, height, SpatialAnchor.TopLeft),
      );
      // a light page, so that white swatches show
      const [bg] = added(g, [rectDef(0, 0, width, height, 0.95)], true);
      setTag([bg], "token.label", "1");
    }
  };
  const setModes = (s: Scan, modes: string[]) => {
    s.modes = modes;
    setTag([ensureGroup(s)], "token.modes", JSON.stringify(modes));
  };
  /** sets a token's value in a mode, making the swatch when there is none */
  const setValue = (s: Scan, name: string, mode: string, colour: Sdk): boolean => {
    const sw = s.swatches.get(name)?.get(mode);
    if (sw) {
      exec([sw], (sel) => DocumentCommand.createSetBrushFill(sel, colour));
      return false;
    }
    makeSwatch(s, name, mode, colour);
    return true;
  };
  /**
   * Deletes tokens: their swatches go, the rows below move up, and layers bound to
   * them keep their colour but lose the binding (as Figma does).
   */
  const removeTokens = (s: Scan, names: string[]): DeleteResult => {
    const gone = new Set(names.filter((n) => s.swatches.has(n)));
    const notFound = names.filter((n) => !s.swatches.has(n));
    if (gone.size === 0) return { deleted: [], notFound, unbound: 0 };
    // rows in table order; every row from the first deleted one down is remade
    const rows = [...s.swatches.entries()].sort(
      ([, a], [, b]) =>
        ([...a.values()][0]?.spreadBaseBox.y ?? 0) - ([...b.values()][0]?.spreadBaseBox.y ?? 0),
    );
    const from = rows.findIndex(([n]) => gone.has(n));
    const redo = rows.slice(from).filter(([n]) => !gone.has(n));
    const keep = redo.map(
      ([n, per]) => [n, [...per].map(([m, sw]) => [m, sw.brushFillDescriptor.fill.colour])] as const,
    );
    const old = rows.slice(from).flatMap(([, per]) => [...per.values()]);
    const { x0, y0, w, h } = grid(s);
    visit(s.spread);
    doc.selection = Selection.create(doc, old);
    doc.deleteSelection();
    for (const [n] of rows.slice(from)) s.swatches.delete(n);
    // makeSwatch puts a new row under the lowest one: start where the first remade row was
    let y = from === 0 ? y0 : ([...(rows[from - 1]?.[1].values() ?? [])][0]?.spreadBaseBox.y ?? y0) + h + GAP;
    for (const [n, per] of keep) {
      for (const [m, colour] of per) {
        const def = rectDef(x0 + Math.max(0, s.modes.indexOf(m)) * (w + GAP), y, w, h, colour);
        def.userDescription = s.modes.length > 1 ? `${n} · ${m}` : n;
        const [sw] = added(ensureGroup(s), [def]);
        setTag([sw], "token.name", n);
        setTag([sw], "token.mode", m);
        if (!s.swatches.has(n)) s.swatches.set(n, new Map());
        s.swatches.get(n)?.set(m, sw);
      }
      y += h + GAP;
    }
    let unbound = 0;
    for (const prop of ["fill", "stroke"] as const) {
      const nodes = s.bound.filter((b) => b.prop === prop && gone.has(b.name)).map((b) => b.node);
      setTag(nodes, `token.${prop}`, "");
      unbound += nodes.length;
    }
    s.bound = s.bound.filter((b) => !gone.has(b.name));
    return { deleted: [...gone], notFound, unbound };
  };
  const keepSelection = <T>(fn: () => T): T => {
    const before = doc.selection;
    const here = doc.currentSpread ?? home;
    try {
      return fn();
    } finally {
      try {
        visit(here);
      } catch {}
      try {
        doc.selection = before;
      } catch {
        doc.selection = null;
      }
    }
  };
  const valuesOf = (s: Scan, name: string): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [m, sw] of s.swatches.get(name) ?? []) {
      const v = hex(sw.brushFillDescriptor);
      if (v) out[m] = v;
    }
    return out;
  };
  const findNodes = (ids: string[]) => {
    const wanted = new Set(ids);
    const nodes: Sdk[] = [];
    const walk = (n: Sdk) => {
      if (wanted.has(String(n.nodeId))) nodes.push(n);
      for (const child of n.children ?? []) walk(child);
    };
    for (const spread of doc.spreads) walk(spread);
    const found = new Set(nodes.map((n) => String(n.nodeId)));
    return { nodes, notFound: ids.filter((id) => !found.has(id)) };
  };

  if (args.op === "read") {
    const s = scan(!!args.unbound);
    const uses = new Map<string, { fill: number; stroke: number; stale: number }>();
    for (const b of s.bound) {
      if (!uses.has(b.name)) uses.set(b.name, { fill: 0, stroke: 0, stale: 0 });
      const u = uses.get(b.name) as { fill: number; stroke: number; stale: number };
      u[b.prop]++;
      const sw = swatchFor(s, b.name, b.mode);
      if (sw && hex(paint(b.node, b.prop)) !== hex(sw.brushFillDescriptor)) u.stale++;
    }
    const tokens: TokenInfo[] = [...s.swatches.keys()]
      .map((name) => {
        const sw = swatchFor(s, name, s.mode);
        return {
          name,
          values: valuesOf(s, name),
          value: (sw && hex(sw.brushFillDescriptor)) ?? "",
          fill: uses.get(name)?.fill ?? 0,
          stroke: uses.get(name)?.stroke ?? 0,
          stale: uses.get(name)?.stale ?? 0,
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
    const result: TokensResult = {
      document: { title: doc.title, sessionUuid: doc.sessionUuid },
      modes: s.modes,
      mode: s.mode,
      tokens,
      overrides: s.overrides.map((n) => ({
        id: String(n.nodeId),
        name: String(n.description ?? ""),
        mode: tag(n, "token.mode"),
      })),
      missing: [...uses.entries()]
        .filter(([name]) => !s.swatches.has(name))
        .map(([name, u]) => ({ name, fill: u.fill, stroke: u.stroke })),
      sync: s.sync,
      page: s.spread && onPage(s) ? Number(s.spread.firstPageIndex) + 1 : null,
    };
    if (args.unbound)
      result.unbound = [...s.loose.entries()]
        .map(([value, count]) => ({ value, count }))
        .sort((a, b) => b.count - a.count)
        .slice(0, 100);
    return result;
  }

  if (args.op === "set") {
    return keepSelection((): SetResult => {
      const s = scan();
      if (args.mode && !s.modes.includes(args.mode))
        throw new Error(`No mode "${args.mode}". Modes: ${s.modes.join(", ")}`);
      // new modes named in values: appended; tokens without a value there keep using the first mode
      const named = args.tokens.some((t) => Object.keys(t.values ?? {}).length);
      const modes = s.implicit && named && s.swatches.size === 0 ? [] : [...s.modes];
      for (const t of args.tokens)
        for (const m of Object.keys(t.values ?? {})) if (!modes.includes(m)) modes.push(m);
      if (modes.join("\n") !== s.modes.join("\n") || !s.group || !tag(s.group, "token.modes"))
        setModes(s, modes);
      const out: SetResult["tokens"] = [];
      for (const t of args.tokens) {
        const created = !s.swatches.has(t.name);
        const values: Record<string, string> = { ...(t.values ?? {}) };
        if (t.value !== undefined) {
          if (created && !args.mode) for (const m of s.modes) values[m] ??= t.value;
          else values[args.mode ?? s.mode] = t.value;
        }
        if (Object.keys(values).length === 0) throw new Error(`Token "${t.name}": give value or values`);
        for (const [m, v] of Object.entries(values)) setValue(s, t.name, m, parse(v));
        out.push({ name: t.name, values: valuesOf(s, t.name), created });
      }
      relabel(s);
      const names = new Set(args.tokens.map((t) => t.name));
      return { modes: s.modes, tokens: out, recoloured: recolour(s, (b) => names.has(b.name)) };
    });
  }

  if (args.op === "delete") {
    return keepSelection((): DeleteResult => {
      const s = scan();
      const r = removeTokens(s, args.names);
      if (r.deleted.length) relabel(s);
      return r;
    });
  }

  if (args.op === "bind") {
    return keepSelection((): BindResult => {
      const s = scan();
      if (args.name && !s.swatches.has(args.name))
        throw new Error(`No token named "${args.name}". Create it with set_variable first.`);
      const { nodes, notFound } = findNodes(args.nodeIds);
      if (nodes.length === 0) return { bound: 0, notFound, recoloured: 0 };
      setTag(nodes, `token.${args.property}`, args.name ?? "");
      if (!args.name) return { bound: nodes.length, notFound, recoloured: 0 };
      const ids = new Set(nodes.map((n) => String(n.nodeId)));
      const after = scan();
      return {
        bound: nodes.length,
        notFound,
        recoloured: recolour(after, (b) => b.prop === args.property && ids.has(String(b.node.nodeId))),
      };
    });
  }

  if (args.op === "mode") {
    return keepSelection((): ModeResult => {
      const s = scan();
      if (args.mode !== null && !s.modes.includes(args.mode))
        throw new Error(`No mode "${args.mode}". Modes: ${s.modes.join(", ")}`);
      let nodes: Sdk[] = [];
      let notFound: string[] = [];
      if (args.nodeIds?.length) {
        ({ nodes, notFound } = findNodes(args.nodeIds));
        setTag(nodes, "token.mode", args.mode ?? "");
      } else {
        if (args.mode === null) throw new Error("The document always has a mode: name one");
        const g = ensureGroup(s);
        if (!tag(g, "token.modes")) setModes(s, s.modes);
        setTag([g], "token.mode", args.mode);
      }
      const after = scan();
      if (!args.nodeIds?.length) relabel(after);
      return { mode: args.mode, nodes: nodes.length, notFound, recoloured: recolour(after) };
    });
  }

  if (args.op === "edit") {
    const { Dialog, DialogResult } = require("/dialog.js") as Sdk;
    const s = scan();
    const names = [...s.swatches.keys()].filter((n) => !args.prefix || n.startsWith(args.prefix));
    if (names.length === 0 && args.prefix) throw new Error(`No tokens start with "${args.prefix}"`);
    const dlg = Dialog.create(`Colour tokens — ${doc.title}`);
    dlg.initialWidth = 240 + 150 * s.modes.length;
    dlg.isResizable = true;
    const col = dlg.addColumn();
    const theme = col.addGroup().addButtonSet("Document mode", s.modes, Math.max(0, s.modes.indexOf(s.mode)));
    const table = col.addGroup();
    // one ColumnStack per row, so a token's name and its swatches share one row height
    // the last column: a "delete" box per token
    const row = (
      label: (g: Sdk) => Sdk,
      cell: (g: Sdk, mode: string) => Sdk,
      last: (g: Sdk) => Sdk,
    ): Sdk[] => {
      const st = table.addColumnStack();
      const first = label(st.addColumn().addGroup());
      const cells = s.modes.map((m) => cell(st.addColumn().addGroup(), m));
      return [first, ...cells, last(st.addColumn().addGroup())];
    };
    const text = (t: string) => (g: Sdk) => g.addStaticText(null, t).setIsFullWidth(true);
    row(text("Token"), (g, m) => g.addStaticText(null, m).setIsFullWidth(true), text("Delete"));
    const start = new Map<string, string>();
    const pickers: [string, string, Sdk][] = [];
    const deletes: [string, Sdk][] = [];
    for (const name of names) {
      const cells = row(
        text(name),
        (g, m) => {
          const sw = swatchFor(s, name, m);
          const c = sw.brushFillDescriptor.fill.colour;
          start.set(`${name}\n${m}`, hexOf(c));
          return g.addColourPicker(null, c).setIsFullWidth(true);
        },
        (g) => g.addCheckBox(null, false),
      );
      s.modes.forEach((m, i) => {
        pickers.push([name, m, cells[i + 1]]);
      });
      deletes.push([name, cells[cells.length - 1]]);
    }
    // a row for a new token: a name and a colour per mode
    const grey = parse("#808080");
    const fresh = row(
      (g) => g.addTextBox(null, args.prefix ?? ""),
      (g) => g.addColourPicker(null, grey).setIsFullWidth(true),
      text("(new)"),
    );
    // layers that keep their own theme: without this list a theme switch looks broken
    const pinned: [Sdk, string, Sdk][] = [];
    if (s.overrides.length) {
      const choices = ["Document", ...s.modes];
      const g = col.addGroup("Layers with their own theme");
      for (const n of s.overrides) {
        const own = tag(n, "token.mode");
        const name = String(n.description ?? "") || "(layer)";
        pinned.push([n, own, g.addButtonSet(name, choices, Math.max(0, choices.indexOf(own)))]);
      }
    }
    let r: Sdk;
    try {
      r = dlg.runModal();
    } catch (error) {
      // closed with the window's own button
      if (/ABORTED/.test(String((error as Error)?.message ?? error)))
        return { ok: false, mode: s.mode, changed: [], created: [], deleted: [], layers: [], recoloured: 0 };
      throw error;
    }
    if ((r?.value ?? r) !== DialogResult.Ok.value)
      return { ok: false, mode: s.mode, changed: [], created: [], deleted: [], layers: [], recoloured: 0 };
    return keepSelection((): EditResult => {
      const changed: EditResult["changed"] = [];
      const doomed = deletes.filter(([, box]) => box.value === true).map(([name]) => name);
      const deleted = doomed.length ? removeTokens(s, doomed).deleted : [];
      const created: string[] = [];
      const newName = String(fresh[0]?.text ?? "").trim();
      if (newName && newName !== (args.prefix ?? "") && !s.swatches.has(newName)) {
        if (!s.group || !tag(s.group, "token.modes")) setModes(s, s.modes);
        s.modes.forEach((m, i) => {
          const c = fresh[i + 1]?.value ?? grey;
          setValue(s, newName, m, c);
          changed.push({ name: newName, mode: m, value: hexOf(c) });
        });
        created.push(newName);
      }
      for (const [name, m, p] of pickers) {
        if (deleted.includes(name)) continue;
        const c = p.value;
        if (!c) continue;
        const v = hexOf(c);
        if (v === start.get(`${name}\n${m}`)) continue;
        setValue(s, name, m, c);
        changed.push({ name, mode: m, value: v });
      }
      const layers: EditResult["layers"] = [];
      for (const [n, own, set] of pinned) {
        const picked = set.selectedIndex > 0 ? (s.modes[set.selectedIndex - 1] ?? own) : "";
        if (picked === own) continue;
        setTag([n], "token.mode", picked);
        layers.push({ id: String(n.nodeId), name: String(n.description ?? ""), mode: picked || null });
      }
      const mode = s.modes[theme.selectedIndex] ?? s.mode;
      if (mode !== s.mode) {
        const g = ensureGroup(s);
        if (!tag(g, "token.modes")) setModes(s, s.modes);
        setTag([g], "token.mode", mode);
      }
      const after = scan();
      if (mode !== s.mode || deleted.length || created.length) relabel(after);
      const recoloured = changed.length || layers.length || mode !== s.mode ? recolour(after) : 0;
      return { ok: true, mode, changed, created, deleted, layers, recoloured };
    });
  }

  // op === "sync": marks the Tokens group with the sync id, then — when starting —
  // keeps a timer running inside Affinity. execute_script does not return while a
  // timer is alive, so the caller must not wait for this call. The timer stops
  // itself when the mark changes (a newer sync or a stop) or the document closes.
  const s0 = scan();
  if (!s0.group && !args.syncId) return { marked: 0 };
  const g0 = keepSelection(() => ensureGroup(s0));
  setTag([g0], "token.sync", args.syncId ?? "");
  const syncId = args.syncId;
  if (!syncId) return { marked: 1 };

  const timers = require("/timers.js") as Sdk;
  const sessionUuid = doc.sessionUuid;
  const lastValue = new Map<string, string>();
  const lastSource = new Map<string, string>();
  let first = true;
  let timer: Sdk = null;
  const tick = () => {
    const live = [...Document.all].find((d: Sdk) => d.sessionUuid === sessionUuid);
    const s = live ? scan() : null;
    if (!s?.group || tag(s.group, "token.sync") !== syncId) {
      timer?.cancel();
      return;
    }
    const changed = new Set<string>();
    for (const [name, per] of s.swatches)
      for (const [m, sw] of per) {
        const k = `${name}\n${m}`;
        const v = hex(sw.brushFillDescriptor);
        if (!v) continue;
        if (first || lastValue.get(k) !== v) changed.add(String(sw.nodeId));
        lastValue.set(k, v);
      }
    const update: Bound[] = [];
    const detach: Record<"fill" | "stroke", Sdk[]> = { fill: [], stroke: [] };
    for (const b of s.bound) {
      const sw = swatchFor(s, b.name, b.mode);
      if (!sw) continue;
      const id = `${b.prop}\n${String(b.node.nodeId)}`;
      const source = String(sw.nodeId);
      const moved = lastSource.get(id) !== source;
      lastSource.set(id, source);
      if (hex(paint(b.node, b.prop)) === hex(sw.brushFillDescriptor)) continue;
      // its swatch changed, or it now takes its colour from another one (mode switch): follow;
      // otherwise the layer was recoloured by hand: unbind it, as Figma does
      if (first || moved || changed.has(source)) update.push(b);
      else detach[b.prop].push(b.node);
    }
    if (update.length || detach.fill.length || detach.stroke.length)
      keepSelection(() => {
        const set = new Set(update);
        if (update.length) recolour(s, (b) => set.has(b));
        setTag(detach.fill, "token.fill", "");
        setTag(detach.stroke, "token.stroke", "");
      });
    first = false;
  };
  tick();
  timer = timers.setInterval(args.intervalMs ?? 1000, () => {
    try {
      tick();
    } catch {
      timer?.cancel();
    }
  });
  return { marked: 1 };
}
