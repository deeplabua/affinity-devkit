import { describe, expect, it } from "vitest";
import { dtcgToTokens, parseColour, tokensToCss, tokensToDtcg } from "./token-export.js";
import type { TokenInfo } from "./token-scripts.js";

const tok = (name: string, values: Record<string, string>): TokenInfo => ({
  name,
  values,
  value: Object.values(values)[0] as string,
  fill: 0,
  stroke: 0,
  stale: 0,
});
const modes = ["Dark", "Light"];
const tokens = [
  tok("bg/window", { Dark: "#0b1320", Light: "#f6f8fb" }),
  tok("accent/on", { Dark: "#ffffff", Light: "#ffffff" }),
  tok("accent/soft", { Dark: "#2dd4bf33", Light: "#0d948826" }),
];

describe("token export", () => {
  it("writes CSS with the first mode in :root and only differences after", () => {
    expect(tokensToCss(modes, tokens)).toBe(
      ':root, [data-theme="dark"] {\n  --bg-window: #0b1320;\n  --accent-on: #ffffff;\n  --accent-soft: #2dd4bf33;\n}\n\n' +
        '[data-theme="light"] {\n  --bg-window: #f6f8fb;\n  --accent-soft: #0d948826;\n}\n',
    );
    expect(tokensToCss(["Default"], [tok("Brand Primary", { Default: "#0078ff" })])).toBe(
      ":root {\n  --brand-primary: #0078ff;\n}\n",
    );
  });

  it("round-trips DTCG with every mode", () => {
    const tree = tokensToDtcg(modes, tokens, "Light");
    expect(tree).toMatchObject({
      bg: {
        window: {
          $type: "color",
          $value: { colorSpace: "srgb", hex: "#f6f8fb", alpha: 1 },
          $extensions: { "affinity-devkit": { modes: { Dark: "#0b1320", Light: "#f6f8fb" } } },
        },
      },
    });
    const back = dtcgToTokens(JSON.parse(JSON.stringify(tree)));
    expect(back.skipped).toEqual([]);
    expect(back.tokens).toEqual(tokens.map((t) => ({ name: t.name, values: t.values })));
  });

  it("reads plain DTCG: hex strings, colour objects, aliases, inherited $type, skips non-colours", () => {
    const { tokens: out, skipped } = dtcgToTokens(
      {
        color: {
          $type: "color",
          brand: { $value: "#08F" },
          link: { $value: "{color.brand}" },
          glass: { $value: { colorSpace: "srgb", components: [1, 1, 1], alpha: 0.5 } },
        },
        space: { s: { $type: "dimension", $value: { value: 4, unit: "px" } } },
      },
      "Light",
    );
    expect(out).toEqual([
      { name: "color/brand", values: { Light: "#0088ff" } },
      { name: "color/link", values: { Light: "#0088ff" } },
      { name: "color/glass", values: { Light: "#ffffff80" } },
    ]);
    expect(skipped).toEqual([{ name: "space/s", reason: "type dimension" }]);
    expect(dtcgToTokens({ a: { $value: "#000" } }).tokens).toEqual([{ name: "a", value: "#000000" }]);
  });

  it("parses colours", () => {
    expect(parseColour("#abc")).toBe("#aabbcc");
    expect(parseColour({ hex: "#FF0000", alpha: 0.25 })).toBe("#ff000040");
    expect(parseColour("red")).toBeNull();
    expect(parseColour({ colorSpace: "display-p3", components: [1, 0, 0] })).toBeNull();
  });
});
