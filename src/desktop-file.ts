import { readFile, unlink } from "node:fs/promises";
import type { AffinityClient } from "./affinity-client.js";
import { fileChunkScript } from "./node-shot-script.js";

/** Reads a file on the Desktop and leaves it there. */
export async function readDesktopFile(affinity: AffinityClient, path: string): Promise<Buffer> {
  return readFile(path).catch(() => readThroughAffinity(affinity, path));
}

/**
 * Reads and removes a file an Affinity script left on the Desktop: directly when this
 * process may read there, otherwise through Affinity in pieces (its script output
 * slows down sharply past about a megabyte).
 */
export async function takeFile(affinity: AffinityClient, path: string): Promise<Buffer> {
  try {
    const bytes = await readFile(path);
    await unlink(path).catch(() =>
      affinity.run(fileChunkScript, { path, offset: 0, length: 0, remove: true }),
    );
    return bytes;
  } catch {}
  try {
    return await readThroughAffinity(affinity, path);
  } finally {
    await affinity.run(fileChunkScript, { path, offset: 0, length: 0, remove: true }).catch(() => {});
  }
}

async function readThroughAffinity(affinity: AffinityClient, path: string): Promise<Buffer> {
  const pieces: Buffer[] = [];
  for (let offset = 0, size = 1; offset < size; ) {
    const { result } = await affinity.run(fileChunkScript, { path, offset, length: 192 * 1024 });
    const piece = Buffer.from(result.data, "base64");
    if (piece.length === 0) break;
    pieces.push(piece);
    size = result.size;
    offset += piece.length;
  }
  return Buffer.concat(pieces);
}
