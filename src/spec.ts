/**
 * A design described as plain JSON, built into an Affinity document by
 * buildSpecScript (spec-build-script.ts). Coordinates are absolute, in pixels,
 * with y going down — the same as Figma's absoluteBoundingBox.
 */

/** RGBA, each 0–1 */
export type Rgba = [number, number, number, number];

export type Paint =
  /** token: the name of a colour token (see token-scripts.ts) the paint is bound to */
  | { type: "solid"; color: Rgba; token?: string }
  | {
      type: "linear" | "radial";
      stops: { position: number; color: Rgba }[];
      /** gradient handles, absolute */
      from: [number, number];
      to: [number, number];
      /** radial: the end of the second axis; linear: ignored */
      edge?: [number, number];
    }
  | {
      type: "image";
      /** a file Affinity may read: scripts reach only the Desktop */
      path: string;
      scaleMode: "fill" | "fit" | "tile" | "stretch";
      /** stored pixels (0–1) → upright image (0–1), when they differ (orientation.ts) */
      upright?: [number, number, number, number, number, number];
      /** the box the paint covers, absolute */
      box: { x: number; y: number; width: number; height: number };
      /** stretch: box space (0–1) → image space (0–1), as Figma's imageTransform */
      crop?: [[number, number, number], [number, number, number]];
    };

export interface Stroke {
  paint: Paint;
  weight: number;
  align: "center" | "inside" | "outside";
  cap?: "butt" | "round" | "square";
  join?: "miter" | "round" | "bevel";
  dash?: number[];
  /** thickness along the line, 0–1 of the weight, at equal steps from start to end */
  pressure?: number[];
}

export interface Shadow {
  type: "drop" | "inner";
  color: Rgba;
  offset: [number, number];
  radius: number;
  spread?: number;
}

export interface TextRun {
  text: string;
  fontFamily: string;
  /** 100–900 */
  fontWeight: number;
  italic?: boolean;
  fontSize: number;
  color?: Rgba;
  /** colour token of the run; the text layer is bound when all its runs share one */
  colorToken?: string;
  letterSpacing?: number;
  underline?: boolean;
  strike?: boolean;
}

export interface SpecBase {
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  opacity?: number;
  hidden?: boolean;
  /**
   * applied after building, to the node and its children:
   * x' = a·x + b·y + c, y' = d·x + e·y + f — the node itself is described unrotated
   */
  transform?: [number, number, number, number, number, number];
  shadows?: Shadow[];
  /** blurs the node itself (Figma layer blur) */
  blur?: number;
  /**
   * blurs what lies behind the node, inside its outline (Figma background blur): a live
   * Gaussian blur filter placed under the node, masked by a copy of its shape
   */
  backgroundBlur?: number;
  /** colour mode (theme) of this node and everything in it, e.g. "Dark" (tag token.mode) */
  tokenMode?: string;
  /** how the node mixes with what lies below: a key of Affinity's BlendMode, e.g. "Multiply" */
  blendMode?: string;
  /** stippled edges: the intensity of a live Diffuse filter on the node, 0–1 */
  grain?: number;
  /** for drawing-style.ts, not for the builder: width of the outline a style adds, 0 for none */
  outline?: number;
  /** for drawing-style.ts: false keeps the style off this node and its children */
  styled?: boolean;
}

export interface SpecShape extends SpecBase {
  kind: "rect" | "ellipse";
  fill?: Paint;
  stroke?: Stroke;
  /** corner radii: top-left, top-right, bottom-right, bottom-left */
  radius?: [number, number, number, number];
  /** children are clipped to this shape (a Figma frame that clips content) */
  children?: SpecNode[];
}

export interface SpecPath extends SpecBase {
  kind: "path";
  /** SVG path data (M L C Q Z), absolute coordinates */
  paths: { d: string; evenOdd?: boolean }[];
  fill?: Paint;
  stroke?: Stroke;
  /** children are clipped to the path */
  children?: SpecNode[];
}

/** Many brush lines in one group; a compact form for drawings computed from a photo. */
export interface SpecStrokes extends SpecBase {
  kind: "strokes";
  strokes: BrushLine[];
}

export interface BrushLine {
  /** x, y, x, y… of the points the line passes through, smoothly */
  points: number[];
  weight: number;
  color: Rgba;
  /** thickness along the line, 0–1 */
  pressure: number[];
}

export interface SpecText extends SpecBase {
  kind: "text";
  runs: TextRun[];
  align: "left" | "center" | "right" | "justify";
  /** line height in px; absent = automatic */
  lineHeight?: number;
  /** "point": the box follows the text; "area": wraps inside width */
  mode: "point" | "area";
  /** absolute y of the first baseline (point text); estimated from the font when absent */
  baseline?: number;
  verticalAlign?: "top" | "center" | "bottom";
}

export interface SpecGroup extends SpecBase {
  kind: "group";
  children: SpecNode[];
}

export type SpecNode = SpecShape | SpecPath | SpecText | SpecGroup | SpecStrokes;

export interface SpecDocument {
  title: string;
  width: number;
  height: number;
  /** background of the page; transparent when absent */
  background?: Rgba;
  /** top-level frames, each an artboard-like group */
  children: SpecNode[];
  /**
   * colour tokens: built as a table of swatches in a "Tokens" group beside the page, a row
   * per token and a column per mode (see token-scripts.ts)
   */
  tokens?: { name: string; values: Record<string, Rgba> }[];
  /** the modes, in column order; default: the modes named in tokens */
  tokenModes?: string[];
  /** the document's mode; default: the first */
  tokenMode?: string;
}
