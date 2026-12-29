import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { MARKER, wrapScript } from "./script-wrapper.js";
import { VERSION } from "./version.js";

/**
 * Affinity's built-in MCP server listens on one loopback address only: IPv6 on some
 * launches, IPv4 on others (both seen with 3.3.3). Tried in this order.
 */
export const DEFAULT_AFFINITY_URLS = ["http://[::1]:6767/sse", "http://127.0.0.1:6767/sse"];

export const DEFAULT_SCRIPT_TIMEOUT_MS = 60_000;

export class AffinityError extends Error {
  constructor(
    message: string,
    readonly code: "unavailable" | "tool_error" | "script_error" | "no_result",
    readonly log = "",
  ) {
    super(message);
    this.name = "AffinityError";
  }
}

export interface ScriptRun<T> {
  result: T;
  /** console output of the script other than the result line */
  log: string;
}

export interface AffinityClientOptions {
  /** one address, or several to try in order */
  url?: string | string[];
  timeoutMs?: number;
}

export const UNAVAILABLE_HINT =
  "Affinity's MCP server is not reachable. Open Affinity 3.2 or newer, turn on " +
  "Settings → Model Context Protocol → Enable Affinity MCP, then restart Affinity.";

/**
 * A client of Affinity's built-in MCP server. Keeps one connection for the
 * process (connecting and reading the required `preamble` topic costs ~0.6 s)
 * and reconnects after the connection drops.
 */
export class AffinityClient {
  readonly #urls: URL[];
  #url: URL;
  readonly timeoutMs: number;
  #client: Client | undefined;
  #connecting: Promise<Client> | undefined;

  constructor(options: AffinityClientOptions = {}) {
    const urls = options.url ?? (process.env.AFFINITY_MCP_URL || DEFAULT_AFFINITY_URLS);
    this.#urls = [urls].flat().map((url) => new URL(url));
    const [first] = this.#urls;
    if (!first) throw new Error("AffinityClient needs at least one url");
    this.#url = first;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_SCRIPT_TIMEOUT_MS;
  }

  /** The address of the last connection; before the first one, the address tried first. */
  get url(): URL {
    return this.#url;
  }

  async #open(): Promise<Client> {
    const errors: string[] = [];
    for (const url of this.#urls) {
      const client = new Client({ name: "affinity-devkit", version: VERSION });
      const transport = new SSEClientTransport(url);
      transport.onclose = () => {
        if (this.#client === client) this.#client = undefined;
      };
      try {
        await client.connect(transport);
        this.#url = url;
        return client;
      } catch (error) {
        await client.close().catch(() => {});
        errors.push(`${url.host}: ${errorText(error)}`);
      }
    }
    throw new AffinityError(`${UNAVAILABLE_HINT} (${errors.join("; ")})`, "unavailable");
  }

  async #connect(): Promise<Client> {
    const client = await this.#open();
    // The server refuses every other documentation topic, and expects agents
    // to have read this one before running scripts.
    const preamble = (await client.callTool({
      name: "read_sdk_documentation_topic",
      arguments: { filename: "preamble" },
    })) as CallToolResult;
    if (preamble.isError) {
      await client.close().catch(() => {});
      throw new AffinityError(`Reading the preamble failed: ${textOf(preamble)}`, "tool_error");
    }
    this.#client = client;
    return client;
  }

  async connection(): Promise<Client> {
    if (this.#client) return this.#client;
    this.#connecting ??= this.#connect().finally(() => {
      this.#connecting = undefined;
    });
    return this.#connecting;
  }

  /** Calls a tool of the built-in server; drops the connection when the call fails. */
  async callTool(name: string, args: Record<string, unknown>, timeoutMs = this.timeoutMs) {
    const client = await this.connection();
    try {
      return (await client.callTool({ name, arguments: args }, undefined, {
        timeout: timeoutMs,
      })) as CallToolResult;
    } catch (error) {
      if (this.#client === client) this.#client = undefined;
      await client.close().catch(() => {});
      throw new AffinityError(`Affinity call ${name} failed: ${errorText(error)}`, "unavailable");
    }
  }

  /** Runs a script exactly as given and returns its console output. */
  async executeRaw(script: string, timeoutMs?: number): Promise<string> {
    const res = await this.callTool("execute_script", { script }, timeoutMs);
    const text = textOf(res);
    if (res.isError) throw new AffinityError(text, "tool_error");
    return text;
  }

  /**
   * Runs a function of the bundled script library inside Affinity and returns
   * its result. The function's source is sent with its arguments as JSON; it
   * may `require()` SDK modules and must return a JSON-serialisable value
   * (BigInt values come back as strings).
   */
  async run<T, A = unknown>(fn: (args: A) => T, args: A, timeoutMs?: number): Promise<ScriptRun<T>> {
    const output = await this.executeRaw(wrapScript(fn, args), timeoutMs);
    return parseScriptOutput<T>(output);
  }

  async close(): Promise<void> {
    const client = this.#client;
    this.#client = undefined;
    await client?.close();
  }
}

export function parseScriptOutput<T>(output: string): ScriptRun<T> {
  const lines = output.split("\n");
  const index = lines.findLastIndex((line) => line.startsWith(MARKER));
  if (index < 0) {
    throw new AffinityError(`The script returned no result. Output:\n${output.trim()}`, "no_result", output);
  }
  const payload = JSON.parse((lines[index] ?? "").slice(MARKER.length)) as
    | { ok: true; result: T }
    | { ok: false; error: string };
  const log = lines
    .filter((_, i) => i !== index)
    .join("\n")
    .trim();
  if (!payload.ok) throw new AffinityError(payload.error, "script_error", log);
  return { result: payload.result, log };
}

export function textOf(res: { content?: unknown }): string {
  const content = Array.isArray(res.content) ? res.content : [];
  return content
    .filter((c): c is { type: "text"; text: string } => c?.type === "text")
    .map((c) => c.text)
    .join("\n");
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
