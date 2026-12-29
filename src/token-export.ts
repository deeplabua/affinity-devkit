import type { TokenInfo } from "./token-scripts.js";

/**
 * Colour tokens to and from files: CSS custom properties and W3C Design Tokens
 * (DTCG, https://www.designtokens.org/tr/2025.10/format/). DTCG has no modes, so
 * a token's $value is its value in one mode and every mode goes in
 * $extensions["affinity-devkit"].modes.
 */

export const EXTENSION = "affinity-devkit";

/** "bg/window" → "bg-window"; "Text Primary" → "text-primary" */
export const cssName = (name: string) =>
  name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "");

/** CSS variables: the first mode in :root, each other mode as [data-theme="…"] with what differs */
export function tokensToCss(modes: string[], tokens: TokenInfo[], selector = "data-theme"): string {
  const [first, ...rest] = modes;
  if (first === undefined) return "";
  const block = (head: string, mode: string, only?: (t: TokenInfo) => boolean) => {
    const lines = tokens
      .filter((t) => t.values[mode] !== undefined && (!only || only(t)))
      .map((t) => `  --${cssName(t.name)}: ${t.values[mode]};`);
    return lines.length ? `${head} {\n${lines.join("\n")}\n}\n` : "";
  };
  const out = [block(`:root${modes.length > 1 ? `, [${selector}="${cssName(first)}"]` : ""}`, first)];
  for (const m of rest)
    out.push(block(`[${selector}="${cssName(m)}"]`, m, (t) => t.values[m] !== t.values[first]));
  return out.filter(Boolean).join("\n");
}

const colourValue = (hex: string) => {
  const h = hex.replace("#", "");
  const n = (i: number) => Number.parseInt(h.slice(i, i + 2), 16) / 255;
  const round = (v: number) => Math.round(v * 10000) / 10000;
  return {
    colorSpace: "srgb",
    components: [round(n(0)), round(n(2)), round(n(4))],
    alpha: h.length === 8 ? round(n(6)) : 1,
    hex: `#${h.slice(0, 6)}`,
  };
};

type Tree = { [key: string]: Tree | unknown };

/** DTCG JSON: groups from the "/" in names, $value in `mode` (default: the first), all modes in $extensions */
export function tokensToDtcg(modes: string[], tokens: TokenInfo[], mode?: string): Tree {
  const main = mode ?? modes[0] ?? "";
  const root: Tree = {};
  for (const t of tokens) {
    const path = t.name.split("/").filter(Boolean);
    let at = root;
    for (const part of path.slice(0, -1)) {
      const next = at[part];
      if (typeof next !== "object" || next === null || "$value" in next) at[part] = {};
      at = at[part] as Tree;
    }
    const value = t.values[main] ?? t.value;
    at[path[path.length - 1] ?? t.name] = {
      $type: "color",
      $value: colourValue(value),
      ...(modes.length > 1 ? { $extensions: { [EXTENSION]: { modes: { ...t.values } } } } : {}),
    };
  }
  return root;
}

/** "#rgb", "#rrggbb", "#rrggbbaa", or a DTCG colour object → "#rrggbb[aa]" */
export function parseColour(v: unknown): string | null {
  if (typeof v === "string") {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(v.trim());
    if (!m) return null;
    const h = (m[1] as string).toLowerCase();
    return `#${h.length === 3 ? [...h].map((c) => c + c).join("") : h}`;
  }
  if (typeof v !== "object" || v === null) return null;
  const c = v as { colorSpace?: string; components?: unknown[]; alpha?: number; hex?: string };
  const alpha = typeof c.alpha === "number" && c.alpha < 1 ? Math.round(c.alpha * 255) : null;
  const tail = alpha === null ? "" : alpha.toString(16).padStart(2, "0");
  if (typeof c.hex === "string") {
    const base = parseColour(c.hex);
    return base ? base.slice(0, 7) + tail : null;
  }
  if ((c.colorSpace ?? "srgb") === "srgb" && Array.isArray(c.components) && c.components.length >= 3) {
    const hx = c.components
      .slice(0, 3)
      .map((x) =>
        Math.round(Math.min(1, Math.max(0, Number(x))) * 255)
          .toString(16)
          .padStart(2, "0"),
      )
      .join("");
    return `#${hx}${tail}`;
  }
  return null;
}

export interface ImportedToken {
  name: string;
  value?: string;
  values?: Record<string, string>;
}

/**
 * Colour tokens from a DTCG file. Names join the group path with "/". With modes in
 * our $extensions every mode is set; otherwise $value goes to `mode`, or, without one,
 * to every mode of a new token (set_variable's rule). Aliases ({group.token}) resolve.
 */
export function dtcgToTokens(
  tree: unknown,
  mode?: string,
): { tokens: ImportedToken[]; skipped: { name: string; reason: string }[] } {
  const found = new Map<string, { value: unknown; type?: string; modes?: Record<string, unknown> }>();
  const walk = (node: unknown, path: string[], type?: string) => {
    if (typeof node !== "object" || node === null) return;
    const n = node as Record<string, unknown>;
    const here = typeof n.$type === "string" ? n.$type : type;
    if ("$value" in n) {
      const ext = (n.$extensions as Record<string, { modes?: Record<string, unknown> }> | undefined)?.[
        EXTENSION
      ];
      found.set(path.join("/"), { value: n.$value, type: here, modes: ext?.modes });
      return;
    }
    for (const [k, v] of Object.entries(n)) if (!k.startsWith("$")) walk(v, [...path, k], here);
  };
  walk(tree, []);
  const resolve = (v: unknown, seen = new Set<string>()): unknown => {
    if (typeof v !== "string") return v;
    const m = /^\{([^}]+)\}$/.exec(v.trim());
    if (!m) return v;
    const name = (m[1] as string).split(".").join("/");
    const target = found.get(name);
    if (!target || seen.has(name)) return null;
    seen.add(name);
    return resolve(target.value, seen);
  };
  const tokens: ImportedToken[] = [];
  const skipped: { name: string; reason: string }[] = [];
  for (const [name, t] of found) {
    if (t.type && t.type !== "color") {
      skipped.push({ name, reason: `type ${t.type}` });
      continue;
    }
    if (t.modes && Object.keys(t.modes).length) {
      const values: Record<string, string> = {};
      for (const [m, v] of Object.entries(t.modes)) {
        const c = parseColour(resolve(v));
        if (c) values[m] = c;
      }
      if (Object.keys(values).length) tokens.push({ name, values });
      else skipped.push({ name, reason: "no colour in its modes" });
      continue;
    }
    const c = parseColour(resolve(t.value));
    if (!c) {
      skipped.push({ name, reason: "not a colour" });
      continue;
    }
    tokens.push(mode ? { name, values: { [mode]: c } } : { name, value: c });
  }
  return { tokens, skipped };
}
