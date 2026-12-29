import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { applyStyle } from "./drawing-style.js";
import { jpegOrientation, uprightPixels } from "./orientation.js";
import { parsePath, pathBox, pathData } from "./path.js";
import { photoStrokes } from "./photo-strokes.js";
import type { SpecGroup, SpecNode, SpecPath, SpecShape, SpecStrokes, SpecText } from "./spec.js";
import { type SpecError, toSpecNodes } from "./spec-input.js";

const colors = {
  palette: { red: "#ff0000" },
  tokens: { "bg/card": "#102030", red: "#00ff00" },
  modes: { "bg/card": { Light: "#ffffff", Dark: "#102030" } },
};
const one = <T extends SpecNode>(node: unknown) => toSpecNodes([node], colors)[0] as T;
const round = (o: object) =>
  Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Math.round(v * 10) / 10]));

describe("path data", () => {
  it("turns every command into absolute cubics", () => {
    expect(pathData(parsePath("m10 10h10v10H10z"))).toBe(
      "M10 10C13.333 10 16.667 10 20 10C20 13.333 20 16.667 20 20C16.667 20 13.333 20 10 20" +
        "C10 16.667 10 13.333 10 10Z",
    );
    // reflected controls: S after C, T after Q
    expect(pathData(parsePath("M0 0C0 10 10 10 10 0S20 -10 20 0"))).toContain("C10 -10 20 -10 20 0");
    expect(pathBox(parsePath("M0 0Q5 10 10 0T20 0"))).toMatchObject({ x: 0, y: -5, height: 10 });
  });

  it("reads arcs, also with packed flags", () => {
    const circle = { x: 0, y: 0, width: 10, height: 10 };
    expect(round(pathBox(parsePath("M0 5A5 5 0 1 1 10 5A5 5 0 1 1 0 5Z")))).toEqual(circle);
    expect(round(pathBox(parsePath("M0 5a5 5 0 0110 0a5 5 0 01-10 0Z")))).toEqual(circle);
    // radii too small for the distance grow
    expect(round(pathBox(parsePath("M0 5A1 1 0 0 1 10 5")))).toEqual({ x: 0, y: 0, width: 10, height: 5 });
  });

  it("goes on from the start of a closed subpath, and says where data is wrong", () => {
    expect(parsePath("M5 5L10 5L10 10Zl0 -5")[1]?.segments[0]?.[0]).toEqual([5, 5]);
    expect(() => parsePath("M0 0 X")).toThrow('unknown command "X" at character 6');
    expect(() => parsePath("M0 0L5")).toThrow("expected a number");
    expect(() => parsePath("L5 5")).toThrow("must start with M");
  });
});

