import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AffinityClient, AffinityError, parseScriptOutput } from "./affinity-client.js";
import { decodePng, encodePng } from "./png.js";
import { MARKER } from "./script-wrapper.js";
import { compareVersions, createServer } from "./server.js";
import { JPEG_BASE64, type MockState, sampleDocument, startMockAffinity } from "./test/mock-affinity.js";
import { VERSION } from "./version.js";

let state: MockState;
let mock: Awaited<ReturnType<typeof startMockAffinity>>;
let affinity: AffinityClient;
let client: Client;
let exportDir: string;

async function connect(url: string | string[]) {
  affinity = new AffinityClient({ url, timeoutMs: 5000 });
  const [a, b] = InMemoryTransport.createLinkedPair();
  exportDir = mkdtempSync(join(tmpdir(), "affinity-devkit-test-"));
  await createServer(affinity, { exportDir }).connect(a);
  client = new Client({ name: "test", version: "0" });
  await client.connect(b);
}

async function call(name: string, args: Record<string, unknown> = {}) {
  return (await client.callTool({ name, arguments: args })) as CallToolResult;
}

function textOf(res: CallToolResult): string {
  return res.content.map((c) => (c.type === "text" ? c.text : `[${c.type}]`)).join("\n");
}

beforeEach(async () => {
  state = { documents: [sampleDocument()], current: 0, calls: [] };
  mock = await startMockAffinity(state);
  await connect(mock.url);
});

afterEach(async () => {
  await client.close();
  await affinity.close();
  await mock.close();
});

describe("connection", () => {
  it("tries the next address when the first refuses", async () => {
    await client.close();
    await affinity.close();
    // port 1 on loopback: nothing listens there
    await connect(["http://127.0.0.1:1/sse", mock.url]);
    const status = JSON.parse(textOf(await call("get_status")));
    expect(status.available).toBe(true);
    expect(affinity.url.href).toBe(mock.url);
  });

  it("names every address it tried", async () => {
    const lost = new AffinityClient({ url: ["http://127.0.0.1:1/sse", "http://127.0.0.1:2/sse"] });
    await expect(lost.connection()).rejects.toThrow(/127\.0\.0\.1:1: .*127\.0\.0\.1:2: /);
  });
});

it("has one version in the package, the lock file and the plugin", () => {
  const read = (path: string) => JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
  expect(read("../package.json").version).toBe(VERSION);
  expect(read("../package-lock.json").version).toBe(VERSION);
  expect(read("../.claude-plugin/plugin.json").version).toBe(VERSION);
  expect(read("../.mcp.json").mcpServers.affinity.args.at(-1)).toBe(`@deeplabua/affinity-devkit@^${VERSION}`);
});

