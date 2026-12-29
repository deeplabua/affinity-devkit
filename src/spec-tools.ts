/** Tools that write: create_from_spec, export, save_document. */
import { randomUUID } from "node:crypto";
import { access, copyFile, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, extname, isAbsolute, join, resolve } from "node:path";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { AffinityClient } from "./affinity-client.js";
import { readDesktopFile, takeFile } from "./desktop-file.js";
import { applyStyle } from "./drawing-style.js";
import { exportScript, nodeShotScript, saveScript } from "./node-shot-script.js";
import { jpegOrientation, UPRIGHT } from "./orientation.js";
import { cropRgba, decodePng, encodePng } from "./png.js";
import { failure, json } from "./result.js";
import type { Rgba, SpecDocument, SpecNode } from "./spec.js";
import { buildSpecScript } from "./spec-build-script.js";
import {
  type ColorTable,
  nodeSchema,
  parseHex,
  SpecError,
  styleSchema,
  tokensSchema,
  toSpecNodes,
  union,
} from "./spec-input.js";
import { type SetResult, type TokensResult, tokenScript } from "./token-scripts.js";

const sceneShape = {
  nodes: z.array(nodeSchema).min(1).optional().describe("The layers, bottom to top."),
  width: z.number().positive().optional().describe("New document: page width, px."),
  height: z.number().positive().optional().describe("New document: page height, px."),
  background: z.string().optional().describe("New document: page colour; transparent when absent."),
  style: styleSchema.optional().describe("How to draw the scene; the same nodes can take several styles."),
  tokens: tokensSchema
    .optional()
    .describe(
      'Colour tokens to create: {"color/bg": "#fff"} or {"color/bg": {"Light": "#fff", "Dark": "#111"}}. ' +
        "In an open document those it already has keep their values.",
    ),
  mode: z.string().optional().describe("New document: the colour mode it shows; default: the first."),
};
const sceneSchema = z.strictObject(sceneShape);

const RASTER: Record<string, string> = {
  ".png": "PNG",
  ".jpg": "JPEG (Best quality)",
  ".jpeg": "JPEG (Best quality)",
  ".webp": "WebP (Best Quality)",
};
const VECTOR: Record<string, string> = { ".svg": "SVG (for export)", ".pdf": "PDF (for export)" };

