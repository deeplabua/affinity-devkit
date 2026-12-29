// A stand-in for Affinity's built-in MCP server (HTTP + SSE), for tests. It
// runs submitted scripts in a Node vm against a small fake SDK.
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import vm from "node:vm";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { SSEServerTransport } from "@modelcontextprotocol/sdk/server/sse.js";
import { z } from "zod";
import { encodePng } from "../png.js";

export interface FakeNode {
  id: bigint;
  type: string;
  name: string;
  box: [number, number, number, number];
  hidden?: boolean;
  locked?: boolean;
  /** layer tags (token.name, token.fill…) */
  tags?: Record<string, string>;
  /** solid fill, #RRGGBB */
  fill?: string;
  children?: FakeNode[];
  opacity?: number;
  blendMode?: string;
  /** points of a pressure curve, when the layer has one */
  pressure?: number;
  /** nodes in the mask slot (live filters) */
  enclosure?: FakeNode[];
}

class SolidFill {
  constructor(readonly colour: { getRGBA8: () => { r: number; g: number; b: number; alpha: number } }) {}
}

function solidFill(hex: string) {
  const n = Number.parseInt(hex.slice(1), 16);
  return new SolidFill({
    getRGBA8: () => ({ r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, alpha: 255 }),
  });
}

export interface FakeDocument {
  title: string;
  path: string;
  sessionUuid: string;
  spreads: FakeNode[];
  currentSpread?: number;
  selection?: number;
}

export interface MockState {
  documents: FakeDocument[];
  current: number;
  calls: string[];
  /** Affinity's script library: title → code */
  library?: Map<string, string>;
  /** id of the last node made */
  nextId?: bigint;
}

export const JPEG_BASE64 = Buffer.from("fake-jpeg").toString("base64");

export function sampleDocument(): FakeDocument {
  return {
    title: "calendar",
    path: "/Users/me/calendar.af",
    sessionUuid: "DOC-1",
    selection: 1,
    spreads: [
      {
        id: 100n,
        type: "SpreadNode",
        name: "Spread",
        box: [0, 0, 1000, 800],
        children: [
          {
            id: 101n,
            type: "GroupNode",
            name: 'Card "A" <b>',
            box: [10, 20, 300.456, 200],
            children: [
              { id: 102n, type: "ArtTextNode", name: "Title", box: [12, 22, 100, 20] },
              { id: 103n, type: "ImageNode", name: "photo.png", box: [12, 50, 200, 100], hidden: true },
            ],
          },
          { id: 104n, type: "ShapeNode", name: "Rectangle", box: [400, 20, 100, 100], locked: true },
        ],
      },
      { id: 200n, type: "SpreadNode", name: "Spread", box: [0, 0, 500, 500], children: [] },
    ],
  };
}

function remove(from: FakeNode, node: FakeNode): void {
  from.children = from.children?.filter((c) => c !== node);
  for (const c of from.children ?? []) remove(c, node);
}

function move(node: FakeNode, dx: number, dy: number): void {
  node.box[0] += dx;
  node.box[1] += dy;
  for (const c of node.children ?? []) move(c, dx, dy);
}

/**
 * What spec-build-script.ts needs of the SDK: definitions are FakeNodes, and commands
 * change the fake document when executed.
 */
