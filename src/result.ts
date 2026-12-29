import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { AffinityError } from "./affinity-client.js";

export function text(value: string): CallToolResult {
  return { content: [{ type: "text", text: value }] };
}

export function json(value: unknown): CallToolResult {
  return text(JSON.stringify(value, null, 2));
}

export function failure(error: unknown): CallToolResult {
  const message = error instanceof Error ? error.message : String(error);
  const log = error instanceof AffinityError && error.log ? `\n\nScript output:\n${error.log}` : "";
  return { isError: true, content: [{ type: "text", text: message + log }] };
}
