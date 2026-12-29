import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { AffinityClient, AffinityError, textOf, UNAVAILABLE_HINT } from "./affinity-client.js";
import {
  currentDocumentScript,
  type MetadataNode,
  metadataScript,
  statusScript,
} from "./affinity-scripts.js";
import { designContextScript } from "./design-context-script.js";
import { takeFile } from "./desktop-file.js";
import { LIBRARY_SCRIPTS } from "./library-scripts.js";
import { nodeShotScript } from "./node-shot-script.js";
import { cropRgba, decodePng, encodePng } from "./png.js";
import { failure, json, text } from "./result.js";
import { registerSpecTools } from "./spec-tools.js";
import { dtcgToTokens, tokensToCss, tokensToDtcg } from "./token-export.js";
import {
  type BindResult,
  type DeleteResult,
  type EditResult,
  type ModeResult,
  type SetResult,
  type TokenOp,
  type TokensResult,
  tokenScript,
} from "./token-scripts.js";
import { VERSION } from "./version.js";

/** Oldest Affinity version the bundled scripts were checked against. */
export const MIN_AFFINITY_VERSION = "3.3";

const documentUuid = z
  .string()
  .optional()
  .describe("sessionUuid of an open document (from get_status). Defaults to the current document.");

export interface ServerOptions {
  /** where Affinity scripts may write files for the server to read: the Desktop */
  exportDir?: string;
}