function buildSdk(state: MockState, wrapNode: (n: FakeNode) => unknown): Record<string, unknown> {
  type Wrapped = { raw: FakeNode };
  // biome-ignore lint/suspicious/noExplicitAny: a stand-in that accepts any call
  const anything = (): any =>
    new Proxy(() => {}, {
      get: (_, key) => (key === Symbol.toPrimitive ? () => 0 : anything()),
      set: () => true,
      apply: () => anything(),
      has: () => true,
    });
  const names = new Proxy({}, { get: (_, key) => key, has: () => true });
  const def = (type: string, box: FakeNode["box"], more: Partial<FakeNode> = {}) => {
    const node: FakeNode = { id: 0n, type, name: "", box, children: [], ...more };
    return Object.defineProperty(node, "userDescription", {
      set: (name: string) => {
        node.name = name;
      },
    });
  };
  const hexOf = (fill: { hex?: string }) => (fill?.hex ? { fill: fill.hex } : {});
  type Rect = { x: number; y: number; width: number; height: number };
  const two = (v: number) => v.toString(16).padStart(2, "0");
  return {
    "/units.js": { UnitType: names },
    "/selections.js": { Selection: { create: (_: unknown, nodes: unknown) => [nodes].flat() } },
    "affinity:commands": { InsertionMode: names },
    "affinity:dom": { NodeMoveType: names, NodeChildType: names },
    "affinity:geometry": { ShapeCornerType: names },
    "affinity:raster": {
      RasterExtendType: names,
      RasterResamplerType: names,
      RasterFormat: { IA8: { value: 2 }, RGBA8: { value: 4 }, RGBA16: { value: 5 }, RGBAUF: { value: 8 } },
    },
    "affinity:linestyles": { LineCap: names, LineJoin: names, LineType: names, StrokeAlignment: names },
    "affinity:story": { ParagraphAlignXType: names, ParagraphLeadingType: names },
    "affinity:common": { BlendMode: names },
    "/commands.js": {
      SpatialAnchor: names,
      DocumentCommand: new Proxy(
        {},
        {
          get:
            (_, command: string) =>
            (nodes: Wrapped[], value: unknown, ...rest: unknown[]) => ({
              run: () => {
                state.calls.push(command);
                if (command === "createSetOpacity") for (const n of nodes) n.raw.opacity = value as number;
                if (command === "createTransform")
                  for (const n of nodes) {
                    const { data } = value as { data: number[] };
                    move(n.raw, data[2] as number, data[5] as number);
                  }
                if (command === "createSetTagValueForKey")
                  for (const n of nodes) {
                    n.raw.tags ??= {};
                    n.raw.tags[value as string] = rest[0] as string;
                  }
              },
            }),
        },
      ),
      AddChildNodesCommandBuilder: {
        create: () => {
          let target: Wrapped;
          const defs: FakeNode[] = [];
          return {
            setInsertionTarget: (t: Wrapped) => {
              target = t;
            },
            setInsertionMode: () => {},
            addNode: (d: FakeNode) => defs.push(d),
            createCommand: (_select: boolean, slot?: string) => {
              const command = {
                newNodes: [] as unknown[],
                run: () => {
                  for (const d of defs) d.id = state.nextId = (state.nextId ?? 1000n) + 1n;
                  const key = slot === "Enclosure" ? "enclosure" : "children";
                  target.raw[key] = [...(target.raw[key] ?? []), ...defs];
                  // Affinity hands them back last first
                  command.newNodes = defs.map((d) => wrapNode(d)).reverse();
                },
              };
              return command;
            },
          };
        },
      },
    },
    "/nodes.js": new Proxy(
      {
        ContainerNodeDefinition: { create: () => def("ContainerNode", [0, 0, 0, 0]) },
        ShapeNodeDefinition: {
          create: (_: unknown, r: Rect, fill: { hex?: string }) =>
            def("ShapeNode", [r.x, r.y, r.width, r.height], hexOf(fill)),
        },
        PolyCurveNodeDefinition: {
          create: (_: unknown, fill: { hex?: string }, __: unknown, style: { pressure?: number }) =>
            def("PolyCurveNode", [0, 0, 1, 1], { ...hexOf(fill), pressure: style.pressure }),
        },
        ArtTextNodeDefinition: {
          createFromStoryBuilder: (p: { x: number; y: number }) => def("ArtTextNode", [p.x, p.y, 10, 10]),
        },
        DiffuseFilterRasterNodeDefinition: { create: () => def("DiffuseFilterRasterNode", [0, 0, 0, 0]) },
      },
      { get: (t, key) => t[key as keyof typeof t] ?? anything() },
    ),
    "/shapes.js": { ShapeRectangle: { create: anything }, ShapeEllipse: { create: anything } },
    "/geometry.js": {
      Rectangle: class {
        constructor(
          readonly x: number,
          readonly y: number,
          readonly width: number,
          readonly height: number,
        ) {}
      },
      Transform: { createIdentity: () => ({ data: [1, 0, 0, 0, 1, 0] }) },
      PolyCurve: { create: anything },
      CurveBuilder: {
        create: () => {
          let points = 1;
          const b = {
            beginXY: () => {},
            lineToXY: () => {},
            close: () => {},
            addBezierXY: () => {
              points++;
            },
            createCurve: () => points,
          };
          return b;
        },
      },
    },
    "/fills.js": {
      FillDescriptor: {
        createNone: () => ({}),
        createSolid: (hex: string) => ({ hex }),
        create: () => ({}),
      },
      GradientFill: { create: anything },
      GradientFillType: names,
      BitmapFill: { create: anything },
    },
    "/colours.js": {
      Colour: {
        createRGBA8: (c: { r: number; g: number; b: number }) => `#${two(c.r)}${two(c.g)}${two(c.b)}`,
      },
      Gradient: { create: anything },
    },
    "/linestyle.js": {
      LineStyle: { create: () => ({}) },
      LineStyleDescriptor: {
        createDefault: () => ({}),
        create: (_: unknown, o: { pressure?: number }) => ({ pressure: o.pressure }),
      },
    },
    "/rasterobject.js": {
      Bitmap: {
        loadFromFile: (path: string) => {
          const bytes = readFileSync(path);
          state.calls.push(`bitmap:${bytes.length}`);
          const grey = bytes.toString("latin1", 1, 4) === "PNG" && bytes[25] === 0;
          const copyTo = (to: { format: { value: number } }) =>
            state.calls.push(`recolour:${to.format.value}`);
          return { width: 10, height: 10, format: { value: grey ? 2 : 4 }, copyTo };
        },
        create: (width: number, height: number, format: unknown) => ({ width, height, format }),
      },
    },
    "/storybuilder.js": { StoryBuilder: { create: anything } },
    "/fonts.js": { Font: { all: [], create: anything }, FontWeight: names, FontWidth: names },
  };
}