describe("tools", () => {
  it("lists the tools", async () => {
    const { tools } = await client.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual([
      "bind_variable",
      "create_from_spec",
      "delete_variable",
      "edit_variables",
      "execute_script",
      "export",
      "export_tokens",
      "get_design_context",
      "get_metadata",
      "get_screenshot",
      "get_status",
      "get_variable_defs",
      "import_tokens",
      "install_scripts",
      "save_document",
      "set_variable",
      "set_variable_mode",
      "sync_variables",
    ]);
  });

  it("install_scripts saves the token scripts once", async () => {
    const first = JSON.parse(textOf(await call("install_scripts")));
    expect(first.scripts).toEqual([
      { title: "Colour Tokens", status: "installed" },
      { title: "Next Theme", status: "installed" },
    ]);
    expect(state.library?.get("Next Theme")).toContain("const tokenScript = function tokenScript(");
    const again = JSON.parse(textOf(await call("install_scripts")));
    expect(again.scripts.map((s: { status: string }) => s.status)).toEqual(["unchanged", "unchanged"]);
    expect(state.calls.filter((c) => c.startsWith("save:"))).toHaveLength(2);
    // Affinity cannot overwrite a library script: an old one is reported, not saved
    state.library?.set("Next Theme", "old code");
    const old = JSON.parse(textOf(await call("install_scripts")));
    expect(old.scripts[1]).toEqual({ title: "Next Theme", status: "outdated" });
    expect(old.outdated).toMatch(/delete it in the Scripts Library panel/);
    expect(state.calls.filter((c) => c.startsWith("save:"))).toHaveLength(2);
  });

  it("the library scripts parse as plain JavaScript", async () => {
    const { LIBRARY_SCRIPTS } = await import("./library-scripts.js");
    for (const s of LIBRARY_SCRIPTS) expect(() => new Function(s.code)).not.toThrow();
  });

  it("get_status reads the preamble first and reports documents", async () => {
    const res = await call("get_status");
    expect(res.isError).toBeFalsy();
    const status = JSON.parse(textOf(res));
    expect(status).toMatchObject({
      available: true,
      supported: true,
      version: "3.3.3.5004",
      permissions: { FileSystem: true, Network: false, GenAI: false },
      documents: [{ title: "calendar", sessionUuid: "DOC-1", isCurrent: true, spreadCount: 2 }],
    });
    expect(state.calls[0]).toBe("read:preamble");
  });

  it("keeps one connection: the preamble is read once", async () => {
    await call("get_status");
    await call("get_metadata");
    expect(state.calls.filter((c) => c === "read:preamble")).toHaveLength(1);
  });

  it("get_status reports Affinity as unavailable", async () => {
    await client.close();
    await mock.close();
    await connect(mock.url);
    const res = await call("get_status");
    expect(res.isError).toBeFalsy();
    expect(JSON.parse(textOf(res))).toMatchObject({ available: false });
  });

  it("get_metadata outlines the current spread with escaped names and string ids", async () => {
    const res = await call("get_metadata");
    expect(res.isError).toBeFalsy();
    expect(textOf(res)).toBe(
      [
        '<!-- document="calendar" sessionUuid="DOC-1" spread_index=0 nodes=5 -->',
        '<Spread id="100" name="Spread" x="0" y="0" width="1000" height="800">',
        '  <Group id="101" name="Card &quot;A&quot; &lt;b&gt;" x="10" y="20" width="300.46" height="200">',
        '    <ArtText id="102" name="Title" x="12" y="22" width="100" height="20" />',
        '    <Image id="103" name="photo.png" x="12" y="50" width="200" height="100" hidden="true" />',
        "  </Group>",
        '  <Shape id="104" name="Rectangle" x="400" y="20" width="100" height="100" locked="true" />',
        "</Spread>",
      ].join("\n"),
    );
  });

  it("get_design_context describes a node with geometry relative to its parent", async () => {
    const res = await call("get_design_context", { node_id: "101" });
    expect(res.isError).toBeFalsy();
    const out = JSON.parse(textOf(res));
    expect(out.document).toEqual({ title: "calendar", sessionUuid: "DOC-1" });
    expect(out.root).toMatchObject({ id: "101", x: 10, y: 20 });
    expect(out.root.children[0]).toMatchObject({ id: "102", name: "Title", relative: { x: 2, y: 2 } });
    expect(out.root.children[1]).toMatchObject({ id: "103", hidden: true });
  });

  it("get_metadata starts from a node and honours max_depth", async () => {
    const res = await call("get_metadata", { node_id: "101", max_depth: 0 });
    expect(textOf(res)).toContain("spread_index=0 nodes=1 truncated");
    expect(textOf(res)).toContain('<Group id="101" name="Card &quot;A&quot; &lt;b&gt;" x="10" y="20"');
    expect(textOf(res)).toContain('omitted-children="2" />');
  });

  it("get_metadata honours max_nodes", async () => {
    const res = await call("get_metadata", { max_nodes: 2 });
    expect(textOf(res)).toContain("nodes=2 truncated");
  });

  it("get_metadata reports an unknown node as a clean error", async () => {
    const res = await call("get_metadata", { node_id: "999" });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toBe('No node with id 999 in "calendar"');
  });

  it("get_metadata reports a missing spread and an unknown document", async () => {
    expect(textOf(await call("get_metadata", { spread_index: 5 }))).toContain("the document has 2");
    expect(textOf(await call("get_metadata", { document_uuid: "NOPE" }))).toContain(
      "No open document with sessionUuid NOPE",
    );
  });

  it("get_screenshot renders the current spread", async () => {
    const res = await call("get_screenshot");
    expect(res.isError).toBeFalsy();
    expect(res.content[1]).toEqual({ type: "image", data: JPEG_BASE64, mimeType: "image/jpeg" });
    expect(state.calls).toContain('render_spread:{"document_session_uuid":"DOC-1","spread_index":0}');
  });

  it("get_screenshot renders the selection, and refuses an empty one", async () => {
    expect((await call("get_screenshot", { target: "selection" })).isError).toBeFalsy();
    expect(state.calls).toContain('render_selection:{"document_session_uuid":"DOC-1"}');
    state.documents[0] = { ...sampleDocument(), selection: 0 };
    const res = await call("get_screenshot", { target: "selection" });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain("Nothing is selected");
  });

  it("get_screenshot renders one node by id as a PNG and leaves no file behind", async () => {
    const res = await call("get_screenshot", { node_id: "104", max_side: 100 });
    expect(res.isError).toBeFalsy();
    expect(textOf(res)).toContain('Shape "Rectangle" (104) on spread 0, 100×100 px at 1×');
    const image = res.content[1] as { data: string; mimeType: string };
    expect(image.mimeType).toBe("image/png");
    const png = decodePng(Buffer.from(image.data, "base64"));
    expect([png.width, png.height]).toEqual([100, 100]);
    expect([...png.data.subarray(0, 4)]).toEqual([255, 0, 0, 255]);
    expect(state.calls).toContain("export:1:1000x800");
    expect(state.calls.some((c) => c.startsWith("render_"))).toBe(false);
    expect(readdirSync(exportDir)).toEqual([]);
    expect(textOf(await call("get_screenshot", { node_id: "999" }))).toContain("No node with id 999");
  });

  it("execute_script returns the console output", async () => {
    const res = await call("execute_script", { script: "console.log('hi', 1 + 1)" });
    expect(textOf(res).trim()).toBe("hi 2");
  });
});

