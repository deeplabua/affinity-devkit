/**
 * get_screenshot for one node without touching the selection: Affinity exports by
 * selection only from the document's own selection (selecting adds an undo step), so
 * this exports the node's spread as a PNG at a size that makes the node about
 * `maxSide` pixels and leaves the file for the server, which crops it (png.ts) and
 * removes it. Scripts may write only to the Desktop, so the file lives there for a
 * moment. The server reads it itself, or, when it may not, through fileChunkScript:
 * Affinity's script output slows down sharply past about a megabyte.
 * Runs inside Affinity (see script-wrapper.ts). It does not change the document.
 * SDK reference: https://sdk.affinity.studio/latest/js/
 */

// biome-ignore lint/suspicious/noExplicitAny: SDK objects are untyped JavaScript
type Sdk = any;

export interface NodeShotArgs {
  documentUuid?: string;
  /** the node to show; absent: the whole spread */
  nodeId?: string;
  /** without nodeId; default: the current spread */
  spreadIndex?: number;
  /** the longer side in the image, in pixels */
  maxSide?: number;
  /** or pixels per document unit */
  scale?: number;
  /** the spread export's longer side may not pass this */
  maxExport: number;
  /** where to export: a file on the Desktop */
  path: string;
}

export interface NodeShotResult {
  document: { title: string; sessionUuid: string };
  node: { id: string; name: string; type: string; hidden: boolean };
  spreadIndex: number;
  /** the spread PNG, on the Desktop */
  path: string;
  /** the node's visible box (with effects) in the PNG's pixels, clamped to it; null when outside */
  crop: { x: number; y: number; width: number; height: number } | null;
  /** pixels per document unit */
  scale: number;
  /** part of the node lies outside the spread's page area, which the export leaves out */
  clipped: boolean;
}

export function nodeShotScript(args: NodeShotArgs): NodeShotResult {
  const { Document, FileExportOptions, FileExportArea } = require("/document.js") as Sdk;
  const docs = [...Document.all];
  const doc: Sdk = args.documentUuid
    ? docs.find((d: Sdk) => d.sessionUuid === args.documentUuid)
    : Document.current;
  if (!doc)
    throw new Error(
      args.documentUuid
        ? `No open document with sessionUuid ${args.documentUuid}`
        : "No document is open in Affinity",
    );

  const find = (node: Sdk, id: string): Sdk => {
    if (String(node.nodeId) === id) return node;
    for (const child of node.children ?? []) {
      const found = find(child, id);
      if (found) return found;
    }
    return null;
  };
  const spreads = [...doc.spreads];
  let node: Sdk = null;
  let spreadIndex = -1;
  if (args.nodeId === undefined) {
    spreadIndex =
      args.spreadIndex ??
      Math.max(
        0,
        spreads.findIndex((s: Sdk) => s.isSameNode(doc.currentSpread)),
      );
    node = spreads[spreadIndex];
    if (!node) throw new Error(`No spread ${spreadIndex}; "${doc.title}" has ${spreads.length} (0-based)`);
  }
  for (let i = 0; i < spreads.length && !node; i++) {
    node = find(spreads[i], args.nodeId as string);
    if (node) spreadIndex = i;
  }
  if (!node) throw new Error(`No node with id ${args.nodeId} in "${doc.title}"`);
  const spread = spreads[spreadIndex];

  const page = spread.spreadBaseBox;
  let box = node.spreadBaseBox;
  if (args.nodeId === undefined) box = page;
  else
    try {
      box = node.getSpreadVisibleBox(true);
    } catch {}
  const longer = Math.max(box.width, box.height, 1);
  const scale = Math.min(
    args.scale ?? (args.maxSide ?? 1024) / longer,
    args.maxExport / Math.max(page.width, page.height, 1),
  );
  const width = Math.max(1, Math.round(page.width * scale));
  const height = Math.max(1, Math.round(page.height * scale));

  // Affinity scales the export by the current spread's size, whichever spread it exports
  const shown = (doc.currentSpread ?? spread).spreadBaseBox;
  const exportSize = {
    width: Math.max(1, Math.round(shown.width * scale)),
    height: Math.max(1, Math.round(shown.height * scale)),
  };
  const records: Sdk = doc.export(
    args.path,
    FileExportOptions.createWithPresetName("PNG"),
    FileExportArea.createForSpreads(String(spreadIndex + 1)),
    exportSize,
  );
  // a document of several spreads gets "_1" added to the file's name
  const written = String(records.all?.[0]?.path ?? args.path);

  const x0 = Math.max(0, Math.round((box.x - page.x) * scale));
  const y0 = Math.max(0, Math.round((box.y - page.y) * scale));
  const x1 = Math.min(width, Math.round((box.x + box.width - page.x) * scale));
  const y1 = Math.min(height, Math.round((box.y + box.height - page.y) * scale));
  const clipped =
    box.x < page.x ||
    box.y < page.y ||
    box.x + box.width > page.x + page.width ||
    box.y + box.height > page.y + page.height;

  let hidden = false;
  try {
    for (let n = node; n && !hidden; n = n.parent) hidden = n.isVisible === false;
  } catch {}
  let type = "Node";
  try {
    type = String(node[Symbol.toStringTag] ?? node.constructor?.name ?? "Node");
  } catch {}

  return {
    document: { title: doc.title, sessionUuid: doc.sessionUuid },
    node: { id: String(node.nodeId), name: String(node.description ?? ""), type, hidden },
    spreadIndex,
    path: written,
    crop: x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : null,
    scale: Math.round(scale * 1000) / 1000,
    clipped,
  };
}