function fakeSdk(state: MockState) {
  const wrapNode = (n: FakeNode, parent: unknown, spread: unknown): Record<string | symbol, unknown> => {
    const node: Record<string | symbol, unknown> = {
      raw: n,
      nodeId: n.id,
      getSpreadVisibleBox: () => ({ x: n.box[0], y: n.box[1], width: n.box[2], height: n.box[3] }),
      delete: () => {
        for (const d of state.documents) for (const s of d.spreads) remove(s, n);
      },
      description: n.name,
      isVisible: !n.hidden,
      isLocked: !!n.locked,
      spreadBaseBox: { x: n.box[0], y: n.box[1], width: n.box[2], height: n.box[3] },
      [Symbol.toStringTag]: n.type,
      parent,
      isSameNode: (other: { nodeId: bigint }) => other.nodeId === n.id,
      isContainerNode: n.type === "ContainerNode",
      tagInterface: {
        hasKey: (k: string) => k in (n.tags ?? {}),
        getValueForKey: (k: string) => n.tags?.[k],
      },
      brushFillDescriptor: n.fill ? { fill: solidFill(n.fill) } : null,
    };
    node.spread = spread ?? node;
    node.children = (n.children ?? []).map((c) => wrapNode(c, node, spread ?? node));
    return node;
  };
  const wrapDoc = (d: FakeDocument) => {
    const spreads = d.spreads.map((s) => wrapNode(s, null, null));
    return {
      title: d.title,
      get path() {
        return d.path;
      },
      sessionUuid: d.sessionUuid,
      isDirty: false,
      spreads,
      dpi: 72,
      saveAs: (path: string) => {
        writeFileSync(path, `af:${d.title}`);
        d.path = path;
      },
      save: () => writeFileSync(d.path, `af:${d.title}`),
      setBlendMode: (mode: string, _pass: boolean, node: { raw: FakeNode }) => {
        node.raw.blendMode = mode;
      },
      executeCommand: (command: { run?: () => void }) => command.run?.(),
      currentSpread: spreads[d.currentSpread ?? 0],
      selection: { nodes: Array.from({ length: d.selection ?? 0 }) },
      isSameObject: (other: { sessionUuid: string }) => other.sessionUuid === d.sessionUuid,
      // a PNG of the spread: white, with every visible shape red
      export: (
        path: string,
        _options: unknown,
        area: { spreads: string },
        asked?: { width: number; height: number },
      ) => {
        const spread = d.spreads[Number(area.spreads) - 1] as FakeNode;
        // as Affinity does: the size asked for sets the scale of the current spread
        const shown = d.spreads[d.currentSpread ?? 0] as FakeNode;
        const k = (asked?.width ?? shown.box[2]) / shown.box[2];
        const size = { width: Math.round(spread.box[2] * k), height: Math.round(spread.box[3] * k) };
        const data = Buffer.alloc(size.width * size.height * 4, 255);
        const paint = (n: FakeNode) => {
          if (n.hidden) return;
          if (n.type === "ShapeNode")
            for (let y = Math.round(n.box[1] * k); y < Math.round((n.box[1] + n.box[3]) * k); y++)
              for (let x = Math.round(n.box[0] * k); x < Math.round((n.box[0] + n.box[2]) * k); x++)
                data.fill(
                  Buffer.from([255, 0, 0, 255]),
                  (y * size.width + x) * 4,
                  (y * size.width + x) * 4 + 4,
                );
          for (const c of n.children ?? []) paint(c);
        };
        paint(spread);
        // as Affinity does in a document of several spreads
        const file = d.spreads.length > 1 ? path.replace(/(\.\w+)$/, "_1$1") : path;
        writeFileSync(file, encodePng({ width: size.width, height: size.height, data }));
        state.calls.push(`export:${area.spreads}:${size.width}x${size.height}`);
        return { all: [{ path: file }] };
      },
    };
  };
  const permissionKeys = ["FileSystem", "Network", "GenAI"];
  const modules: Record<string, unknown> = {
    ...buildSdk(state, (n) => wrapNode(n, null, null)),
    "/document.js": {
      NewDocumentOptions: { createDefault: () => ({}) },
      Document: {
        create: (o: { width: number; height: number }) => {
          const id = (state.nextId ?? 1000n) + 1n;
          state.nextId = id;
          const d: FakeDocument = {
            title: "<Untitled>",
            path: "",
            sessionUuid: `NEW-${state.documents.length}`,
            spreads: [
              { id, type: "SpreadNode", name: "Spread", box: [0, 0, o.width, o.height], children: [] },
            ],
          };
          state.documents.push(d);
          state.current = state.documents.length - 1;
          return wrapDoc(d);
        },
        get all() {
          return state.documents.map(wrapDoc);
        },
        get current() {
          const d = state.documents[state.current];
          return d ? wrapDoc(d) : null;
        },
      },
      FileExportOptions: { createWithPresetName: (name: string) => ({ name }) },
      FileExportArea: { createForSpreads: (spreads: string) => ({ spreads }) },
    },
    "/application.js": {
      Application: {
        shortVersion: "3.3.3.5004",
        version: "Affinity 3.3.3.5004 MacOS",
        platformName: "MacOS",
      },
    },
    "/environment.js": {
      Environment: { sdkVersionStr: "0.1", hasPermission: (p: number) => p === 0 },
    },
    "/fs.js": {
      File: { readAll: (path: string) => new Uint8Array(readFileSync(path)) },
      fs: { remove: (path: string) => rmSync(path, { force: true }) },
    },
    "affinity:application": {
      EnvironmentPermission: { keys: permissionKeys, FileSystem: 0, Network: 1, GenAI: 2 },
    },
  };
  return (id: string) => {
    if (!(id in modules)) throw new Error(`Cannot find module '${id}'`);
    return modules[id];
  };
}