export function registerSpecTools(server: McpServer, affinity: AffinityClient, exportDir: string): void {
  server.registerTool(
    "create_from_spec",
    {
      title: "Build layers from a description",
      description:
        "Builds a layout or a drawing from JSON: rect, ellipse, path (SVG data), text, image and " +
        "group nodes with fills, gradients, strokes, shadows, blur, blend modes; children of a " +
        "shape are clipped by it. Coordinates are absolute px from the scene's 0,0, y down, " +
        'children included. Colours are #RRGGBB[AA] or "$name": a colour token, to which the ' +
        "layer is bound (a style's palette goes first). Without document_uuid it makes a new " +
        "document (width, height); with it, adds to that open document at `at` or inside " +
        "parent_id. Returns the ids of the top-level layers: look with get_screenshot, then call " +
        "again with replace: [those ids] to rebuild. The whole spec is checked first; when it has " +
        "mistakes they are listed and nothing changes. For a large scene keep the JSON in a file " +
        "and pass file.",
      inputSchema: {
        ...sceneShape,
        file: z
          .string()
          .optional()
          .describe(
            "Absolute path of a JSON file with nodes, width, height, background, style, tokens, mode; " +
              "those given in the call win.",
          ),
        document_uuid: z
          .string()
          .optional()
          .describe("sessionUuid of an open document to add to. Absent: a new document."),
        spread_index: z.number().int().min(0).optional().describe("Zero-based; default: the current spread."),
        parent_id: z
          .string()
          .optional()
          .describe("Put the layers inside this group, artboard or shape (which clips them), on top."),
        at: z
          .array(z.number())
          .length(2)
          .optional()
          .describe("Where the scene's 0,0 goes on the spread; default: the parent's corner, or 0,0."),
        replace: z
          .array(z.string())
          .optional()
          .describe("Ids of layers to delete once the new ones are built, e.g. from the last call."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async ({ file, document_uuid, spread_index, parent_id, at, replace, ...given }) => {
      const images = new Map<string, string>();
      try {
        const scene = file ? { ...(await readScene(file)), ...defined(given) } : given;
        if (!scene.nodes?.length) throw new Error("Give nodes, or file with nodes in it");
        const inserting = document_uuid !== undefined;
        if (!inserting) {
          if (parent_id || replace?.length || at || spread_index !== undefined)
            throw new Error("parent_id, at, spread_index and replace need document_uuid (from get_status)");
          if (!scene.width || !scene.height) throw new Error("A new document needs width and height");
        }

        const existing = inserting
          ? ((await affinity.run(tokenScript, { op: "read", documentUuid: document_uuid }))
              .result as TokensResult)
          : null;
        const tokens = newTokens(scene.tokens ?? {}, existing, scene.mode);
        const colors: ColorTable = {
          palette: scene.style?.palette ?? {},
          tokens: {
            ...tokens.shown,
            ...Object.fromEntries((existing?.tokens ?? []).map((t) => [t.name, t.value])),
          },
          mode: existing?.overrides.find((o) => o.id === parent_id)?.mode,
          modes: Object.fromEntries(
            [...tokens.create, ...(existing?.tokens ?? [])].map((t) => [t.name, t.values]),
          ),
        };
        let nodes = toSpecNodes(
          scene.background && scene.width && scene.height
            ? [
                {
                  type: "rect",
                  name: "Background",
                  x: 0,
                  y: 0,
                  width: scene.width,
                  height: scene.height,
                  fill: scene.background,
                  styled: false,
                },
                ...scene.nodes,
              ]
            : scene.nodes,
          colors,
          (src) => {
            const path = expand(src);
            if (!images.has(path))
              images.set(
                path,
                join(exportDir, `affinity-devkit-image-${randomUUID().slice(0, 8)}${extname(path)}`),
              );
            return images.get(path) as string;
          },
        );
        for (const [path, temp] of images) {
          const bytes = await readFile(path).catch(() => {
            throw new SpecError([`image src: cannot read ${path}`]);
          });
          const orientation = jpegOrientation(bytes);
          if (orientation > 1) turnImages(nodes, temp, orientation);
        }

        const area =
          scene.width && scene.height ? { width: scene.width, height: scene.height } : union(nodes);
        if (scene.style) {
          const { name, ink_color, ink_width, breaks, grain, wobble } = scene.style;
          const inkColor = ink_color ? solid(ink_color, colors) : undefined;
          nodes = applyStyle(nodes, { name, inkColor, inkWidth: ink_width, breaks, grain, wobble }, area);
        }

        // checked: from here on things change
        for (const [from, to] of images) await copyFile(from, to);
        if (existing && tokens.create.length > 0)
          (await affinity.run(tokenScript, {
            op: "set",
            documentUuid: document_uuid,
            tokens: tokens.create,
          })) as { result: SetResult };
        const spec: SpecDocument = {
          title: "",
          ...area,
          children: nodes,
          ...(existing || tokens.create.length === 0
            ? {}
            : {
                tokens: tokens.create.map(({ name, values }) => ({
                  name,
                  values: mapValues(values, (v) => parseHex(v) as Rgba),
                })),
                tokenModes: tokens.modes,
                tokenMode: tokens.mode,
              }),
        };
        const { result } = await affinity.run(
          buildSpecScript,
          {
            spec,
            documentUuid: document_uuid,
            spreadIndex: spread_index,
            parentId: parent_id,
            at: at as [number, number] | undefined,
            replace,
          },
          600_000,
        );

        // layers under a colour mode of their own were built with the document's colours
        if (existing?.overrides.length || hasMode(nodes))
          for (const { property, token, ids } of result.bound)
            await affinity.run(tokenScript, {
              op: "bind",
              documentUuid: result.sessionUuid,
              nodeIds: ids,
              name: token,
              property,
            });

        const unbound = mixedText(nodes);
        return json({
          document_uuid: result.sessionUuid,
          created: result.created,
          layers: result.nodes,
          ...(replace?.length ? { replaced: result.deleted } : {}),
          ...(result.bound.length ? { bound: [...new Set(result.bound.map((b) => b.token))].sort() } : {}),
          ...(Object.keys(result.skipped).length ? { skipped: result.skipped } : {}),
          ...(unbound.length
            ? { not_bound: `text whose runs have different tokens: ${unbound.join(", ")}` }
            : {}),
          ...(result.warnings.length ? { warnings: result.warnings } : {}),
        });
      } catch (error) {
        return failure(error);
      } finally {
        for (const path of images.values()) await rm(path, { force: true }).catch(() => {});
      }
    },
  );

  server.registerTool(
    "export",
    {
      title: "Export to a file",
      description:
        "Writes a spread to an image or vector file — .png, .jpg, .webp, .svg or .pdf, by the " +
        "path's extension — or one node's area (what overlaps it shows too) to a .png. Does not " +
        "change the document. An existing file is kept unless overwrite is true.",
      inputSchema: {
        path: z.string().min(1).describe("Absolute path of the file; its folder must exist."),
        node_id: z.string().optional().describe("Only this node's area; .png only."),
        spread_index: z.number().int().min(0).optional().describe("Zero-based; default: the current spread."),
        scale: z
          .number()
          .positive()
          .max(16)
          .default(1)
          .describe("Pixels per document px: 2 for @2x. No effect on .svg and .pdf."),
        overwrite: z.boolean().default(false),
        document_uuid: z
          .string()
          .optional()
          .describe("sessionUuid of an open document. Defaults to the current document."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async ({ path, node_id, spread_index, scale, overwrite, document_uuid }) => {
      try {
        const to = expand(path);
        const ext = extname(to).toLowerCase();
        const preset = RASTER[ext] ?? VECTOR[ext];
        if (!preset)
          throw new Error(`"${ext}" is not supported; use .png, .jpg, .webp, .svg or .pdf in path`);
        if (node_id && ext !== ".png") throw new Error("A node exports only to .png");
        await mayWrite(to, overwrite);
        const temp = join(exportDir, `affinity-devkit-export-${randomUUID().slice(0, 8)}${ext}`);
        let bytes: Buffer;
        let size: { width?: number; height?: number };
        let note: string | undefined;
        if (node_id) {
          const { result: shot } = await affinity.run(
            nodeShotScript,
            { documentUuid: document_uuid, nodeId: node_id, scale, maxExport: 16384, path: temp },
            300_000,
          );
          const all = await takeFile(affinity, shot.path);
          if (!shot.crop) throw new Error(`Node ${node_id} lies outside the page; nothing to export.`);
          const { x, y, width, height } = shot.crop;
          bytes = encodePng(cropRgba(decodePng(all), x, y, width, height));
          size = { width, height };
          if (shot.scale < scale * 0.999) note = `the page is large: exported at ${shot.scale}×`;
          if (shot.clipped)
            note = [note, "part of the node is off the page and cut"].filter(Boolean).join("; ");
        } else {
          const { result } = await affinity.run(
            exportScript,
            {
              documentUuid: document_uuid,
              spreadIndex: spread_index,
              path: temp,
              preset,
              scale: ext in RASTER ? scale : undefined,
            },
            300_000,
          );
          bytes = await takeFile(affinity, result.path);
          // rounding can make the file a pixel smaller than asked: say what it is
          size =
            ext === ".png"
              ? { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) }
              : { width: result.width, height: result.height };
        }
        await write(to, bytes, overwrite);
        return json({ path: to, bytes: bytes.length, ...size, ...(note ? { note } : {}) });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "save_document",
    {
      title: "Save the document",
      description:
        "Saves an open document as an .af file. Affinity lets scripts save only to the Desktop, " +
        "and a document stays tied to the file it was saved to: a new document needs path " +
        "directly on the Desktop; one saved before is saved in place. copy_to also puts a copy " +
        "of the saved file in any folder; the open document goes on with its own file, so later " +
        "changes need another copy. Save the user's own documents only when asked.",
      inputSchema: {
        path: z.string().optional().describe("Where the document is to live: ~/Desktop/Name.af."),
        copy_to: z.string().optional().describe("Absolute path of an .af file to copy it to."),
        overwrite: z.boolean().default(false).describe("Allow replacing other files at path and copy_to."),
        document_uuid: z
          .string()
          .optional()
          .describe("sessionUuid of an open document. Defaults to the current document."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async ({ path, copy_to, overwrite, document_uuid }) => {
      try {
        const own = path ? expand(path) : undefined;
        const copy = copy_to ? expand(copy_to) : undefined;
        for (const p of [own, copy])
          if (p && extname(p).toLowerCase() !== ".af") throw new Error(`${p}: the file must end in .af`);
        if (own && dirname(own) !== resolve(exportDir))
          throw new Error(`Affinity saves only to ${exportDir}: give a path there, and copy_to for ${own}`);
        const { result: before } = await affinity.run(saveScript, {
          documentUuid: document_uuid,
          save: false,
        });
        if (!own && !before.path)
          throw new Error(
            `"${before.document.title}" has never been saved: give path, e.g. ${join(exportDir, "Name.af")}`,
          );
        if (own && own !== before.path) await mayWrite(own, overwrite);
        if (copy) {
          if (copy === (own ?? before.path)) throw new Error("copy_to is the document's own file");
          await mayWrite(copy, overwrite);
        }
        const { result } = await affinity.run(
          saveScript,
          { documentUuid: before.document.sessionUuid, path: own, save: true },
          300_000,
        );
        if (copy) await write(copy, await readDesktopFile(affinity, result.path), overwrite);
        return json({ ...result, ...(copy ? { copy } : {}) });
      } catch (error) {
        return failure(error);
      }
    },
  );
}

function expand(path: string): string {
  const full = path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
  if (!isAbsolute(full)) throw new Error(`${path}: give an absolute path`);
  return resolve(full);
}

async function exists(path: string): Promise<boolean> {
  return access(path).then(
    () => true,
    () => false,
  );
}

async function mayWrite(path: string, overwrite: boolean): Promise<void> {
  if (!(await exists(dirname(path)))) throw new Error(`No folder ${dirname(path)}`);
  if (!overwrite && (await exists(path)))
    throw new Error(`${path} exists; pass overwrite: true to replace it`);
}

/** Without overwrite the write itself fails when the file appeared meanwhile. */
async function write(path: string, bytes: Buffer, overwrite: boolean): Promise<void> {
  await writeFile(path, bytes, { flag: overwrite ? "w" : "wx" });
}

async function readScene(file: string): Promise<z.infer<typeof sceneSchema>> {
  const path = expand(file);
  const source = await readFile(path, "utf8").catch(() => {
    throw new Error(`Cannot read ${path}`);
  });
  let data: unknown;
  try {
    data = JSON.parse(source);
  } catch (error) {
    throw new Error(`${path} is not JSON: ${(error as Error).message}`);
  }
  // nodes are checked later, all together, with their names in the messages
  const parsed = sceneSchema.extend({ nodes: z.array(z.any()).min(1).optional() }).safeParse(data);
  if (!parsed.success)
    throw new SpecError(parsed.error.issues.map((i) => `${i.path.join(".") || "file"}: ${i.message}`));
  return parsed.data;
}

function defined<T extends object>(value: T): Partial<T> {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as Partial<T>;
}

const mapValues = <A, B>(of: Record<string, A>, fn: (v: A) => B): Record<string, B> =>
  Object.fromEntries(Object.entries(of).map(([k, v]) => [k, fn(v)]));

function solid(value: string, colors: ColorTable): Rgba {
  const name = value.startsWith("$") ? value.slice(1) : null;
  const rgba = parseHex(name === null ? value : (colors.palette[name] ?? colors.tokens[name] ?? ""));
  if (!rgba) throw new SpecError([`"${value}" is neither #RRGGBB, #RRGGBBAA nor a known $name`]);
  return rgba;
}

function turnImages(nodes: SpecNode[], path: string, orientation: number): void {
  for (const n of nodes) {
    if (n.kind === "rect" && n.fill?.type === "image" && n.fill.path === path)
      n.fill.upright = UPRIGHT[orientation];
    if ("children" in n && n.children) turnImages(n.children, path, orientation);
  }
}

function hasMode(nodes: SpecNode[]): boolean {
  return nodes.some((n) => n.tokenMode || ("children" in n && n.children && hasMode(n.children)));
}

/** Texts that cannot be bound: a layer takes one token, and their runs use several colours. */
function mixedText(nodes: SpecNode[]): string[] {
  return nodes.flatMap((n) => {
    if (n.kind === "text")
      return n.runs.some((r) => r.colorToken) && new Set(n.runs.map((r) => r.colorToken)).size > 1
        ? [`"${n.name}"`]
        : [];
    return "children" in n && n.children ? mixedText(n.children) : [];
  });
}

/** The tokens the document does not have yet, with a value in every mode given. */
function newTokens(
  given: z.infer<typeof tokensSchema>,
  existing: TokensResult | null,
  wanted?: string,
): {
  modes: string[];
  mode: string;
  create: { name: string; values: Record<string, string> }[];
  /** name → value in the mode the document shows */
  shown: Record<string, string>;
} {
  const own = new Set(existing?.tokens.map((t) => t.name));
  const named = Object.values(given).flatMap((v) => (typeof v === "string" ? [] : Object.keys(v)));
  // a document without tokens reports a placeholder mode
  const has = existing?.tokens.length ? existing : null;
  const modes = [...new Set([...(has?.modes ?? []), ...named])];
  if (modes.length === 0) modes.push("Default");
  if (!existing && wanted && !modes.includes(wanted))
    throw new SpecError([`mode: no token has a value for "${wanted}" (modes: ${modes.join(", ")})`]);
  const mode = has?.mode || wanted || (modes[0] as string);
  const issues: string[] = [];
  const create: { name: string; values: Record<string, string> }[] = [];
  const shown: Record<string, string> = {};
  for (const [name, value] of Object.entries(given)) {
    const values = typeof value === "string" ? Object.fromEntries(modes.map((m) => [m, value])) : value;
    for (const [m, v] of Object.entries(values))
      if (!parseHex(v)) issues.push(`tokens.${name}, ${m}: "${v}" is not #RRGGBB or #RRGGBBAA`);
    if (Object.keys(values).length === 0) issues.push(`tokens.${name}: no values`);
    if (own.has(name)) continue;
    create.push({ name, values });
    shown[name] = values[mode] ?? values[modes[0] as string] ?? Object.values(values)[0] ?? "";
  }
  if (issues.length > 0) throw new SpecError(issues);
  return { modes, mode, create, shown };
}