export function createServer(affinity = new AffinityClient(), options: ServerOptions = {}): McpServer {
  const exportDir = options.exportDir ?? join(homedir(), "Desktop");
  const server = new McpServer(
    { name: "affinity-devkit", version: VERSION },
    {
      instructions:
        "Tools for Affinity by Canva documents. Start with get_status, then get_metadata " +
        "for the layer tree and get_screenshot to look at it. Node ids hold while the " +
        "document stays open (reopening it gives new ones); pass them back as node_id. Colour tokens (variables) live in the " +
        "document as swatches in a 'Tokens' group on a page of its own (the last page): read " +
        "them with get_variable_defs, change " +
        "them with set_variable, bind layers with bind_variable, switch themes with " +
        "set_variable_mode; edit_variables opens a table of them in Affinity for the user. " +
        "Draw and build layouts with create_from_spec, check them with get_screenshot and " +
        "rebuild with replace; write files with export and save_document. " +
        "Use execute_script only for " +
        "what the other tools do not cover.",
    },
  );

  server.registerTool(
    "get_status",
    {
      title: "Affinity status",
      description:
        "Whether Affinity's built-in MCP server is reachable, the Affinity version, the " +
        "permissions granted to scripts (file system, network, Canva AI) and the open " +
        "documents with their sessionUuid.",
      inputSchema: {},
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async () => {
      try {
        const { result } = await affinity.run(statusScript, undefined);
        const supported = compareVersions(result.version, MIN_AFFINITY_VERSION) >= 0;
        return json({
          available: true,
          supported,
          ...(supported
            ? {}
            : { warning: `affinity-devkit is tested with Affinity ${MIN_AFFINITY_VERSION} or newer` }),
          ...result,
        });
      } catch (error) {
        if (error instanceof AffinityError && error.code === "unavailable") {
          return json({ available: false, url: affinity.url.href, hint: UNAVAILABLE_HINT });
        }
        return failure(error);
      }
    },
  );

  server.registerTool(
    "get_metadata",
    {
      title: "Layer tree",
      description:
        "A compact XML outline of a spread or of one node and its descendants: id, type, " +
        "name, position and size in spread units (x, y, width, height), hidden/locked. " +
        "Use it to find node ids and the structure of a design before asking for details.",
      inputSchema: {
        node_id: z.string().optional().describe("Id of the node to start from. Defaults to the spread."),
        spread_index: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("Zero-based spread index when no node_id is given. Defaults to the current spread."),
        document_uuid: documentUuid,
        max_depth: z
          .number()
          .int()
          .min(0)
          .max(50)
          .default(8)
          .describe("Levels below the start node to include."),
        max_nodes: z.number().int().min(1).max(5000).default(500).describe("Stop after this many nodes."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ node_id, spread_index, document_uuid, max_depth, max_nodes }) => {
      try {
        const { result } = await affinity.run(metadataScript, {
          nodeId: node_id,
          spreadIndex: spread_index,
          documentUuid: document_uuid,
          maxDepth: max_depth,
          maxNodes: max_nodes,
        });
        const header =
          `<!-- document="${result.document.title}" sessionUuid="${result.document.sessionUuid}" ` +
          `spread_index=${result.spreadIndex} nodes=${result.nodeCount}` +
          `${result.truncated ? " truncated: raise max_depth/max_nodes or start from a node_id" : ""} -->`;
        return text(`${header}\n${toXml(result.root)}`);
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "get_design_context",
    {
      title: "Design context for code",
      description:
        "A node and what is in it, for writing code: geometry (spread and parent-relative), " +
        "rotation, opacity, fills (solid, gradient stops with angle, image), strokes (weight, " +
        "alignment, dash in px), corner radii, shadows and blur, text (content, alignment, " +
        "line height and runs with font, weight, size, colour, letter spacing), colour token " +
        "bindings with their values, and per container the padding to its children, the axis " +
        "and gaps when they follow one another, and a child shape that serves as its " +
        "background. Each node has a `css` hint (token colours as var(--name, #fallback), " +
        "matching export_tokens). Find ids with get_metadata; see it with get_screenshot.",
      inputSchema: {
        node_id: z.string().optional().describe("Id of the node to describe. Defaults to the spread."),
        spread_index: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("Zero-based spread index when no node_id is given. Defaults to the current spread."),
        document_uuid: documentUuid,
        max_depth: z.number().int().min(0).max(50).default(6).describe("Levels below the node to include."),
        max_nodes: z.number().int().min(1).max(2000).default(300).describe("Stop after this many nodes."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ node_id, spread_index, document_uuid, max_depth, max_nodes }) => {
      try {
        const { result } = await affinity.run(designContextScript, {
          nodeId: node_id,
          spreadIndex: spread_index,
          documentUuid: document_uuid,
          maxDepth: max_depth,
          maxNodes: max_nodes,
        });
        // compact: a screen is hundreds of nodes
        return text(JSON.stringify(result));
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "get_screenshot",
    {
      title: "Screenshot",
      description:
        "Renders a spread or the current selection as a JPEG (at most 1024 px on the " +
        "longer side), a spread as a PNG of any size when max_side is given, or one node by " +
        "node_id as a PNG of its area on the spread (what " +
        "overlaps it shows too; shadows included). Does not change the selection or the document.",
      inputSchema: {
        target: z
          .enum(["spread", "selection"])
          .default("spread")
          .describe("What to render: a whole spread or the nodes selected in Affinity."),
        spread_index: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("Zero-based spread index for target=spread. Defaults to the current spread."),
        node_id: z
          .string()
          .optional()
          .describe("A node id from get_metadata: render just that node's area; overrides target."),
        max_side: z
          .number()
          .int()
          .min(16)
          .max(4096)
          .optional()
          .describe(
            "The image's longer side in pixels, for a spread or node_id (small nodes are enlarged); " +
              "a node gets 1024 by default.",
          ),
        document_uuid: documentUuid,
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ target, spread_index, node_id, max_side, document_uuid }) => {
      try {
        if (node_id || (target === "spread" && max_side)) {
          const { result: shot } = await affinity.run(
            nodeShotScript,
            {
              documentUuid: document_uuid,
              nodeId: node_id,
              spreadIndex: spread_index,
              maxSide: max_side ?? 1024,
              maxExport: 6144,
              path: join(exportDir, `affinity-devkit-shot-${randomUUID().slice(0, 8)}.png`),
            },
            180_000,
          );
          const exported = await takeFile(affinity, shot.path);
          if (!shot.crop)
            return failure(
              new Error(
                `Node ${node_id} lies outside the page of spread ${shot.spreadIndex}; nothing to render.`,
              ),
            );
          const { x, y, width, height } = shot.crop;
          const png = node_id ? encodePng(cropRgba(decodePng(exported), x, y, width, height)) : exported;
          const notes = [
            shot.node.hidden ? "the node is hidden, so it does not show" : "",
            shot.clipped ? "part of it lies outside the page and is cut off" : "",
          ].filter(Boolean);
          const label =
            `"${shot.document.title}", ` +
            (node_id
              ? `${shot.node.type.replace(/Node$/, "")} "${shot.node.name}" (${shot.node.id}) on `
              : "") +
            `spread ${shot.spreadIndex}, ${width}×${height} px at ${shot.scale}×` +
            (notes.length ? `; ${notes.join("; ")}` : "");
          return {
            content: [
              { type: "text", text: label },
              { type: "image", data: png.toString("base64"), mimeType: "image/png" },
            ],
          };
        }
        const { result: doc } = await affinity.run(currentDocumentScript, { documentUuid: document_uuid });
        if (target === "selection" && doc.selectionCount === 0) {
          return failure(
            new Error(
              `Nothing is selected in "${doc.title}". Select nodes in Affinity or render the spread.`,
            ),
          );
        }
        const spreadIndex = spread_index ?? doc.spreadIndex;
        const res =
          target === "selection"
            ? await affinity.callTool("render_selection", { document_session_uuid: doc.sessionUuid })
            : await affinity.callTool("render_spread", {
                document_session_uuid: doc.sessionUuid,
                spread_index: spreadIndex,
              });
        if (res.isError) return failure(new Error(textOf(res)));
        const images = res.content.filter((c) => c.type === "image");
        if (images.length === 0) return failure(new Error(`Affinity returned no image. ${textOf(res)}`));
        const what =
          target === "selection" ? `selection (${doc.selectionCount} nodes)` : `spread ${spreadIndex}`;
        return { content: [{ type: "text", text: `"${doc.title}", ${what}` }, ...images] };
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "execute_script",
    {
      title: "Run an Affinity script",
      description:
        "Runs JavaScript in Affinity through its SDK and returns the console output (scripts " +
        "return values only through console.log). Can change the open documents. Load SDK " +
        "modules with require('/document.js') and similar; reference: " +
        "https://sdk.affinity.studio/latest/js/. Prefer the other tools for reading.",
      inputSchema: {
        script: z.string().min(1).describe("Plain JavaScript; no imports or type annotations."),
        timeout_ms: z.number().int().min(1000).max(600_000).optional().describe("Defaults to 60000."),
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async ({ script, timeout_ms }) => {
      try {
        const output = await affinity.executeRaw(script, timeout_ms);
        return text(output.trim() === "" ? "(no output)" : output);
      } catch (error) {
        return failure(error);
      }
    },
  );

  const tokens = <T>(args: TokenOp, timeoutMs?: number) =>
    affinity.run(tokenScript, args, timeoutMs) as Promise<{ result: T; log: string }>;

  server.registerTool(
    "get_variable_defs",
    {
      title: "Colour tokens",
      description:
        "The document's colour tokens and modes (themes such as Dark and Light): each token's " +
        "value in every mode (#RRGGBB[AA]), its value in the document's mode, how many layers " +
        "use it for fill and stroke, and how many of those differ from it (stale). Also the " +
        "artboards and groups with a mode of their own (overrides). Tokens are swatches in the " +
        "'Tokens' group (a row per token, a column per mode), on its own labelled page (`page`); " +
        "layers are bound by the tags " +
        "token.fill / token.stroke. Affinity's own global colours are invisible to its SDK, so " +
        "they are not listed. With include_unbound, also the most used solid fill colours " +
        "that are not bound to a token — candidates for new tokens.",
      inputSchema: {
        document_uuid: documentUuid,
        include_unbound: z.boolean().default(true).describe("Also list fill colours of unbound layers."),
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ document_uuid, include_unbound }) => {
      try {
        const { result } = await tokens<TokensResult>({
          op: "read",
          documentUuid: document_uuid,
          unbound: include_unbound,
        });
        return json(result);
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "set_variable",
    {
      title: "Create or change colour tokens",
      description:
        "Creates colour tokens or changes their values. value sets the token in `mode` (default: " +
        "the document's mode); a new token given only value gets it in every mode. values sets " +
        "several modes at once; a mode not yet in the document is added (tokens without a value " +
        "there use their first mode's). Swatches go in the 'Tokens' group on the Tokens page, " +
        "added at the end of the document when missing; the page's labels and size follow the " +
        "table. Every layer bound to a changed token is recoloured at once.",
      inputSchema: {
        variables: z
          .array(
            z.object({
              name: z.string().min(1).describe("Token name, e.g. color/brand/primary."),
              value: z.string().optional().describe("#RRGGBB or #RRGGBBAA."),
              values: z
                .record(z.string(), z.string())
                .optional()
                .describe('Mode → colour, e.g. {"Dark": "#0b1320", "Light": "#f6f8fb"}.'),
            }),
          )
          .min(1),
        mode: z.string().optional().describe("Mode that value applies to."),
        document_uuid: documentUuid,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ variables, mode, document_uuid }) => {
      try {
        const { result } = await tokens<SetResult>({
          op: "set",
          documentUuid: document_uuid,
          tokens: variables,
          mode,
        });
        return json(result);
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "export_tokens",
    {
      title: "Export colour tokens for code",
      description:
        "The document's colour tokens as code. css: custom properties (--bg-window), the first " +
        'mode in :root and each other mode as [data-theme="light"] with only what differs. ' +
        "dtcg: a W3C Design Tokens (DTCG) JSON file with groups from the / in names; $value is " +
        'the value in `mode` (default: the first) and every mode is in $extensions["affinity-devkit"]. ' +
        "Returns the text; write it to a file yourself.",
      inputSchema: {
        format: z.enum(["css", "dtcg"]).default("css"),
        mode: z.string().optional().describe("dtcg: the mode for $value."),
        selector: z.string().default("data-theme").describe("css: the attribute that names the theme."),
        document_uuid: documentUuid,
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ format, mode, selector, document_uuid }) => {
      try {
        const { result } = await tokens<TokensResult>({ op: "read", documentUuid: document_uuid });
        if (result.tokens.length === 0) throw new Error("The document has no colour tokens");
        if (mode && !result.modes.includes(mode))
          throw new Error(`No mode "${mode}". Modes: ${result.modes.join(", ")}`);
        const text =
          format === "css"
            ? tokensToCss(result.modes, result.tokens, selector)
            : `${JSON.stringify(tokensToDtcg(result.modes, result.tokens, mode), null, 2)}\n`;
        return { content: [{ type: "text" as const, text }] };
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "import_tokens",
    {
      title: "Import colour tokens from a design-tokens file",
      description:
        "Creates or changes the document's colour tokens from W3C Design Tokens (DTCG) JSON, such " +
        "as export_tokens or Figma's variable export writes. Names join the group path with /, " +
        "aliases resolve, non-colour tokens are skipped. Modes saved by export_tokens are set " +
        "all at once; otherwise $value goes to `mode` (a file per mode: import each with its " +
        "mode), or to every mode of a new token. Bound layers are recoloured.",
      inputSchema: {
        json: z.string().min(2).describe("The file's contents."),
        mode: z.string().optional().describe("The mode this file's $value belongs to."),
        document_uuid: documentUuid,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ json: text, mode, document_uuid }) => {
      try {
        let tree: unknown;
        try {
          tree = JSON.parse(text);
        } catch (error) {
          throw new Error(`Not JSON: ${(error as Error).message}`);
        }
        const { tokens: found, skipped } = dtcgToTokens(tree, mode);
        if (found.length === 0) throw new Error("No colour tokens in the file");
        const { result } = await tokens<SetResult>({
          op: "set",
          documentUuid: document_uuid,
          tokens: found,
        });
        return json({ ...result, skipped });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "delete_variable",
    {
      title: "Delete colour tokens",
      description:
        "Deletes colour tokens: their swatches leave the Tokens page and the rows below move up. " +
        "Layers bound to them keep their current colour but are no longer bound.",
      inputSchema: {
        names: z.array(z.string().min(1)).min(1).describe("Token names from get_variable_defs."),
        document_uuid: documentUuid,
      },
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    async ({ names, document_uuid }) => {
      try {
        const { result } = await tokens<DeleteResult>({ op: "delete", documentUuid: document_uuid, names });
        return json(result);
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "bind_variable",
    {
      title: "Bind layers to a colour token",
      description:
        "Binds layers' fill or stroke to a colour token and gives them its colour in their " +
        "mode now; name null unbinds them (their colour stays).",
      inputSchema: {
        node_ids: z.array(z.string()).min(1).describe("Node ids from get_metadata."),
        name: z.string().min(1).nullable().describe("Token name; null to unbind."),
        property: z.enum(["fill", "stroke"]).default("fill"),
        document_uuid: documentUuid,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ node_ids, name, property, document_uuid }) => {
      try {
        const { result } = await tokens<BindResult>({
          op: "bind",
          documentUuid: document_uuid,
          nodeIds: node_ids,
          name,
          property,
        });
        return json(result);
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "set_variable_mode",
    {
      title: "Switch colour mode (theme)",
      description:
        "Switches the document to another mode (theme), or — with node_ids — gives artboards " +
        "or groups a mode of their own, so one screen can show Dark beside another in Light, " +
        "as Figma's explicit variable modes. mode null with node_ids removes their own mode. " +
        "Bound layers are recoloured at once.",
      inputSchema: {
        mode: z.string().min(1).nullable().describe("A mode from get_variable_defs."),
        node_ids: z
          .array(z.string())
          .optional()
          .describe("Artboards or groups; omit for the whole document."),
        document_uuid: documentUuid,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ mode, node_ids, document_uuid }) => {
      try {
        const { result } = await tokens<ModeResult>({
          op: "mode",
          documentUuid: document_uuid,
          mode,
          nodeIds: node_ids,
        });
        return json(result);
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "edit_variables",
    {
      title: "Edit colour tokens in Affinity",
      description:
        "Opens a window in Affinity with the tokens as a table — a row per token, a column per " +
        "mode — a switch for the document's mode, and a switch per layer that keeps its own " +
        "mode (or follows the document); its last row adds a token and a Delete box per row " +
        "deletes one. The user edits colours there with " +
        "Affinity's colour picker and presses OK; the changes are applied and bound layers " +
        "recoloured. The call waits until the window is closed (up to 30 minutes) and returns " +
        "what changed; Affinity is blocked meanwhile. prefix limits the table to tokens whose " +
        "names start with it — the window does not scroll, so keep it under about 30 rows.",
      inputSchema: {
        prefix: z.string().optional().describe("Only tokens whose names start with this, e.g. text/."),
        document_uuid: documentUuid,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ prefix, document_uuid }) => {
      try {
        const { result } = await tokens<EditResult>(
          { op: "edit", documentUuid: document_uuid, prefix },
          30 * 60_000,
        );
        return json(result);
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "sync_variables",
    {
      title: "Live colour tokens",
      description:
        "start: runs a timer inside Affinity that keeps bound layers in step with the token " +
        "swatches, like Affinity's global colours — editing a swatch recolours the layers that " +
        "use it in that mode; recolouring a bound layer by hand unbinds it, as Figma detaches a " +
        "layer from a variable. It runs until stop, the document closes or Affinity quits; " +
        "start it again after reopening the document. stop: ends it.",
      inputSchema: {
        action: z.enum(["start", "stop"]),
        interval_ms: z.number().int().min(250).max(10_000).default(1000).describe("How often to check."),
        document_uuid: documentUuid,
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async ({ action, interval_ms, document_uuid }) => {
      try {
        if (action === "stop") {
          const { result } = await tokens<{ marked: number }>({
            op: "sync",
            documentUuid: document_uuid,
            syncId: null,
          });
          return json({ stopped: result.marked > 0 });
        }
        const syncId = randomUUID();
        // A script with a live timer never returns: give it a moment, then check its mark.
        try {
          await tokens({ op: "sync", documentUuid: document_uuid, syncId, intervalMs: interval_ms }, 4000);
        } catch (error) {
          if (
            !(
              error instanceof AffinityError &&
              error.code === "unavailable" &&
              /timed out/i.test(error.message)
            )
          )
            throw error;
        }
        const { result } = await tokens<TokensResult>({ op: "read", documentUuid: document_uuid });
        if (result.sync !== syncId) return failure(new Error("The sync timer did not start."));
        return json({ started: true, document: result.document, tokens: result.tokens.length });
      } catch (error) {
        return failure(error);
      }
    },
  );

  server.registerTool(
    "install_scripts",
    {
      title: "Put the token scripts in Affinity's Scripts panel",
      description:
        "Saves scripts to Affinity's script library, so the user can run them from the Scripts " +
        "panel (Window ▸ Scripting ▸ Scripts Library) without Claude: " +
        LIBRARY_SCRIPTS.map((s) => `"${s.title}" — ${s.description}`).join(" ") +
        " Affinity has no way for a script to add a menu item or a shortcut; the panel is the " +
        "place. A script already there with the same code is left alone.",
      inputSchema: {},
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    async () => {
      try {
        const listed = textOf(await affinity.callTool("list_library_scripts", {}));
        const have = new Set(
          listed
            // "Colour Tokens, Next Theme, "
            .split(/[\n,]/)
            .map((l) => l.replace(/^[-*\s]+/, "").trim())
            .filter(Boolean),
        );
        const out: { title: string; status: "installed" | "unchanged" | "outdated" }[] = [];
        for (const script of LIBRARY_SCRIPTS) {
          if (have.has(script.title)) {
            const current = textOf(await affinity.callTool("read_library_script", { title: script.title }));
            if (current.includes(script.code.trim())) {
              out.push({ title: script.title, status: "unchanged" });
              continue;
            }
            // Affinity's MCP cannot overwrite or delete a library script
            out.push({ title: script.title, status: "outdated" });
            continue;
          }
          const res = await affinity.callTool("save_script_to_library", {
            title: script.title,
            description: script.description,
            code: script.code,
          });
          if (res.isError) throw new Error(`Saving "${script.title}" failed: ${textOf(res)}`);
          out.push({ title: script.title, status: "installed" });
        }
        const outdated = out.filter((s) => s.status === "outdated").map((s) => s.title);
        return json({
          scripts: out,
          ...(outdated.length
            ? {
                outdated:
                  `An older ${outdated.join(" and ")} is in the library, and Affinity cannot replace it from here: ` +
                  "delete it in the Scripts Library panel, then call install_scripts again.",
              }
            : {}),
          panel: "Window ▸ Scripting ▸ Scripts Library",
          enable: "Settings ▸ Scripting ▸ Enable Affinity Scripting (the panel runs nothing without it)",
        });
      } catch (error) {
        return failure(error);
      }
    },
  );

  registerSpecTools(server, affinity, exportDir);

  return server;
}

export function toXml(node: MetadataNode, indent = ""): string {
  const attrs = [
    `id="${node.id}"`,
    `name="${escapeXml(node.name)}"`,
    `x="${node.x}"`,
    `y="${node.y}"`,
    `width="${node.width}"`,
    `height="${node.height}"`,
    node.hidden ? `hidden="true"` : "",
    node.locked ? `locked="true"` : "",
    node.artboard ? `artboard="true"` : "",
    node.omittedChildren ? `omitted-children="${node.omittedChildren}"` : "",
  ]
    .filter(Boolean)
    .join(" ");
  const children = node.children ?? [];
  if (children.length === 0) return `${indent}<${node.type} ${attrs} />`;
  const inner = children.map((child) => toXml(child, `${indent}  `)).join("\n");
  return `${indent}<${node.type} ${attrs}>\n${inner}\n${indent}</${node.type}>`;
}

function escapeXml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll("\n", "&#10;");
}

export function compareVersions(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return Math.sign(d);
  }
  return 0;
}