describe("the public spec", () => {
  it("binds $names to tokens, but not to the style's palette", () => {
    const n = one<SpecShape>({
      type: "rect",
      x: 0,
      y: 0,
      width: 10,
      height: 10,
      fill: "$bg/card",
      stroke: { color: "$red", width: 2 },
      radius: 4,
    });
    expect(n.fill).toMatchObject({ type: "solid", token: "bg/card" });
    expect(n.stroke?.paint).toEqual({ type: "solid", color: [1, 0, 0, 1] });
    expect(n.radius).toEqual([4, 4, 4, 4]);
  });

  it("uses a token's value in the node's own mode", () => {
    const g = one<SpecGroup>({
      type: "group",
      theme_mode: "Light",
      children: [{ type: "text", x: 0, y: 0, text: "Hi", fill: "$bg/card" }],
    });
    expect((g.children[0] as SpecText).runs[0]).toMatchObject({ color: [1, 1, 1, 1], colorToken: "bg/card" });
  });

  it("lays a CSS gradient angle over the box", () => {
    const n = one<SpecPath>({
      type: "path",
      d: "M0 0H100V50H0Z",
      fill: {
        type: "linear",
        angle: 90,
        stops: [
          { position: 0, color: "#000" },
          { position: 1, color: "#fff" },
        ],
      },
    });
    const { from, to } = n.fill as { from: number[]; to: number[] };
    expect([...from, ...to].map(Math.round)).toEqual([0, 25, 100, 25]);
  });

  it("takes the examples of the README and the skills", () => {
    for (const file of [
      "README.md",
      "skills/affinity-generate-design/SKILL.md",
      "skills/affinity-draw/SKILL.md",
    ]) {
      const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
      const scenes = [...source.matchAll(/```json\n([\s\S]*?)```/g)]
        .map((m) => JSON.parse(m[1] as string))
        .filter((j) => j.nodes);
      expect(scenes).toHaveLength(1);
      const [{ nodes, tokens = {}, style }] = scenes;
      const shown = Object.fromEntries(
        Object.entries(tokens).map(([k, v]) => [
          k,
          typeof v === "string" ? v : Object.values(v as object)[0],
        ]),
      );
      expect(toSpecNodes(nodes, { palette: style?.palette ?? {}, tokens: shown })).toHaveLength(nodes.length);
    }
  });

  it("rotates about the centre", () => {
    const t = one<SpecShape>({ type: "rect", x: 10, y: 10, width: 20, height: 10, rotation: 90 })
      .transform as number[];
    const [a, b, c, d, e, f] = t as [number, number, number, number, number, number];
    // the top-left corner goes to the top right
    expect([a * 10 + b * 10 + c, d * 10 + e * 10 + f].map(Math.round)).toEqual([25, 5]);
  });

  it("reports every mistake at once, with names and places", () => {
    let issues: string[] = [];
    try {
      toSpecNodes(
        [
          { type: "rect", name: "Bad", x: 0, fill: "$nope" },
          {
            type: "group",
            children: [
              { type: "text", x: 0, y: 0, txt: "a" },
              { type: "path", d: "M0 0", radius: 3 },
            ],
          },
          { type: "ellipse", x: 0, y: 0, width: 1, height: 1, fill: "red" },
        ],
        colors,
      );
    } catch (error) {
      issues = (error as SpecError).issues;
    }
    const all = issues.join("\n");
    expect(all).toContain('nodes[0] "Bad": a rect needs y, width, height');
    expect(all).toContain('no token or palette colour "nope" (there are: red, bg/card, red)');
    expect(all).toMatch(/nodes\[1\]\.children\[0\]: .*txt/);
    expect(all).toContain("nodes[1].children[1]: radius does not apply to a path");
    expect(all).toContain("nodes[1].children[1]: path data: nothing to draw");
    expect(all).toContain('nodes[2]: fill: "red" is neither');
  });
});

describe("drawing styles", () => {
  const scene = { width: 1000, height: 1000 };
  const shape = {
    type: "ellipse",
    name: "Head",
    x: 100,
    y: 100,
    width: 400,
    height: 400,
    fill: "$bg/card",
    opacity: 0.5,
    children: [
      { type: "rect", name: "shade", x: 100, y: 400, width: 400, height: 100, fill: "#000" },
      { type: "ellipse", name: "eye", x: 200, y: 200, width: 40, height: 40, fill: "#fff", outline: 4 },
    ],
  };

  it("ink puts an outline over the shape and grain on what is clipped in it", () => {
    const [g] = applyStyle([one(shape)], { name: "ink" }, scene) as [SpecGroup];
    expect(g).toMatchObject({ kind: "group", name: "Head", opacity: 0.5 });
    const [fill, ink] = g.children as [SpecShape, SpecGroup];
    expect(fill).toMatchObject({ kind: "ellipse", fill: { token: "bg/card" } });
    expect(fill.opacity).toBeUndefined();
    expect(fill.children?.[0]).toMatchObject({ name: "shade", grain: 0.03 });
    // an outline width makes a clipped shape an object of its own
    expect(fill.children?.[1]).toMatchObject({ kind: "group", name: "eye" });
    const [line, dry] = ink.children as [SpecPath, SpecStrokes];
    expect(line.stroke?.weight).toBe(12);
    const pressure = line.stroke?.pressure as number[];
    expect(pressure.at(-1)).toBe(pressure[0]);
    expect(dry).toMatchObject({ kind: "strokes", blendMode: "Erase" });
  });

  it("leaves flat scenes, text and styled: false alone, and repeats itself exactly", () => {
    const nodes = [one(shape)];
    expect(applyStyle(nodes, { name: "flat" }, scene)).toEqual(nodes);
    const plain = [one({ ...shape, styled: false }), one({ type: "text", x: 0, y: 0, text: "a" })];
    expect(applyStyle(plain, { name: "ink", wobble: 1 }, scene)).toEqual(plain);
    const draw = () => applyStyle(nodes, { name: "ink", wobble: 1 }, scene);
    expect(draw()).toEqual(draw());
  });

  it("wobble moves a straight edge a little and keeps it smooth", () => {
    const rect = one({ type: "rect", x: 0, y: 0, width: 900, height: 900, fill: "#fff" });
    const [n] = applyStyle([rect], { name: "flat", wobble: 1 }, scene) as [SpecPath];
    const [s] = parsePath(n.paths[0]?.d ?? "");
    const top = (s?.segments ?? []).filter((c) => c.every(([, y]) => Math.abs(y) < 5)).slice(0, -1);
    expect(top.length).toBeGreaterThan(5);
    expect(top.some(([, , , [, y]]) => Math.abs(y) > 0.2)).toBe(true);
    for (let i = 1; i < top.length; i++) {
      const [, , before, joint] = top[i - 1] as [number, number][] as [
        [number, number],
        [number, number],
        [number, number],
        [number, number],
      ];
      const after = (top[i] as [number, number][])[1] as [number, number];
      const turn =
        Math.atan2(after[1] - joint[1], after[0] - joint[0]) -
        Math.atan2(joint[1] - before[1], joint[0] - before[0]);
      expect(Math.abs(turn)).toBeLessThan(0.01);
    }
  });
});