export async function startMockAffinity(state: MockState) {
  const transports = new Map<string, SSEServerTransport>();

  const newServer = () => {
    const server = new McpServer({ name: "Affinity", version: "1.0.0" });
    let preambleRead = false;
    server.registerTool(
      "read_sdk_documentation_topic",
      { inputSchema: { filename: z.string() } },
      async ({ filename }) => {
        state.calls.push(`read:${filename}`);
        if (filename === "preamble") preambleRead = true;
        else if (!preambleRead) {
          return {
            isError: true,
            content: [{ type: "text", text: "The preamble documentation topic has not yet been read" }],
          };
        }
        return { content: [{ type: "text", text: `topic ${filename}` }] };
      },
    );
    server.registerTool("list_library_scripts", {}, async () => ({
      content: [
        { type: "text", text: [...(state.library ?? new Map()).keys()].map((t) => `${t}, `).join("") },
      ],
    }));
    server.registerTool("read_library_script", { inputSchema: { title: z.string() } }, async ({ title }) => ({
      content: [{ type: "text", text: state.library?.get(title) ?? "" }],
    }));
    server.registerTool(
      "save_script_to_library",
      { inputSchema: { title: z.string(), description: z.string(), code: z.string() } },
      async ({ title, code }) => {
        state.calls.push(`save:${title}`);
        state.library ??= new Map();
        state.library.set(title, code);
        return { content: [{ type: "text", text: "Saved" }] };
      },
    );
    server.registerTool("execute_script", { inputSchema: { script: z.string() } }, async ({ script }) => {
      state.calls.push("execute_script");
      const lines: string[] = [];
      const log = (...args: unknown[]) => lines.push(args.map(String).join(" "));
      try {
        vm.runInNewContext(script, {
          require: fakeSdk(state),
          console: { log, warn: log, error: log },
        });
      } catch (error) {
        lines.push(String((error as Error).stack ?? error));
      }
      return { content: [{ type: "text", text: `${lines.join("\n")}\n ` }] };
    });
    const render = (name: string) => async (args: { document_session_uuid: string }) => {
      state.calls.push(`${name}:${JSON.stringify(args)}`);
      if (!state.documents.some((d) => d.sessionUuid === args.document_session_uuid)) {
        return {
          isError: true,
          content: [{ type: "text" as const, text: "No document with that Uuid exists." }],
        };
      }
      return { content: [{ type: "image" as const, data: JPEG_BASE64, mimeType: "image/jpeg" }] };
    };
    server.registerTool(
      "render_spread",
      { inputSchema: { document_session_uuid: z.string(), spread_index: z.number() } },
      render("render_spread"),
    );
    server.registerTool(
      "render_selection",
      { inputSchema: { document_session_uuid: z.string() } },
      render("render_selection"),
    );
    return server;
  };

  const httpServer = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (req.method === "GET" && url.pathname === "/sse") {
      const transport = new SSEServerTransport("/message", res);
      transports.set(transport.sessionId, transport);
      res.on("close", () => transports.delete(transport.sessionId));
      await newServer().connect(transport);
      return;
    }
    if (req.method === "POST" && url.pathname === "/message") {
      const transport = transports.get(url.searchParams.get("sessionId") ?? "");
      if (!transport) {
        res.writeHead(404).end();
        return;
      }
      await transport.handlePostMessage(req, res);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
  const { port } = httpServer.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/sse`,
    close: async () => {
      for (const t of transports.values()) await t.close();
      httpServer.closeAllConnections();
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    },
  };
}