describe("parseScriptOutput", () => {
  it("separates the result from other output", () => {
    const out = `before\n${MARKER}{"ok":true,"result":{"a":1}}\nafter\n `;
    expect(parseScriptOutput(out)).toEqual({ result: { a: 1 }, log: "before\nafter" });
  });

  it("throws a script error with the log", () => {
    const out = `noise\n${MARKER}{"ok":false,"error":"boom"}`;
    expect(() => parseScriptOutput(out)).toThrowError(new AffinityError("boom", "script_error", "noise"));
  });

  it("throws when there is no result line", () => {
    expect(() => parseScriptOutput("SyntaxError: x")).toThrowError(/returned no result/);
  });
});

describe("compareVersions", () => {
  it("compares dotted versions", () => {
    expect(compareVersions("3.3.3.5004", "3.3")).toBe(1);
    expect(compareVersions("3.3", "3.3.0")).toBe(0);
    expect(compareVersions("3.2.9", "3.3")).toBe(-1);
  });
});

describe("colour tokens", () => {
  beforeEach(() => {
    const spread = state.documents[0]?.spreads[0];
    spread?.children?.push(
      {
        id: 300n,
        type: "ContainerNode",
        name: "Tokens",
        box: [1100, 0, 104, 48],
        tags: { "token.sync": "S1" },
        children: [
          {
            id: 301n,
            type: "ShapeNode",
            name: "brand",
            box: [1100, 0, 48, 48],
            fill: "#0078ff",
            tags: { "token.name": "brand" },
          },
          {
            id: 302n,
            type: "ShapeNode",
            name: "ink",
            box: [1156, 0, 48, 48],
            fill: "#111111",
            tags: { "token.name": "ink" },
          },
        ],
      },
      {
        id: 310n,
        type: "ShapeNode",
        name: "A",
        box: [0, 0, 10, 10],
        fill: "#0078ff",
        tags: { "token.fill": "brand" },
      },
      {
        id: 311n,
        type: "ShapeNode",
        name: "B",
        box: [0, 0, 10, 10],
        fill: "#ff0000",
        tags: { "token.fill": "brand" },
      },
      {
        id: 312n,
        type: "ShapeNode",
        name: "C",
        box: [0, 0, 10, 10],
        fill: "#00ff00",
        tags: { "token.stroke": "gone" },
      },
      {
        id: 313n,
        type: "ShapeNode",
        name: "D",
        box: [0, 0, 10, 10],
        fill: "#00ff00",
        tags: { "token.fill": "" },
      },
    );
  });

  it("get_variable_defs lists tokens, their use, stale layers and unbound colours", async () => {
    const res = await call("get_variable_defs");
    expect(res.isError).toBeFalsy();
    const out = JSON.parse(textOf(res));
    // swatches made before modes existed: one mode, "Default"
    expect(out.modes).toEqual(["Default"]);
    expect(out.mode).toBe("Default");
    expect(out.tokens).toEqual([
      { name: "brand", values: { Default: "#0078ff" }, value: "#0078ff", fill: 2, stroke: 0, stale: 1 },
      { name: "ink", values: { Default: "#111111" }, value: "#111111", fill: 0, stroke: 0, stale: 0 },
    ]);
    expect(out.missing).toEqual([{ name: "gone", fill: 0, stroke: 1 }]);
    expect(out.overrides).toEqual([]);
    expect(out.sync).toBe("S1");
    expect(out.unbound).toEqual([{ value: "#00ff00", count: 2 }]);
  });

  it("get_variable_defs resolves each layer in its mode", async () => {
    const spread = state.documents[0]?.spreads[0];
    const group = spread?.children?.find((n) => n.name === "Tokens");
    if (!group) throw new Error("no Tokens group");
    group.tags = { "token.modes": '["Dark","Light"]', "token.mode": "Light" };
    group.children = [
      {
        id: 301n,
        type: "ShapeNode",
        name: "bg",
        box: [0, 0, 48, 48],
        fill: "#000000",
        tags: { "token.name": "bg", "token.mode": "Dark" },
      },
      {
        id: 302n,
        type: "ShapeNode",
        name: "bg",
        box: [56, 0, 48, 48],
        fill: "#ffffff",
        tags: { "token.name": "bg", "token.mode": "Light" },
      },
      {
        id: 303n,
        type: "ShapeNode",
        name: "fg",
        box: [0, 56, 48, 48],
        fill: "#888888",
        tags: { "token.name": "fg", "token.mode": "Dark" },
      },
    ];
    spread?.children?.push({
      id: 400n,
      type: "ContainerNode",
      name: "Dark screen",
      box: [0, 0, 100, 100],
      tags: { "token.mode": "Dark" },
      children: [
        {
          id: 401n,
          type: "ShapeNode",
          name: "card",
          box: [0, 0, 10, 10],
          fill: "#000000",
          tags: { "token.fill": "bg" },
        },
        // no Light value for fg: its Dark one counts in either mode
        {
          id: 402n,
          type: "ShapeNode",
          name: "label",
          box: [0, 0, 10, 10],
          fill: "#888888",
          tags: { "token.fill": "fg" },
        },
      ],
    });
    spread?.children?.push({
      id: 410n,
      type: "ShapeNode",
      name: "page",
      box: [0, 0, 10, 10],
      fill: "#ffffff",
      tags: { "token.fill": "bg" },
    });

    const out = JSON.parse(textOf(await call("get_variable_defs", { include_unbound: false })));
    expect(out.modes).toEqual(["Dark", "Light"]);
    expect(out.mode).toBe("Light");
    expect(out.overrides).toEqual([{ id: "400", name: "Dark screen", mode: "Dark" }]);
    const bg = out.tokens.find((t: { name: string }) => t.name === "bg");
    // A and B (bound to "brand", no swatch now) are missing; card is Dark, page is Light: both right
    expect(bg).toEqual({
      name: "bg",
      values: { Dark: "#000000", Light: "#ffffff" },
      value: "#ffffff",
      fill: 2,
      stroke: 0,
      stale: 0,
    });
    expect(out.tokens.find((t: { name: string }) => t.name === "fg")).toMatchObject({
      value: "#888888",
      stale: 0,
    });
    expect(out.missing).toEqual([
      { name: "brand", fill: 2, stroke: 0 },
      { name: "gone", fill: 0, stroke: 1 },
    ]);
  });

  it("export_tokens writes the mock's tokens as CSS", async () => {
    const res = await call("export_tokens", { format: "css" });
    expect(res.isError).toBeFalsy();
    expect(textOf(res)).toContain("--brand: #0078ff;");
  });

  it("delete_variable reports names it cannot find and changes nothing", async () => {
    const res = await call("delete_variable", { names: ["nope"] });
    expect(res.isError).toBeFalsy();
    expect(JSON.parse(textOf(res))).toEqual({ deleted: [], notFound: ["nope"], unbound: 0 });
  });

  it("bind_variable refuses an unknown token", async () => {
    const res = await call("bind_variable", { node_ids: ["310"], name: "nope" });
    expect(res.isError).toBe(true);
    expect(textOf(res)).toContain('No token named "nope"');
  });
});

