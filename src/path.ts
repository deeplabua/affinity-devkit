/**
 * SVG path data as cubic Béziers: every command (arcs included) becomes curves with
 * absolute coordinates, so shapes can be measured, displaced and written back as M/C/Z.
 */

export type Point = [number, number];
/** start, two controls, end */
export type Cubic = [Point, Point, Point, Point];
export interface Subpath {
  segments: Cubic[];
  closed: boolean;
}
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

const ARGS: Record<string, number> = { M: 2, L: 2, H: 1, V: 1, C: 6, S: 4, Q: 4, T: 2, A: 7, Z: 0 };

export const mix = (a: Point, b: Point, t: number): Point => [
  a[0] + (b[0] - a[0]) * t,
  a[1] + (b[1] - a[1]) * t,
];
const line = (a: Point, b: Point): Cubic => [a, mix(a, b, 1 / 3), mix(a, b, 2 / 3), b];

/** Reads path data; throws a message that says where it went wrong. */
export function parsePath(d: string): Subpath[] {
  const out: Subpath[] = [];
  let at = 0;
  const skip = () => {
    while (at < d.length && /[\s,]/.test(d.charAt(at))) at++;
  };
  const bad = (what: string) => new Error(`path data: ${what} at character ${at + 1}`);
  const number = (flag: boolean): number => {
    skip();
    // arc flags may be written without a separator: "a5 5 0 0110 10"
    const m = (flag ? /^[01]/ : /^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/i).exec(d.slice(at, at + 40));
    if (!m) throw bad(flag ? "expected an arc flag (0 or 1)" : "expected a number");
    at += m[0].length;
    return Number(m[0]);
  };

  let current: Subpath | null = null;
  let p: Point = [0, 0];
  let start: Point = [0, 0];
  let control: Point | null = null;
  let last = "";
  let command = "";
  const push = (segment: Cubic) => {
    if (!current) {
      current = { segments: [], closed: false };
      out.push(current);
    }
    current.segments.push(segment);
    p = segment[3];
  };

  for (skip(); at < d.length; skip()) {
    const letter = /[a-z]/i.exec(d.charAt(at))?.[0];
    if (letter) {
      if (!(letter.toUpperCase() in ARGS)) throw bad(`unknown command "${letter}"`);
      command = letter;
      at++;
    } else if (!command || command.toUpperCase() === "Z") throw bad("expected a command");
    const op = command.toUpperCase();
    if (out.length === 0 && !current && op !== "M" && last === "") throw bad("must start with M");
    const relative = command !== op;
    const n: number[] = [];
    for (let i = 0; i < (ARGS[op] as number); i++) n.push(number(op === "A" && (i === 3 || i === 4)));
    const abs = (i: number): Point => [
      (n[i] as number) + (relative ? p[0] : 0),
      (n[i + 1] as number) + (relative ? p[1] : 0),
    ];
    const reflected = (kinds: string): Point =>
      control && kinds.includes(last) ? [2 * p[0] - control[0], 2 * p[1] - control[1]] : p;
    let next: Point | null = null;
    if (op === "M") {
      p = abs(0);
      start = p;
      current = null;
      command = relative ? "l" : "L";
    } else if (op === "L") push(line(p, abs(0)));
    else if (op === "H") push(line(p, [(n[0] as number) + (relative ? p[0] : 0), p[1]]));
    else if (op === "V") push(line(p, [p[0], (n[0] as number) + (relative ? p[1] : 0)]));
    else if (op === "C" || op === "S") {
      const c1 = op === "C" ? abs(0) : reflected("CS");
      const c2 = abs(op === "C" ? 2 : 0);
      next = c2;
      push([p, c1, c2, abs(op === "C" ? 4 : 2)]);
    } else if (op === "Q" || op === "T") {
      const q = op === "Q" ? abs(0) : reflected("QT");
      const end = abs(op === "Q" ? 2 : 0);
      next = q;
      push([p, mix(p, q, 2 / 3), mix(end, q, 2 / 3), end]);
    } else if (op === "A") {
      const [rx, ry, turn, large, sweep] = n as [number, number, number, number, number];
      for (const segment of arc(p, abs(5), Math.abs(rx), Math.abs(ry), turn, !!large, !!sweep)) push(segment);
    } else if (op === "Z") {
      const open = current as Subpath | null;
      if (open) {
        if (Math.hypot(p[0] - start[0], p[1] - start[1]) > 1e-3) push(line(p, start));
        open.closed = true;
      }
      p = start;
      current = null;
    }
    control = next;
    last = op;
  }
  return out;
}

