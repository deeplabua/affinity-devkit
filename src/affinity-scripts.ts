/**
 * Scripts that run inside Affinity (see script-wrapper.ts). Each function is
 * sent as source text: it may use only its argument and `require()` of SDK
 * modules — nothing from this file's scope. SDK reference:
 * https://sdk.affinity.studio/latest/js/
 *
 * All scripts here only read the document.
 */

// biome-ignore lint/suspicious/noExplicitAny: SDK objects are untyped JavaScript
type Sdk = any;

export interface StatusResult {
  version: string;
  versionFull: string;
  sdkVersion: string;
  platform: string;
  permissions: Record<string, boolean>;
  documents: {
    title: string;
    path: string;
    sessionUuid: string;
    isCurrent: boolean;
    isDirty: boolean;
    spreadCount: number;
  }[];
}

export function statusScript(): StatusResult {
  const { Application } = require("/application.js") as Sdk;
  const { Environment } = require("/environment.js") as Sdk;
  const { Document } = require("/document.js") as Sdk;
  const { EnvironmentPermission } = require("affinity:application") as Sdk;

  const permissions: Record<string, boolean> = {};
  for (const key of EnvironmentPermission.keys) {
    permissions[key] = Environment.hasPermission(EnvironmentPermission[key]);
  }
  let current: Sdk = null;
  try {
    current = Document.current;
  } catch {
    current = null;
  }
  const documents = [...Document.all].map((doc: Sdk) => ({
    title: doc.title,
    path: doc.path,
    sessionUuid: doc.sessionUuid,
    isCurrent: current ? doc.isSameObject(current) : false,
    isDirty: doc.isDirty,
    spreadCount: [...doc.spreads].length,
  }));
  return {
    version: Application.shortVersion,
    versionFull: Application.version,
    sdkVersion: Environment.sdkVersionStr,
    platform: Application.platformName,
    permissions,
    documents,
  };
}

export interface MetadataArgs {
  /** sessionUuid of an open document; the current document when absent */
  documentUuid?: string;
  /** node id from an earlier call; the spread when absent */
  nodeId?: string;
  /** zero-based spread index; the current spread when absent */
  spreadIndex?: number;
  /** levels below the root to include */
  maxDepth: number;
  /** stop after this many nodes */
  maxNodes: number;
}

export interface MetadataNode {
  id: string;
  type: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  hidden?: true;
  locked?: true;
  artboard?: true;
  /** children not listed because of maxDepth or maxNodes */
  omittedChildren?: number;
  children?: MetadataNode[];
}

export interface MetadataResult {
  document: { title: string; sessionUuid: string };
  spreadIndex: number;
  root: MetadataNode;
  nodeCount: number;
  truncated: boolean;
}

export function metadataScript(args: MetadataArgs): MetadataResult {
  const { Document } = require("/document.js") as Sdk;

  const docs = [...Document.all];
  const doc: Sdk = args.documentUuid
    ? docs.find((d: Sdk) => d.sessionUuid === args.documentUuid)
    : Document.current;
  if (!doc) {
    throw new Error(
      args.documentUuid
        ? `No open document with sessionUuid ${args.documentUuid}`
        : "No document is open in Affinity",
    );
  }
  const spreads = [...doc.spreads];
  const spreadIndexOf = (spread: Sdk) => spreads.findIndex((s: Sdk) => s.isSameNode(spread));

  const find = (node: Sdk, id: string): Sdk => {
    if (String(node.nodeId) === id) return node;
    for (const child of node.children) {
      const found = find(child, id);
      if (found) return found;
    }
    return null;
  };

  let root: Sdk;
  if (args.nodeId) {
    for (const spread of spreads) {
      root = find(spread, args.nodeId);
      if (root) break;
    }
    if (!root) throw new Error(`No node with id ${args.nodeId} in "${doc.title}"`);
  } else if (args.spreadIndex !== undefined) {
    root = spreads[args.spreadIndex];
    if (!root) {
      throw new Error(`Spread ${args.spreadIndex} does not exist; the document has ${spreads.length}`);
    }
  } else {
    root = doc.currentSpread ?? spreads[0];
  }

  const round = (v: number) => Math.round(v * 100) / 100;
  let count = 0;
  let truncated = false;
  const describe = (node: Sdk, depth: number): MetadataNode => {
    count++;
    const box = node.spreadBaseBox;
    const out: MetadataNode = {
      id: String(node.nodeId),
      type: String(node[Symbol.toStringTag]).replace(/Node$/, ""),
      name: node.description,
      x: round(box.x),
      y: round(box.y),
      width: round(box.width),
      height: round(box.height),
    };
    if (!node.isVisible) out.hidden = true;
    if (node.isLocked) out.locked = true;
    try {
      if (node.isArtboardEnabled) out.artboard = true;
    } catch {
      // not a node that can be an artboard
    }
    const children = [...node.children];
    if (children.length === 0) return out;
    if (depth >= args.maxDepth) {
      out.omittedChildren = children.length;
      truncated = true;
      return out;
    }
    out.children = [];
    for (const [i, child] of children.entries()) {
      if (count >= args.maxNodes) {
        out.omittedChildren = children.length - i;
        truncated = true;
        break;
      }
      out.children.push(describe(child, depth + 1));
    }
    return out;
  };

  const tree = describe(root, 0);
  return {
    document: { title: doc.title, sessionUuid: doc.sessionUuid },
    spreadIndex: spreadIndexOf(root.spread ?? root),
    root: tree,
    nodeCount: count,
    truncated,
  };
}

export interface CurrentDocumentResult {
  title: string;
  sessionUuid: string;
  spreadIndex: number;
  selectionCount: number;
}

export function currentDocumentScript(args: { documentUuid?: string }): CurrentDocumentResult {
  const { Document } = require("/document.js") as Sdk;
  const doc: Sdk = args.documentUuid
    ? [...Document.all].find((d: Sdk) => d.sessionUuid === args.documentUuid)
    : Document.current;
  if (!doc) {
    throw new Error(
      args.documentUuid
        ? `No open document with sessionUuid ${args.documentUuid}`
        : "No document is open in Affinity",
    );
  }
  const spreads = [...doc.spreads];
  const current = doc.currentSpread;
  return {
    title: doc.title,
    sessionUuid: doc.sessionUuid,
    spreadIndex: current ? spreads.findIndex((s: Sdk) => s.isSameNode(current)) : 0,
    selectionCount: [...(doc.selection.nodes ?? [])].length,
  };
}