describe("writing", () => {
  const rect = (name: string, x: number, more = {}) => ({
    type: "rect",
    name,
    x,
    y: 0,
    width: 10,
    height: 10,
    fill: "#112233",
    ...more,
  });
  const build = async (args: Record<string, unknown>) => {
    const res = await call("create_from_spec", args);
    if (res.isError) throw new Error(textOf(res));
    return JSON.parse(textOf(res));
  };

  it("create_from_spec makes a new document and gives effects to the right layers", async () => {
    const out = await build({
      width: 100,
      height: 50,
      background: "#ffffff",
      nodes: [
        rect("a", 0),
        rect("b", 20, { opacity: 0.5, blend_mode: "multiply" }),
        rect("c", 40, { grain: 0.02, children: [rect("inside", 41)] }),
        {
          type: "path",
          name: "line",
          d: "M0 0L9 9",
          stroke: { color: "#000", width: 2, pressure: [0, 1, 0] },
        },
      ],
    });
    expect(out.created.map((n: { name: string }) => n.name)).toEqual(["Background", "a", "b", "c", "line"]);
    expect(out.warnings).toBeUndefined();
    const doc = state.documents[1];
    expect(doc?.sessionUuid).toBe(out.document_uuid);
    const [, a, b, c, line] = doc?.spreads[0]?.children ?? [];
    expect([a?.opacity, b?.opacity, b?.blendMode]).toEqual([undefined, 0.5, "Multiply"]);
    expect(c?.children?.[0]?.name).toBe("inside");
    expect(c?.enclosure?.[0]?.type).toBe("DiffuseFilterRasterNode");
    expect(line?.pressure).toBe(3);
    // the user's document is as it was
    expect(state.documents[0]?.spreads[0]?.children).toHaveLength(2);
  });

  it("create_from_spec adds to an open document and replaces an earlier build", async () => {
    const first = await build({ document_uuid: "DOC-1", parent_id: "101", nodes: [rect("v1", 5)] });
    const card = state.documents[0]?.spreads[0]?.children?.[0];
    expect(card?.children?.at(-1)).toMatchObject({ name: "v1", box: [15, 20, 10, 10] });
    const second = await build({
      document_uuid: "DOC-1",
      parent_id: "101",
      at: [100, 100],
      replace: [first.created[0].id],
      nodes: [rect("v2", 5)],
    });
    expect(second.replaced).toBe(1);
    expect(card?.children?.map((n) => n.name)).toEqual(["Title", "photo.png", "v2"]);
    expect(card?.children?.at(-1)?.box).toEqual([105, 100, 10, 10]);
  });

  it("create_from_spec changes nothing when something is wrong", async () => {
    const before = JSON.stringify(state.documents, (_, v) => (typeof v === "bigint" ? String(v) : v));
    const bad: [Record<string, unknown>, RegExp][] = [
      [{ nodes: [rect("a", 0)] }, /needs width and height/],
      [{ width: 9, height: 9, parent_id: "101", nodes: [rect("a", 0)] }, /need document_uuid/],
      [{ document_uuid: "DOC-1", nodes: [rect("a", 0, { fill: "$x" })] }, /no token or palette colour "x"/],
      [{ document_uuid: "DOC-1", parent_id: "9", nodes: [rect("a", 0)] }, /No node with id 9/],
      [{ document_uuid: "DOC-1", replace: ["100"], nodes: [rect("a", 0)] }, /spread cannot be replaced/],
      [
        { document_uuid: "DOC-1", replace: ["101"], parent_id: "101", nodes: [rect("a", 0)] },
        /contains the parent/,
      ],
      [
        {
          width: 9,
          height: 9,
          nodes: [{ type: "image", src: "/none.png", x: 0, y: 0, width: 1, height: 1 }],
        },
        /cannot read \/none.png/,
      ],
      [{ width: 9, height: 9, tokens: { a: "red" }, nodes: [rect("a", 0)] }, /tokens.a/],
    ];
    for (const [args, message] of bad) await expect(build(args)).rejects.toThrow(message);
    expect(JSON.stringify(state.documents, (_, v) => (typeof v === "bigint" ? String(v) : v))).toBe(before);
  });

  it("create_from_spec reads a file, and images pass through the Desktop", async () => {
    const dir = mkdtempSync(join(tmpdir(), "affinity-devkit-scene-"));
    writeFileSync(join(dir, "p.png"), "12345");
    const file = join(dir, "scene.json");
    const image = { type: "image", src: join(dir, "p.png"), x: 0, y: 0, width: 5, height: 5 };
    writeFileSync(file, JSON.stringify({ width: 10, height: 10, nodes: [image], style: { name: "flat" } }));
    const out = await build({ file, width: 20 });
    expect(out.created).toHaveLength(1);
    expect(state.documents[1]?.spreads[0]?.box).toEqual([0, 0, 20, 10]);
    expect(state.calls).toContain("bitmap:5");
    expect(readdirSync(exportDir)).toEqual([]);
    writeFileSync(file, JSON.stringify({ nodes: [], widht: 3 }));
    await expect(build({ file })).rejects.toThrow(/widht/);
  });

  it("create_from_spec copies a grey image into an RGB bitmap: Affinity draws a grey fill blank", async () => {
    const src = join(mkdtempSync(join(tmpdir(), "affinity-devkit-grey-")), "g.png");
    const image = { type: "image", src, x: 0, y: 0, width: 5, height: 5 };
    const png = encodePng({ width: 1, height: 1, data: Buffer.alloc(4) });
    writeFileSync(src, png);
    await build({ width: 10, height: 10, nodes: [image] });
    expect(state.calls).not.toContain("recolour:4");
    png[25] = 0;
    writeFileSync(src, png);
    await build({ width: 10, height: 10, nodes: [image] });
    expect(state.calls).toContain("recolour:4");
  });

  it("export writes a spread or a node, whichever spread is current, and keeps existing files", async () => {
    (state.documents[0] as { currentSpread?: number }).currentSpread = 1;
    const path = join(mkdtempSync(join(tmpdir(), "affinity-devkit-out-")), "a.png");
    const res = JSON.parse(textOf(await call("export", { path, spread_index: 0, scale: 0.5 })));
    expect(res).toMatchObject({ path, width: 500, height: 400 });
    expect(decodePng(readFileSync(path)).width).toBe(500);
    expect(textOf(await call("export", { path }))).toMatch(/exists; pass overwrite/);
    const node = JSON.parse(
      textOf(await call("export", { path, node_id: "104", scale: 2, overwrite: true })),
    );
    expect(node).toMatchObject({ width: 200, height: 200 });
    const image = decodePng(readFileSync(path));
    expect([...image.data.subarray(0, 4)]).toEqual([255, 0, 0, 255]);
    expect(textOf(await call("export", { path: "/tmp/a.gif" }))).toMatch(/not supported/);
    expect(textOf(await call("export", { path: "a.png" }))).toMatch(/absolute path/);
    expect(readdirSync(exportDir)).toEqual([]);
  });

  it("save_document saves on the Desktop and copies elsewhere", async () => {
    (state.documents[0] as { path: string }).path = "";
    expect(textOf(await call("save_document"))).toMatch(/has never been saved: give path/);
    const out = mkdtempSync(join(tmpdir(), "affinity-devkit-out-"));
    expect(textOf(await call("save_document", { path: join(out, "a.af") }))).toMatch(/saves only to/);
    const path = join(exportDir, "a.af");
    const copy = join(out, "copy.af");
    const saved = JSON.parse(textOf(await call("save_document", { path, copy_to: copy })));
    expect(saved).toMatchObject({ path, copy });
    expect(existsSync(path) && existsSync(copy)).toBe(true);
    expect(textOf(await call("save_document", { copy_to: copy }))).toMatch(/exists/);
    expect((await call("save_document", { copy_to: copy, overwrite: true })).isError).toBeFalsy();
  });

  it("get_screenshot gives a spread as a PNG of the size asked for", async () => {
    const res = await call("get_screenshot", { spread_index: 0, max_side: 2000 });
    const image = res.content.find((c) => c.type === "image") as { data: string; mimeType: string };
    expect(image.mimeType).toBe("image/png");
    expect(decodePng(Buffer.from(image.data, "base64")).width).toBe(2000);
  });
});