/** An SVG elliptical arc as cubics (the endpoint form of the SVG specification, F.6). */
function arc(
  from: Point,
  to: Point,
  rx0: number,
  ry0: number,
  degrees: number,
  large: boolean,
  sweep: boolean,
): Cubic[] {
  if (from[0] === to[0] && from[1] === to[1]) return [];
  if (rx0 === 0 || ry0 === 0) return [line(from, to)];
  const phi = (degrees * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (from[0] - to[0]) / 2;
  const dy = (from[1] - to[1]) / 2;
  const x1 = cos * dx + sin * dy;
  const y1 = -sin * dx + cos * dy;
  const grow = Math.max(1, Math.sqrt((x1 / rx0) ** 2 + (y1 / ry0) ** 2));
  const rx = rx0 * grow;
  const ry = ry0 * grow;
  const under = (rx * ry) ** 2 - (rx * y1) ** 2 - (ry * x1) ** 2;
  const k =
    (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, under) / ((rx * y1) ** 2 + (ry * x1) ** 2 || 1));
  const cx1 = (k * rx * y1) / ry;
  const cy1 = (-k * ry * x1) / rx;
  const cx = cos * cx1 - sin * cy1 + (from[0] + to[0]) / 2;
  const cy = sin * cx1 + cos * cy1 + (from[1] + to[1]) / 2;
  const a0 = Math.atan2((y1 - cy1) / ry, (x1 - cx1) / rx);
  let turn = Math.atan2((-y1 - cy1) / ry, (-x1 - cx1) / rx) - a0;
  if (sweep && turn < 0) turn += 2 * Math.PI;
  if (!sweep && turn > 0) turn -= 2 * Math.PI;
  const parts = Math.max(1, Math.ceil(Math.abs(turn) / (Math.PI / 2) - 1e-9));
  const step = turn / parts;
  const h = (4 / 3) * Math.tan(step / 4);
  const place = (x: number, y: number): Point => [
    cx + cos * rx * x - sin * ry * y,
    cy + sin * rx * x + cos * ry * y,
  ];
  return Array.from({ length: parts }, (_, i) => {
    const a = a0 + i * step;
    const b = a + step;
    return [
      i === 0 ? from : place(Math.cos(a), Math.sin(a)),
      place(Math.cos(a) - h * Math.sin(a), Math.sin(a) + h * Math.cos(a)),
      place(Math.cos(b) + h * Math.sin(b), Math.sin(b) - h * Math.cos(b)),
      i === parts - 1 ? to : place(Math.cos(b), Math.sin(b)),
    ];
  });
}

const round = (v: number) => String(Math.round(v * 1000) / 1000);

/** Path data with absolute M, C and Z only. */
export function pathData(subpaths: Subpath[]): string {
  return subpaths
    .filter((s) => s.segments.length > 0)
    .map(
      ({ segments, closed }) =>
        `M${(segments[0] as Cubic)[0].map(round).join(" ")}` +
        segments.map(([, a, b, c]) => `C${[...a, ...b, ...c].map(round).join(" ")}`).join("") +
        (closed ? "Z" : ""),
    )
    .join("");
}

export function cubicAt([a, b, c, d]: Cubic, t: number): Point {
  const ab = mix(a, b, t);
  const bc = mix(b, c, t);
  const cd = mix(c, d, t);
  return mix(mix(ab, bc, t), mix(bc, cd, t), t);
}

export function cubicLength(c: Cubic): number {
  let length = 0;
  let p = c[0];
  for (let i = 1; i <= 8; i++) {
    const q = cubicAt(c, i / 8);
    length += Math.hypot(q[0] - p[0], q[1] - p[1]);
    p = q;
  }
  return length;
}

export const subpathLength = (s: Subpath) => s.segments.reduce((sum, c) => sum + cubicLength(c), 0);

/** The box around the curves (sampled; close enough for gradients and rotation). */
export function pathBox(subpaths: Subpath[]): Box {
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const { segments } of subpaths)
    for (const c of segments)
      for (let i = 0; i <= 16; i++) {
        const [x, y] = cubicAt(c, i / 16);
        x0 = Math.min(x0, x);
        y0 = Math.min(y0, y);
        x1 = Math.max(x1, x);
        y1 = Math.max(y1, y);
      }
  return x1 < x0 ? { x: 0, y: 0, width: 0, height: 0 } : { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

const K = 0.5523;

export function ellipsePath({ x, y, width, height }: Box): Subpath {
  const [rx, ry] = [width / 2, height / 2];
  const [cx, cy] = [x + rx, y + ry];
  const at = (u: number, v: number): Point => [cx + u * rx, cy + v * ry];
  return {
    closed: true,
    segments: [
      [at(-1, 0), at(-1, -K), at(-K, -1), at(0, -1)],
      [at(0, -1), at(K, -1), at(1, -K), at(1, 0)],
      [at(1, 0), at(1, K), at(K, 1), at(0, 1)],
      [at(0, 1), at(-K, 1), at(-1, K), at(-1, 0)],
    ],
  };
}

/** radii: top-left, top-right, bottom-right, bottom-left */
export function rectPath({ x, y, width, height }: Box, radii: readonly number[] = [0, 0, 0, 0]): Subpath {
  // radii that do not fit shrink together, as in CSS
  const [a = 0, b = 0, c = 0, d = 0] = radii;
  const fit = Math.min(1, width / Math.max(a + b, d + c, 1e-9), height / Math.max(a + d, b + c, 1e-9));
  const [tl, tr, br, bl] = [a * fit, b * fit, c * fit, d * fit];
  const [r, bt] = [x + width, y + height];
  const segments: Cubic[] = [];
  const side = (p: Point, q: Point) => {
    if (Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6) segments.push(line(p, q));
  };
  const corner = (p: Point, tip: Point, q: Point) => {
    if (Math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-6) segments.push([p, mix(p, tip, K), mix(q, tip, K), q]);
  };
  side([x + tl, y], [r - tr, y]);
  corner([r - tr, y], [r, y], [r, y + tr]);
  side([r, y + tr], [r, bt - br]);
  corner([r, bt - br], [r, bt], [r - br, bt]);
  side([r - br, bt], [x + bl, bt]);
  corner([x + bl, bt], [x, bt], [x, bt - bl]);
  side([x, bt - bl], [x, y + tl]);
  corner([x, y + tl], [x, y], [x + tl, y]);
  return { segments, closed: true };
}