describe("photos", () => {
  const size = 64;
  const data = Buffer.alloc(size * size * 4, 255);
  // dark on the left, light on the right
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) data.fill(x * 4, (y * size + x) * 4, (y * size + x) * 4 + 3);
  const photo = { width: size, height: size, data };
  const draw = (style: "engraving" | "pencil" | "oil", more = {}) =>
    photoStrokes(photo, { style, width: 128, height: 128, ...more });
  const lines = (nodes: SpecNode[]) => nodes.flatMap((n) => (n.kind === "strokes" ? n.strokes : []));

  it("draws in each style, with more ink where the photo is dark", () => {
    for (const style of ["engraving", "pencil", "oil"] as const) {
      const strokes = lines(draw(style));
      expect(strokes.length).toBeGreaterThan(20);
      for (const s of strokes) {
        expect(s.points.length).toBeGreaterThanOrEqual(4);
        expect(s.pressure.length).toBe(s.points.length / 2);
      }
    }
    const ink = (from: number, to: number) =>
      lines(draw("engraving"))
        .filter((s) => (s.points[0] as number) >= from && (s.points[0] as number) < to)
        .reduce((sum, s) => sum + s.points.length * Math.max(...s.pressure), 0);
    expect(ink(0, 64)).toBeGreaterThan(ink(64, 128) * 1.5);
  });

  it("stays inside the outline", () => {
    const outline = [
      [0, 0],
      [0.5, 0],
      [0.5, 1],
      [0, 1],
    ];
    const xs = lines(draw("engraving", { outline })).flatMap((s) => s.points.filter((_, i) => i % 2 === 0));
    expect(Math.max(...xs)).toBeLessThanOrEqual(64);
  });

  it("turns a phone's photo upright", () => {
    const exif = Buffer.from(
      `ffd8ffe10022${Buffer.from("Exif\0\0MM\0*\0\0\0\x08", "latin1").toString("hex")}0001011200030000000100060000ffda`,
      "hex",
    );
    expect(jpegOrientation(exif)).toBe(6);
    expect(jpegOrientation(Buffer.from("89504e47", "hex"))).toBe(1);
    // 2×1, red then blue; 6 = turn clockwise: red on top
    const wide = { width: 2, height: 1, data: Buffer.from("ff0000ff0000ffff", "hex") };
    const tall = uprightPixels(wide, 6);
    expect([tall.width, tall.height, tall.data.toString("hex")]).toEqual([1, 2, "ff0000ff0000ffff"]);
  });
});