/** A piece of a file as base64, and the file's size; removes the file when asked. */
export function fileChunkScript(args: { path: string; offset: number; length: number; remove?: boolean }): {
  size: number;
  data: string;
} {
  const { File, fs } = require("/fs.js") as Sdk;
  if (args.remove) {
    try {
      fs.remove(args.path);
    } catch {}
    return { size: 0, data: "" };
  }
  const buf = File.readAll(args.path);
  const all = new Uint8Array(buf.buffer ?? buf, buf.byteOffset ?? 0, buf.byteLength);
  const bytes = all.subarray(args.offset, Math.min(all.length, args.offset + args.length));
  // base64 by hand (the script runtime has no btoa): 12 bits → two characters
  const abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const pair: string[] = [];
  for (let i = 0; i < 4096; i++) pair.push(abc.charAt(i >> 6) + abc.charAt(i & 63));
  const parts: string[] = [];
  const whole = bytes.length - (bytes.length % 3);
  for (let j = 0; j < whole; j += 3) {
    const n = ((bytes[j] as number) << 16) | ((bytes[j + 1] as number) << 8) | (bytes[j + 2] as number);
    parts.push((pair[n >> 12] as string) + (pair[n & 4095] as string));
  }
  if (bytes.length > whole) {
    const a = bytes[whole] as number;
    const b = bytes[whole + 1];
    const n = (a << 16) | ((b ?? 0) << 8);
    parts.push(
      abc.charAt(n >> 18) +
        abc.charAt((n >> 12) & 63) +
        (b === undefined ? "=" : abc.charAt((n >> 6) & 63)) +
        "=",
    );
  }
  return { size: all.length, data: parts.join("") };
}

export interface ExportArgs {
  documentUuid?: string;
  spreadIndex?: number;
  /** a file on the Desktop */
  path: string;
  /** one of FileExportOptions.allPresetNames */
  preset: string;
  /** pixels per document unit; absent for vector formats */
  scale?: number;
}

/** Exports a spread in the preset's format. Runs inside Affinity; the document stays as it is. */
export function exportScript(args: ExportArgs): {
  document: { title: string; sessionUuid: string };
  spreadIndex: number;
  /** the file written */
  path: string;
  width?: number;
  height?: number;
} {
  const { Document, FileExportOptions, FileExportArea } = require("/document.js") as Sdk;
  const doc: Sdk = args.documentUuid
    ? [...Document.all].find((d: Sdk) => d.sessionUuid === args.documentUuid)
    : Document.current;
  if (!doc)
    throw new Error(
      args.documentUuid
        ? `No open document with sessionUuid ${args.documentUuid}`
        : "No document is open in Affinity",
    );
  const spreads = [...doc.spreads];
  const spreadIndex =
    args.spreadIndex ??
    Math.max(
      0,
      spreads.findIndex((s: Sdk) => s.isSameNode(doc.currentSpread)),
    );
  const spread = spreads[spreadIndex];
  if (!spread) throw new Error(`No spread ${spreadIndex}; "${doc.title}" has ${spreads.length} (0-based)`);
  const size = args.scale
    ? {
        width: Math.max(1, Math.round(spread.spreadBaseBox.width * args.scale)),
        height: Math.max(1, Math.round(spread.spreadBaseBox.height * args.scale)),
      }
    : undefined;
  // Affinity scales the export by the current spread's size, whichever spread it exports
  const shown = (doc.currentSpread ?? spread).spreadBaseBox;
  const exportSize = args.scale
    ? {
        width: Math.max(1, Math.round(shown.width * args.scale)),
        height: Math.max(1, Math.round(shown.height * args.scale)),
      }
    : undefined;
  const records: Sdk = doc.export(
    args.path,
    FileExportOptions.createWithPresetName(args.preset),
    FileExportArea.createForSpreads(String(spreadIndex + 1)),
    exportSize,
  );
  // a document of several spreads gets "_1" added to the file's name
  const path = String(records.all?.[0]?.path ?? args.path);
  return { document: { title: doc.title, sessionUuid: doc.sessionUuid }, spreadIndex, path, ...size };
}

/**
 * Saves a document: to `path` (the document then lives there), or where it already is.
 * With neither, only says where it is. Runs inside Affinity.
 */
export function saveScript(args: { documentUuid?: string; path?: string; save: boolean }): {
  document: { title: string; sessionUuid: string };
  path: string;
} {
  const { Document } = require("/document.js") as Sdk;
  const doc: Sdk = args.documentUuid
    ? [...Document.all].find((d: Sdk) => d.sessionUuid === args.documentUuid)
    : Document.current;
  if (!doc)
    throw new Error(
      args.documentUuid
        ? `No open document with sessionUuid ${args.documentUuid}`
        : "No document is open in Affinity",
    );
  if (args.save) {
    if (args.path && args.path !== doc.path) doc.saveAs(args.path);
    else doc.save();
  }
  return { document: { title: doc.title, sessionUuid: doc.sessionUuid }, path: String(doc.path ?? "") };
}
