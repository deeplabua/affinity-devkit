import { describe, expect, it } from "vitest";
import { annotateTransforms, type FigmaVariables, figmaPageToSpec } from "./figma-import.js";

const variables: FigmaVariables = {
  collections: [
    {
      id: "C1",
      name: "tokens",
      modes: [
        { id: "m0", name: "Dark" },
        { id: "m1", name: "Light" },
      ],
      defaultModeId: "m0",
    },
    { id: "C2", name: "brand", modes: [{ id: "b0", name: "Mode 1" }] },
  ],
  variables: [
    {
      id: "V1",
      name: "bg/window",
      type: "COLOR",
      collection: "C1",
      values: { m0: [0, 0, 0, 1], m1: [1, 1, 1, 1] },
    },
    { id: "V2", name: "brand/primary", type: "COLOR", collection: "C2", values: { b0: [0, 0.5, 1, 1] } },
  ],
};

const rect = (id: string, x: number, color: number[], extra: Record<string, unknown> = {}) => ({
  id,
  name: id,
  type: "RECTANGLE",
  visible: true,
  absoluteBoundingBox: { x, y: 0, width: 10, height: 10 },
  relativeTransform: [
    [1, 0, x],
    [0, 1, 0],
  ],
  size: { x: 10, y: 10 },
  fills: [
    {
      type: "SOLID",
      color: { r: color[0], g: color[1], b: color[2], a: 1 },
      boundVariables: { color: { type: "VARIABLE_ALIAS", id: extra.variable ?? "V1" } },
      ...(extra.opacity ? { opacity: extra.opacity } : {}),
    },
  ],
});

const frame = (id: string, x: number, mode: string, children: unknown[]) => ({
  id,
  name: id,
  type: "GROUP",
  visible: true,
  absoluteBoundingBox: { x, y: 0, width: 100, height: 10 },
  relativeTransform: [
    [1, 0, x],
    [0, 1, 0],
  ],
  size: { x: 100, y: 10 },
  explicitVariableModes: { C1: mode },
  children,
});

function convert(children: unknown[]) {
  const page = { id: "0:1", name: "Page", type: "CANVAS", children };
  annotateTransforms(page);
  return figmaPageToSpec(page, { variables });
}

describe("Figma colour variables", () => {
  it("binds paints to tokens in the mode in effect, and frames keep their explicit mode", () => {
    const { spec, stats } = convert([
      rect("dark", 0, [0, 0, 0]),
      rect("brand", 40, [0, 0.5, 1], { variable: "V2" }),
      rect("faded", 60, [0, 0, 0], { opacity: 0.5 }),
      // white is bg/window in Light, but the page is in Dark: overridden
      rect("overridden", 80, [1, 1, 1]),
      frame("light screen", 200, "m1", [rect("light", 200, [1, 1, 1])]),
      frame("dark screen", 400, "m0", [rect("dark2", 400, [0, 0, 0])]),
    ]);
    const find = (name: string, nodes = spec.children): Record<string, unknown> | undefined => {
      for (const n of nodes) {
        if (n.name === name) return n as unknown as Record<string, unknown>;
        const kids = (n as { children?: typeof nodes }).children;
        const hit = kids && find(name, kids);
        if (hit) return hit;
      }
      return undefined;
    };
    const tokenOf = (name: string) => (find(name)?.fill as { token?: string } | undefined)?.token;
    expect(tokenOf("dark")).toBe("bg/window");
    expect(tokenOf("light")).toBe("bg/window");
    expect(tokenOf("dark2")).toBe("bg/window");
    expect(tokenOf("brand")).toBe("brand/primary");
    expect(tokenOf("faded")).toBeUndefined();
    expect(tokenOf("overridden")).toBeUndefined();
    // only a frame whose mode differs from what it sits in is marked
    expect(find("light screen")?.tokenMode).toBe("Light");
    expect(find("dark screen")?.tokenMode).toBeUndefined();
    expect(spec.tokenModes).toEqual(["Dark", "Light"]);
    expect(spec.tokenMode).toBe("Dark");
    expect(spec.tokens).toEqual([
      { name: "bg/window", values: { Dark: [0, 0, 0, 1], Light: [1, 1, 1, 1] } },
      { name: "brand/primary", values: { Dark: [0, 0.5, 1, 1], Light: [0, 0.5, 1, 1] } },
    ]);
    expect(stats.unsupported).toMatchObject({
      "colour variable with paint opacity (not bound)": 1,
      "colour variable overridden (not bound)": 1,
    });
  });
});
