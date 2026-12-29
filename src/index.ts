#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { AffinityClient } from "./affinity-client.js";
import { createServer } from "./server.js";
import { VERSION } from "./version.js";

const arg = process.argv[2];
if (arg === "--version" || arg === "-v") {
  console.log(VERSION);
  process.exit(0);
}
if (arg === "--help" || arg === "-h") {
  console.log(`affinity-devkit ${VERSION} — MCP server (stdio) for Affinity by Canva.

Add it to Claude Code:
  claude mcp add affinity -- npx -y @deeplabua/affinity-devkit

Environment:
  AFFINITY_MCP_URL   Affinity's built-in MCP server (default: port 6767 on [::1], then on 127.0.0.1)`);
  process.exit(0);
}

const affinity = new AffinityClient();
const server = createServer(affinity);
await server.connect(new StdioServerTransport());

const shutdown = async () => {
  await affinity.close().catch(() => {});
  await server.close().catch(() => {});
  process.exit(0);
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
